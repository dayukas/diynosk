/**
 * Pure TypeScript parsers and local virtual-route rewriters for HLS (`.m3u8`)
 * and DASH (`.mpd`) non-DRM streams.
 *
 * Works identically in browser, Service Worker, and Node.js test environments
 * (zero dependency on DOMParser for Node compatibility).
 */

import { detectDashDrm, detectHlsDrm } from './sourceDetector';
import { buildYoruVirtualUrl } from './types';

// ───────────────────────────── HLS (.m3u8) ─────────────────────────────

export interface YoruHlsVariant {
  url: string;
  bandwidth: number;
  width: number;
  height: number;
  codecs?: string;
  audioGroupId?: string;
  subtitleGroupId?: string;
  label: string;
}

export interface YoruHlsRendition {
  type: 'AUDIO' | 'SUBTITLES';
  groupId: string;
  language: string;
  name: string;
  uri: string;
  isDefault: boolean;
}

export interface YoruHlsSegment {
  index: number;
  url: string;
  duration: number;
  title?: string;
  byteRange?: { length: number; offset?: number };
}

export interface YoruParsedHls {
  isMaster: boolean;
  isDrmProtected: boolean;
  drmReason?: string;
  targetDuration: number;
  initSegmentUrl?: string;
  variants: YoruHlsVariant[];
  audioRenditions: YoruHlsRendition[];
  subtitleRenditions: YoruHlsRendition[];
  segments: YoruHlsSegment[];
  rawLines: string[];
}

function parseHlsAttrMap(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    out[match[1]] = match[3] !== undefined ? match[3] : match[2];
  }
  return out;
}

export function resolveAbsoluteManifestUri(baseUrl: string, ref: string): string {
  const trimmed = String(ref || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/api/media/proxy')) return trimmed;

  // Unwrap proxy URL if manifest itself was loaded via /api/media/proxy?url=...
  if (baseUrl.includes('/api/media/proxy')) {
    const qIdx = baseUrl.indexOf('?');
    if (qIdx >= 0) {
      const qs = new URLSearchParams(baseUrl.slice(qIdx + 1));
      const inner = qs.get('url');
      if (inner) {
        const resolved = new URL(trimmed, inner).toString();
        qs.set('url', resolved);
        return `${baseUrl.slice(0, qIdx)}?${qs.toString()}`;
      }
    }
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

export function parseYoruHlsManifest(text: string, baseUrl: string): YoruParsedHls {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const drm = detectHlsDrm(clean);
  const rawLines = clean.split(/\r?\n/).map((l) => l.trim());
  const variants: YoruHlsVariant[] = [];
  const audioRenditions: YoruHlsRendition[] = [];
  const subtitleRenditions: YoruHlsRendition[] = [];
  const segments: YoruHlsSegment[] = [];

  let isMaster = false;
  let targetDuration = 6;
  let initSegmentUrl: string | undefined;
  let pendingInfDuration = 0;
  let pendingInfTitle = '';
  let pendingVariant: Partial<YoruHlsVariant> | null = null;
  let pendingByteRange: { length: number; offset?: number } | undefined;

  for (const line of rawLines) {
    if (!line) continue;
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const val = Number(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (Number.isFinite(val) && val > 0) targetDuration = val;
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseHlsAttrMap(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) {
        initSegmentUrl = resolveAbsoluteManifestUri(baseUrl, attrs.URI);
      }
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA:')) {
      isMaster = true;
      const attrs = parseHlsAttrMap(line.slice('#EXT-X-MEDIA:'.length));
      if ((attrs.TYPE === 'AUDIO' || attrs.TYPE === 'SUBTITLES') && attrs.URI) {
        const rend: YoruHlsRendition = {
          type: attrs.TYPE,
          groupId: attrs['GROUP-ID'] || '',
          language: attrs.LANGUAGE || '',
          name: attrs.NAME || attrs.LANGUAGE || attrs.TYPE,
          uri: resolveAbsoluteManifestUri(baseUrl, attrs.URI),
          isDefault: attrs.DEFAULT === 'YES',
        };
        if (attrs.TYPE === 'AUDIO') audioRenditions.push(rend);
        else subtitleRenditions.push(rend);
      }
      continue;
    }
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      isMaster = true;
      const attrs = parseHlsAttrMap(line.slice('#EXT-X-STREAM-INF:'.length));
      const res = (attrs.RESOLUTION || '').match(/(\d+)x(\d+)/i);
      const width = res ? Number(res[1]) : 0;
      const height = res ? Number(res[2]) : 0;
      const bandwidth = Number(attrs.BANDWIDTH || attrs['AVERAGE-BANDWIDTH'] || 0) || 0;
      pendingVariant = {
        bandwidth,
        width,
        height,
        codecs: attrs.CODECS,
        audioGroupId: attrs.AUDIO,
        subtitleGroupId: attrs.SUBTITLES,
        label: height > 0 ? `${height}p` : `${Math.round(bandwidth / 1000)}k`,
      };
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const body = line.slice('#EXTINF:'.length);
      const commaIdx = body.indexOf(',');
      pendingInfDuration = Number(commaIdx >= 0 ? body.slice(0, commaIdx) : body) || 0;
      pendingInfTitle = commaIdx >= 0 ? body.slice(commaIdx + 1) : '';
      continue;
    }
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const spec = line.slice('#EXT-X-BYTERANGE:'.length).trim();
      const [lenStr, offStr] = spec.split('@');
      const length = Number(lenStr);
      const offset = offStr !== undefined ? Number(offStr) : undefined;
      if (Number.isFinite(length) && length > 0) {
        pendingByteRange = { length, offset };
      }
      continue;
    }
    if (line.startsWith('#')) continue;

    // Non-comment URI line
    const resolved = resolveAbsoluteManifestUri(baseUrl, line);
    if (pendingVariant) {
      variants.push({
        url: resolved,
        bandwidth: pendingVariant.bandwidth || 0,
        width: pendingVariant.width || 0,
        height: pendingVariant.height || 0,
        codecs: pendingVariant.codecs,
        audioGroupId: pendingVariant.audioGroupId,
        subtitleGroupId: pendingVariant.subtitleGroupId,
        label: pendingVariant.label || 'HD',
      });
      pendingVariant = null;
      continue;
    }

    segments.push({
      index: segments.length,
      url: resolved,
      duration: pendingInfDuration || targetDuration,
      title: pendingInfTitle || undefined,
      byteRange: pendingByteRange,
    });
    pendingInfDuration = 0;
    pendingInfTitle = '';
    pendingByteRange = undefined;
  }

  variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));

  return {
    isMaster,
    isDrmProtected: drm.protected,
    drmReason: drm.reason,
    targetDuration,
    initSegmentUrl,
    variants,
    audioRenditions,
    subtitleRenditions,
    segments,
    rawLines,
  };
}

export function buildLocalHlsMediaPlaylist(params: {
  videoId: string;
  targetDuration: number;
  initKey?: string;
  segments: Array<{ key: string; duration: number }>;
}): string {
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(params.targetDuration || 6))}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
  ];
  if (params.initKey) {
    lines.push(`#EXT-X-MAP:URI="${buildYoruVirtualUrl(params.videoId, params.initKey)}"`);
  }
  for (const seg of params.segments) {
    lines.push(`#EXTINF:${Math.max(0.1, seg.duration || 4).toFixed(3)},`);
    lines.push(buildYoruVirtualUrl(params.videoId, seg.key));
  }
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n') + '\n';
}

export function buildLocalHlsMasterPlaylist(params: {
  videoId: string;
  variantKey: string;
  bandwidth: number;
  width?: number;
  height?: number;
  codecs?: string;
  audioManifestKey?: string;
  audioLanguage?: string;
  audioName?: string;
  subtitleManifestKey?: string;
  subtitleLanguage?: string;
  subtitleName?: string;
}): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7'];
  let audioAttr = '';
  let subAttr = '';

  if (params.audioManifestKey) {
    const lang = params.audioLanguage || 'und';
    const name = (params.audioName || 'Audio').replace(/"/g, '');
    const uri = buildYoruVirtualUrl(params.videoId, params.audioManifestKey);
    lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="yoru-audio",NAME="${name}",LANGUAGE="${lang}",DEFAULT=YES,AUTOSELECT=YES,URI="${uri}"`
    );
    audioAttr = ',AUDIO="yoru-audio"';
  }
  if (params.subtitleManifestKey) {
    const lang = params.subtitleLanguage || 'ar';
    const name = (params.subtitleName || 'Subtitles').replace(/"/g, '');
    const uri = buildYoruVirtualUrl(params.videoId, params.subtitleManifestKey);
    lines.push(
      `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="yoru-subs",NAME="${name}",LANGUAGE="${lang}",DEFAULT=YES,AUTOSELECT=YES,URI="${uri}"`
    );
    subAttr = ',SUBTITLES="yoru-subs"';
  }

  const resAttr =
    params.width && params.height ? `,RESOLUTION=${params.width}x${params.height}` : '';
  const codecsAttr = params.codecs ? `,CODECS="${params.codecs}"` : '';
  lines.push(
    `#EXT-X-STREAM-INF:BANDWIDTH=${Math.max(100_000, params.bandwidth || 1_500_000)}${resAttr}${codecsAttr}${audioAttr}${subAttr}`
  );
  lines.push(buildYoruVirtualUrl(params.videoId, params.variantKey));
  return lines.join('\n') + '\n';
}

export function pickBestHlsVariant(
  variants: YoruHlsVariant[],
  preferredHeight?: number
): YoruHlsVariant | null {
  if (!variants.length) return null;
  if (preferredHeight && preferredHeight > 0) {
    const exact = variants.find((v) => v.height === preferredHeight);
    if (exact) return exact;
    const closestUnder = [...variants]
      .filter((v) => v.height > 0 && v.height <= preferredHeight)
      .sort((a, b) => b.height - a.height)[0];
    if (closestUnder) return closestUnder;
  }
  return variants.find((v) => v.height > 0 && v.height <= 1080) || variants[0];
}

export function pickBestHlsAudio(
  renditions: YoruHlsRendition[],
  preferredTrack?: 'sub' | 'dub',
  groupId?: string
): YoruHlsRendition | null {
  const pool = groupId
    ? renditions.filter((r) => !r.groupId || r.groupId === groupId)
    : renditions;
  if (!pool.length) return null;
  if (preferredTrack === 'dub') {
    const en = pool.find((r) => /^en|english|dub/i.test(`${r.language} ${r.name}`));
    if (en) return en;
  } else {
    const ja = pool.find((r) => /^ja|jpn|japanese|orig|sub/i.test(`${r.language} ${r.name}`));
    if (ja) return ja;
  }
  return pool.find((r) => r.isDefault) || pool[0];
}

// ───────────────────────────── DASH (.mpd) ─────────────────────────────

export interface YoruDashSegment {
  index: number;
  url: string;
  durationSec: number;
  byteRange?: { start: number; end: number };
}

export interface YoruDashRepresentation {
  id: string;
  kind: 'video' | 'audio';
  mimeType: string;
  codecs: string;
  bandwidth: number;
  width?: number;
  height?: number;
  language?: string;
  initUrl?: string;
  timescale: number;
  segments: YoruDashSegment[];
}

export interface YoruParsedDash {
  isDrmProtected: boolean;
  drmReason?: string;
  durationSeconds: number;
  videoRepresentations: YoruDashRepresentation[];
  audioRepresentations: YoruDashRepresentation[];
}

function parseXmlAttrs(tagAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"|'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tagAttrs)) !== null) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

function unescapeXml(str: string): string {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function parseIsoDurationSeconds(iso?: string): number {
  if (!iso) return 0;
  const m = iso.match(/^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!m) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

function expandDashTemplate(
  template: string,
  repId: string,
  bandwidth: number,
  numberVal?: number,
  timeVal?: number
): string {
  return unescapeXml(template)
    .replace(/\$RepresentationID\$/g, repId)
    .replace(/\$Bandwidth\$/g, String(bandwidth))
    .replace(/\$Number(?:%0(\d+)d)?\$/g, (_m, pad) => {
      const n = String(numberVal ?? 0);
      return pad ? n.padStart(Number(pad), '0') : n;
    })
    .replace(/\$Time(?:%0(\d+)d)?\$/g, (_m, pad) => {
      const t = String(timeVal ?? 0);
      return pad ? t.padStart(Number(pad), '0') : t;
    });
}

function extractFirstTagText(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = xml.match(re);
  return m ? unescapeXml(m[1].trim()) : undefined;
}

function extractBlocks(xml: string, tag: string): Array<{ attrs: Record<string, string>; inner: string }> {
  const blocks: Array<{ attrs: Record<string, string>; inner: string }> = [];
  const openRe = new RegExp(`<${tag}(\\s[^>]*)?(?:\\/>|>)`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(xml)) !== null) {
    const full = m[0];
    const attrs = parseXmlAttrs(m[1] || '');
    if (full.endsWith('/>')) {
      blocks.push({ attrs, inner: '' });
      continue;
    }
    const closeTag = `</${tag}>`;
    const closeIdx = xml.indexOf(closeTag, openRe.lastIndex);
    if (closeIdx === -1) break;
    const inner = xml.slice(openRe.lastIndex, closeIdx);
    blocks.push({ attrs, inner });
    openRe.lastIndex = closeIdx + closeTag.length;
  }
  return blocks;
}

export function parseYoruDashManifest(mpdText: string, baseUrl: string): YoruParsedDash {
  const clean = String(mpdText || '').replace(/^\uFEFF/, '');
  const drm = detectDashDrm(clean);
  const mpdOpen = clean.match(/<MPD(\s[^>]*)>/i);
  const mpdAttrs = parseXmlAttrs(mpdOpen?.[1] || '');
  const durationSeconds = parseIsoDurationSeconds(mpdAttrs.mediaPresentationDuration);
  const mpdBase = extractFirstTagText(clean, 'BaseURL');
  const rootBase = mpdBase ? resolveAbsoluteManifestUri(baseUrl, mpdBase) : baseUrl;

  const videoRepresentations: YoruDashRepresentation[] = [];
  const audioRepresentations: YoruDashRepresentation[] = [];

  const adaptationSets = extractBlocks(clean, 'AdaptationSet');
  for (const adapt of adaptationSets) {
    const adaptBaseText = extractFirstTagText(adapt.inner, 'BaseURL');
    const adaptBase = adaptBaseText ? resolveAbsoluteManifestUri(rootBase, adaptBaseText) : rootBase;
    const adaptMime = adapt.attrs.mimeType || '';
    const adaptContentType = adapt.attrs.contentType || '';
    const adaptLang = adapt.attrs.lang;
    const adaptSegTemplate = extractBlocks(adapt.inner, 'SegmentTemplate')[0];
    const adaptSegList = extractBlocks(adapt.inner, 'SegmentList')[0];

    const reps = extractBlocks(adapt.inner, 'Representation');
    for (const rep of reps) {
      const repId = rep.attrs.id || 'rep';
      const mimeType = rep.attrs.mimeType || adaptMime;
      const codecs = rep.attrs.codecs || adapt.attrs.codecs || '';
      const bandwidth = Number(rep.attrs.bandwidth || 0) || 0;
      const width = rep.attrs.width ? Number(rep.attrs.width) : undefined;
      const height = rep.attrs.height ? Number(rep.attrs.height) : undefined;

      const isVideo =
        adaptContentType === 'video' ||
        mimeType.startsWith('video/') ||
        Boolean(width || height);
      const isAudio =
        !isVideo &&
        (adaptContentType === 'audio' || mimeType.startsWith('audio/'));
      if (!isVideo && !isAudio) continue;

      const repBaseText = extractFirstTagText(rep.inner, 'BaseURL');
      const repBase = repBaseText ? resolveAbsoluteManifestUri(adaptBase, repBaseText) : adaptBase;

      const segTemplate = extractBlocks(rep.inner, 'SegmentTemplate')[0] || adaptSegTemplate;
      const segList = extractBlocks(rep.inner, 'SegmentList')[0] || adaptSegList;

      let initUrl: string | undefined;
      let timescale = 1;
      const segments: YoruDashSegment[] = [];

      if (segTemplate) {
        timescale = Number(segTemplate.attrs.timescale || 1) || 1;
        const startNumber = Number(segTemplate.attrs.startNumber ?? 1);
        const segDurUnits = Number(segTemplate.attrs.duration || 0);
        if (segTemplate.attrs.initialization) {
          const initRef = expandDashTemplate(segTemplate.attrs.initialization, repId, bandwidth);
          initUrl = resolveAbsoluteManifestUri(repBase, initRef);
        }

        const timelineBlock = extractBlocks(segTemplate.inner, 'SegmentTimeline')[0];
        if (timelineBlock && segTemplate.attrs.media) {
          const sEntries = extractBlocks(timelineBlock.inner, 'S');
          let currentTime = 0;
          let currentNum = startNumber;
          for (const s of sEntries) {
            if (s.attrs.t !== undefined) currentTime = Number(s.attrs.t);
            const d = Number(s.attrs.d || 0);
            const r = Number(s.attrs.r || 0);
            const count = Math.max(1, r + 1);
            for (let k = 0; k < count; k++) {
              const ref = expandDashTemplate(
                segTemplate.attrs.media,
                repId,
                bandwidth,
                currentNum,
                currentTime
              );
              segments.push({
                index: segments.length,
                url: resolveAbsoluteManifestUri(repBase, ref),
                durationSec: d > 0 ? d / timescale : 0,
              });
              currentTime += d;
              currentNum++;
            }
          }
        } else if (segTemplate.attrs.media && segDurUnits > 0 && durationSeconds > 0) {
          const segDurSec = segDurUnits / timescale;
          const totalCount = Math.max(1, Math.ceil(durationSeconds / segDurSec));
          for (let i = 0; i < totalCount; i++) {
            const num = startNumber + i;
            const ref = expandDashTemplate(segTemplate.attrs.media, repId, bandwidth, num, i * segDurUnits);
            segments.push({
              index: i,
              url: resolveAbsoluteManifestUri(repBase, ref),
              durationSec: segDurSec,
            });
          }
        }
      } else if (segList) {
        timescale = Number(segList.attrs.timescale || 1) || 1;
        const segDurSec = Number(segList.attrs.duration || 0) / timescale;
        const initTag = extractBlocks(segList.inner, 'Initialization')[0];
        if (initTag?.attrs.sourceURL) {
          initUrl = resolveAbsoluteManifestUri(repBase, unescapeXml(initTag.attrs.sourceURL));
        }
        const segUrls = extractBlocks(segList.inner, 'SegmentURL');
        for (const s of segUrls) {
          if (!s.attrs.media) continue;
          const rangeMatch = s.attrs.mediaRange?.match(/^(\d+)-(\d+)$/);
          segments.push({
            index: segments.length,
            url: resolveAbsoluteManifestUri(repBase, unescapeXml(s.attrs.media)),
            durationSec: segDurSec,
            byteRange: rangeMatch
              ? { start: Number(rangeMatch[1]), end: Number(rangeMatch[2]) }
              : undefined,
          });
        }
      } else if (repBaseText) {
        // Single-file BaseURL representation
        segments.push({
          index: 0,
          url: repBase,
          durationSec: durationSeconds,
        });
      }

      const parsedRep: YoruDashRepresentation = {
        id: repId,
        kind: isVideo ? 'video' : 'audio',
        mimeType: mimeType || (isVideo ? 'video/mp4' : 'audio/mp4'),
        codecs,
        bandwidth,
        width,
        height,
        language: adaptLang,
        initUrl,
        timescale,
        segments,
      };
      if (isVideo) videoRepresentations.push(parsedRep);
      else audioRepresentations.push(parsedRep);
    }
  }

  videoRepresentations.sort((a, b) => ((b.height || 0) - (a.height || 0)) || (b.bandwidth - a.bandwidth));
  audioRepresentations.sort((a, b) => b.bandwidth - a.bandwidth);

  return {
    isDrmProtected: drm.protected,
    drmReason: drm.reason,
    durationSeconds,
    videoRepresentations,
    audioRepresentations,
  };
}

export function buildLocalDashMpd(params: {
  videoId: string;
  durationSeconds: number;
  video: {
    mimeType: string;
    codecs: string;
    bandwidth: number;
    width?: number;
    height?: number;
    initKey?: string;
    segmentKeys: string[];
  };
  audio?: {
    mimeType: string;
    codecs: string;
    bandwidth: number;
    language?: string;
    initKey?: string;
    segmentKeys: string[];
  };
}): string {
  const dur = Math.max(0, params.durationSeconds || 0).toFixed(2);
  const vInit = params.video.initKey
    ? `<Initialization sourceURL="${buildYoruVirtualUrl(params.videoId, params.video.initKey)}"/>`
    : '';
  const vSegs = params.video.segmentKeys
    .map((k) => `<SegmentURL media="${buildYoruVirtualUrl(params.videoId, k)}"/>`)
    .join('');

  const audioXml = params.audio
    ? `<AdaptationSet contentType="audio" mimeType="${params.audio.mimeType}"${params.audio.language ? ` lang="${params.audio.language}"` : ''}>
      <Representation id="audio-0" codecs="${params.audio.codecs}" bandwidth="${params.audio.bandwidth}">
        <SegmentList>${params.audio.initKey ? `<Initialization sourceURL="${buildYoruVirtualUrl(params.videoId, params.audio.initKey)}"/>` : ''}${params.audio.segmentKeys.map((k) => `<SegmentURL media="${buildYoruVirtualUrl(params.videoId, k)}"/>`).join('')}</SegmentList>
      </Representation>
    </AdaptationSet>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT${dur}S" minBufferTime="PT2.0S">
  <Period id="0">
    <AdaptationSet contentType="video" mimeType="${params.video.mimeType}">
      <Representation id="video-0" codecs="${params.video.codecs}" bandwidth="${params.video.bandwidth}"${params.video.width ? ` width="${params.video.width}"` : ''}${params.video.height ? ` height="${params.video.height}"` : ''}>
        <SegmentList>${vInit}${vSegs}</SegmentList>
      </Representation>
    </AdaptationSet>
    ${audioXml}
  </Period>
</MPD>`;
}
