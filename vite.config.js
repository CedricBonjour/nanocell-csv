import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { resolve } from 'path';
import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import {
  buildWebpages,
  serveWebpageDev,
  renderTemplate,
  renderAllArticlesGrid,
  renderArticlesFilterBar,
  renderArticlesIndexJsonLd,
  renderHomepageGuides,
  renderHeroPreviewFallback,
  renderSecondaryNav,
  renderSecondaryFooter,
} from './webpage-factory.js';

const p = (f) => resolve(import.meta.dirname, f);
const pkg = JSON.parse(readFileSync(p('package.json'), 'utf-8'));
const manifestData = JSON.parse(readFileSync(p('manifest.json'), 'utf-8'));

let commitHash = '';
try {
  const gitRes = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf-8' });
  if (gitRes.status === 0 && gitRes.stdout) {
    commitHash = gitRes.stdout.trim();
  }
} catch {
  // fallback if git command fails
}
if (!commitHash) {
  commitHash = process.env.GIT_COMMIT || process.env.VITE_COMMIT || 'dev';
}

const version = (pkg.version || '1.0.0').replace(/^v/, '');
const appVersion = `${version}-${commitHash}`;
const appTitle = manifestData['text-title'];
const appSeoTitle = manifestData['text-seo-title'];
const appDescription = manifestData.description;
const appMetaImage = manifestData['text-meta-image'];
const pwaManifestData = Object.fromEntries(
  Object.entries(manifestData).filter(([key]) => !key.startsWith('text-'))
);
const pageDefaults = { appVersion, appDescription, appMetaImage };

const devServerRoutingPlugin = () => ({
  name: 'dev-server-routing',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = req.url ? req.url.split('?')[0] : '';
      const query = req.url && req.url.includes('?') ? '?' + req.url.split('?')[1] : '';
      if (url === '/' || url === '/index.html') {
        req.url = '/web/index.html' + query;
        next();
        return;
      }
      if (url === '/articles' || url === '/articles.html') {
        req.url = '/web/articles.html' + query;
        next();
        return;
      }
      if (url === '/app') {
        res.writeHead(302, { Location: '/app/' + query });
        res.end();
        return;
      }
      if (url === '/brand' || url === '/brand.html') {
        res.writeHead(302, { Location: '/brand/' + query });
        res.end();
        return;
      }
      if (url === '/brand/' || url === '/brand/index.html') {
        req.url = '/web/brand.html' + query;
        next();
        return;
      }
      if (serveWebpageDev(url, res, pageDefaults)) return;
      next();
    });
  }
});

const appBundleAssets = new Set();

const collectAppAssetsPlugin = () => ({
  name: 'collect-app-assets',
  generateBundle(_, bundle) {
    appBundleAssets.clear();
    const queue = Object.values(bundle)
      .filter((item) => item.type === 'chunk' && item.isEntry && item.name === 'app')
      .map((chunk) => chunk.fileName);

    while (queue.length > 0) {
      const fileName = queue.pop();
      if (!fileName || appBundleAssets.has(fileName)) continue;
      appBundleAssets.add(fileName);
      const item = bundle[fileName];
      if (item?.type !== 'chunk') continue;
      for (const dep of item.imports) queue.push(dep);
      for (const dep of item.dynamicImports) queue.push(dep);
      for (const css of item.viteMetadata?.importedCss || []) queue.push(css);
      for (const asset of item.viteMetadata?.importedAssets || []) queue.push(asset);
    }
  }
});

const generateHtmlPlugin = (command) => ({
  name: 'generate-html',
  closeBundle(error) {
    if (command === 'build' && !error) buildWebpages(pageDefaults);
  }
});

const htmlVersionPlugin = () => ({
  name: 'html-version-transform',
  transformIndexHtml(html, ctx) {
    const file = (ctx?.filename || '').replace(/\\/g, '/');
    const active = file.endsWith('/web/brand.html') ? 'brand'
      : file.endsWith('/web/articles.html') ? 'articles'
      : 'article';
    return renderTemplate(html, {
      SECONDARY_NAV: () => renderSecondaryNav({ active }),
      SECONDARY_FOOTER: () => renderSecondaryFooter({ active, appVersion }),
      APP_VERSION: appVersion,
      APP_TITLE: appTitle,
      APP_SEO_TITLE: appSeoTitle,
      APP_DESCRIPTION: appDescription,
      APP_META_IMAGE: appMetaImage,
      ARTICLE_GRID: () => renderAllArticlesGrid(pageDefaults),
      ARTICLES_FILTER_BAR: () => renderArticlesFilterBar(pageDefaults),
      ARTICLES_JSONLD: () => renderArticlesIndexJsonLd(pageDefaults),
      HOMEPAGE_GUIDES: () => renderHomepageGuides(pageDefaults),
      HERO_SAMPLE_TABLE: () => renderHeroPreviewFallback(),
    });
  }
});

export default defineConfig(({ command }) => ({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_TITLE__: JSON.stringify(appTitle),
    __APP_SEO_TITLE__: JSON.stringify(appSeoTitle),
    __APP_DESCRIPTION__: JSON.stringify(appDescription),
    __APP_META_IMAGE__: JSON.stringify(appMetaImage)
  },
  build: {
    target: ['es2022', 'chrome120', 'firefox115', 'safari16'],
    outDir: p('dist'),
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        // Points to the landing page inside web folder
        web: p('web/index.html'),
        // Points to the articles index page
        articles: p('web/articles.html'),
        // Points to index.html inside the app folder (/app/)
        app: p('app/index.html'),
        // Points to official brand page (/brand/)
        brand: p('web/brand.html')
      }
    }
  },
  plugins: [
    devServerRoutingPlugin(),
    htmlVersionPlugin(),
    collectAppAssetsPlugin(),
    generateHtmlPlugin(command),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['logo.svg', 'favicon.ico'],
      workbox: {
        cacheId: appVersion,
        cleanupOutdatedCaches: true,
        navigateFallback: null,
        ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^sample$/, /^shared$/, /^link$/],
        importScripts: ['/sw-share-target.js'],
        globPatterns: [
          'app/index.html',
          'assets/*.{js,css,woff2,svg,png}',
          'csv-files/base-sample.csv'
        ],
        globIgnores: [
          '**/dev-dist/**',
          '**/sw-share-target.js'
        ],
        manifestTransforms: [
          (entries) => {
            if (command !== 'build') return { manifest: entries, warnings: [] };
            if (appBundleAssets.size === 0) {
              throw new Error('PWA precache failed: could not resolve assets for "app" entry.');
            }
            return {
              manifest: entries.filter((entry) => {
                const url = entry.url.replace(/^\//, '');
                return !url.startsWith('assets/') || appBundleAssets.has(url);
              }),
              warnings: []
            };
          }
        ]
      },

      // ENABLE PWA IN DEV MODE
      devOptions: {
        enabled: true,
        type: 'module',
        suppressWarnings: true
      },

      manifest: {
        ...pwaManifestData,
        version: appVersion
      }
    })
  ]
}));
