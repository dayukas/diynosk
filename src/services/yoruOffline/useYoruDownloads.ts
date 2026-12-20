import { useEffect, useState } from 'react';
import { yoruDownloadManager } from './downloadManager';
import type { YoruVideoRecord } from './types';

let didHydrateOnce = false;

/**
 * React hook subscribing to the live YORU-ENC download queue and persisted records.
 */
export function useYoruDownloads(): YoruVideoRecord[] {
  const [records, setRecords] = useState<YoruVideoRecord[]>([]);

  useEffect(() => {
    const unsub = yoruDownloadManager.subscribe((next) => {
      setRecords(next);
    });
    if (!didHydrateOnce) {
      didHydrateOnce = true;
      void yoruDownloadManager.hydrate().catch(() => {});
    } else {
      void yoruDownloadManager.listVideos().catch(() => {});
    }
    return unsub;
  }, []);

  return records;
}
