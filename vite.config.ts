import cascadeLayers from '@csstools/postcss-cascade-layers';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import type { AcceptedPlugin, Plugin as PostcssPlugin } from 'postcss';
import postcssPresetEnv from 'postcss-preset-env';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const smartTvWhereFlattenPlugin = (): PostcssPlugin => ({
  postcssPlugin: 'smart-tv-where-flatten',
  Rule(rule) {
    if (!rule.selector.includes(':where(')) return;
    rule.selector = rule.selector
      .replace(/:where\(:not\(\[hidden="until-found"\]\)\)/g, ':not([hidden="until-found"])')
      .replace(/:where\(/g, ':is(');
  },
});

const smartTvColorFallbackPlugin = (): PostcssPlugin => ({
  postcssPlugin: 'smart-tv-color-fallback',
  Declaration(decl) {
    const val = decl.value;
    if (!val || (!val.includes('oklch(') && !val.includes('oklab(') && !val.includes('color-mix('))) {
      return;
    }
    const parent = decl.parent;
    if (!parent || parent.type !== 'rule') return;
    // Skip declarations already gated inside @supports (color: color-mix(...))
    const grandparent = parent.parent;
    if (
      grandparent &&
      grandparent.type === 'atrule' &&
      grandparent.name === 'supports' &&
      grandparent.params.includes('color-mix(')
    ) {
      return;
    }
    // Skip if a preceding sibling declaration in the same rule already provides a non-modern fallback
    const hasPrecedingFallback = parent.nodes.some(
      (node) =>
        node !== decl &&
        node.type === 'decl' &&
        node.prop === decl.prop &&
        !node.value.includes('oklch(') &&
        !node.value.includes('oklab(') &&
        !node.value.includes('color-mix(')
    );
    if (hasPrecedingFallback) return;

    const lowerProp = decl.prop.toLowerCase();
    let fallback: string | null = null;
    if (val.includes('var(--color-white)')) {
      fallback = lowerProp === 'color' ? '#f3f1f1' : '#121214';
    } else if (val.includes('var(--color-black)')) {
      fallback = '#09090b';
    } else if (val.includes('e11d48') || val.includes('fb7185') || val.includes('e0444b')) {
      fallback = '#e0444b';
    } else if (lowerProp === 'background-color') {
      fallback = '#121214';
    } else if (lowerProp === 'color') {
      fallback = '#f3f1f1';
    } else if (lowerProp === 'border-color' || lowerProp === 'outline-color') {
      fallback = '#27272a';
    }
    if (fallback) {
      decl.cloneBefore({ value: fallback });
    }
  },
});

export default defineConfig(() => {
  const postcssPlugins: AcceptedPlugin[] = [
    smartTvWhereFlattenPlugin(),
    cascadeLayers() as AcceptedPlugin,
    postcssPresetEnv({
      stage: 2,
      browsers: 'chrome >= 79',
      autoprefixer: { overrideBrowserslist: ['chrome >= 79'] },
      features: {
        'cascade-layers': false,
        'oklab-function': true,
        'is-pseudo-class': true,
        'logical-properties-and-values': true,
      },
    }) as AcceptedPlugin,
    smartTvColorFallbackPlugin(),
  ];

  return {
    plugins: [
      react(),
      tailwindcss({ optimize: false }),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'icon.svg', 'icon-maskable.svg'],
        manifest: {
          id: '/',
          name: 'DIYNOSK',
          short_name: 'DIYNOSK',
          description: 'Browse movies, series, and anime from a live catalogue. Save titles and continue where you left off.',
          theme_color: '#070709',
          background_color: '#070709',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/offline-media\//, /^\/robots\.txt$/, /^\/sitemap\.xml$/, /^\/google[a-z0-9]+\.html$/i],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: ['**/assets/aistudio/**'],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/(?:image\.tmdb\.org|s4\.anilist\.co|cdn\.myanimelist\.net|images\.witanime\.site|artworks\.thetvdb\.com)\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'media-artwork-cache',
                expiration: {
                  maxEntries: 350,
                  maxAgeSeconds: 60 * 60 * 24 * 14,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/api\.themoviedb\.org\/3\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'tmdb-api-cache',
                expiration: {
                  maxEntries: 60,
                  maxAgeSeconds: 60 * 15,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Strip chat-attachment assets from dist/ and copy src/assets into dist/.
      {
        name: 'clean-dist-and-copy-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const rootDir = import.meta.dirname;
          const distDir = path.resolve(rootDir, 'dist');
          const aistudioAssets = path.resolve(distDir, 'assets', 'aistudio');
          if (fs.existsSync(aistudioAssets)) {
            fs.rmSync(aistudioAssets, { recursive: true, force: true });
          }
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    css: {
      postcss: {
        plugins: postcssPlugins,
      },
    },
    build: {
      target: 'chrome79',
      cssMinify: 'esbuild' as const,
      cssTarget: 'chrome79',
      rolldownOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase')) {
              return 'firebase-vendor';
            }
            if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
              return 'react-vendor';
            }
            if (id.includes('node_modules/lucide-react')) {
              return 'icons-vendor';
            }
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
