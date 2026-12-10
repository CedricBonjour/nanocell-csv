import { resolve, join } from 'path';
import {
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  existsSync,
  readdirSync,
  mkdirSync,
  statSync
} from 'fs';
import { Marked } from 'marked';
import { CsvParser } from './app/core/Csv.ts';

const p = (f) => resolve(__dirname, f);
const siteOrigin = 'https://www.nanocell-csv.com';

export const ARTICLE_CATEGORIES = {
  integrity: {
    id: 'integrity',
    label: 'Data Integrity & Excel',
    description: 'Stop spreadsheets from corrupting leading zeros, dates, phone numbers, and 64-bit IDs.'
  },
  'sql-cleaning': {
    id: 'sql-cleaning',
    label: 'SQL & Data Cleaning',
    description: 'Sanitize headers, locale numbers, currencies, NULLs, and duplicates for databases.'
  },
  'dialects-standards': {
    id: 'dialects-standards',
    label: 'Encodings & Standards',
    description: 'Fix mojibake, UTF-8 BOM, delimiters, line endings, and RFC 4180 quoting.'
  },
  workflows: {
    id: 'workflows',
    label: 'Filtering & Power Workflows',
    description: 'Regex filtering, multi-GB previews & streaming, offline conversion, transposition, and keyboard speed.'
  },
  'platforms-teams': {
    id: 'platforms-teams',
    label: 'Imports, Teams & Comparisons',
    description: 'Platform import fixes, team guardrails, zero-admin installs, and editor comparisons.'
  }
};

export const CATEGORY_ORDER = [
  'integrity',
  'sql-cleaning',
  'dialects-standards',
  'workflows',
  'platforms-teams'
];

const FEATURED_ARTICLE_ORDER = [
  'edit-csv-without-losing-leading-zeros',
  'clean-csv-for-sql-database-import',
  'open-large-csv-files',
  'fix-csv-encoding-and-delimiters',
  'why-excel-corrupts-csv-files',
  'postgresql-copy-csv-null-vs-empty-string',
  'filter-and-search-csv-files-regex-offline',
  'normalize-european-numbers-and-currency-in-csv',
  'rfc-4180-csv-standard-quotes-newlines-guide',
  'convert-csv-to-json-markdown-tsv-offline',
  'stop-colleagues-corrupting-csv-files',
  'best-free-offline-csv-editors-comparison',
  'free-offline-csv-editor-and-validator',
  'pwa-showcase'
];

const escapeHtml = (str = '') =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const stripHtml = (html = '') =>
  String(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

const toAbsoluteUrl = (url = '', fallback = '') => {
  if (!url) return fallback;
  if (/^https?:\/\//i.test(url)) return url;
  return `${siteOrigin}${url.startsWith('/') ? '' : '/'}${url}`;
};

const toLocalUrl = (url = '', fallback = '/nanocell_meta_image_banner.webp') => {
  if (!url) return fallback;
  return String(url).replace(/^https?:\/\/(www\.)?nanocell-csv\.com\//i, '/');
};

const safeJsonLd = (obj) =>
  JSON.stringify(obj, null, 2).replace(/<\//g, '<\\/');

function unquoteScalar(raw = '') {
  const s = String(raw).trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function parseInlineList(raw = '') {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === quote && inner[i - 1] !== '\\') quote = null;
      current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      if (current.trim()) items.push(unquoteScalar(current));
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) items.push(unquoteScalar(current));
  return items;
}

export function parseFrontmatter(rawMd = '') {
  const normalized = String(rawMd).replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: normalized };

  const yamlBlock = match[1];
  const body = match[2];
  const meta = {};
  const lines = yamlBlock.split('\n');

  let currentKey = null;
  let currentFaqItem = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;

    // Top-level key: value
    const topMatch = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (topMatch) {
      currentKey = topMatch[1];
      currentFaqItem = null;
      const val = topMatch[2].trim();
      if (!val) {
        meta[currentKey] = [];
      } else {
        const inlineArr = parseInlineList(val);
        meta[currentKey] = inlineArr !== null ? inlineArr : unquoteScalar(val);
      }
      continue;
    }

    // List item under faq or string array
    const faqStartMatch = line.match(/^\s+-\s+q:\s*(.+)$/);
    if (faqStartMatch && currentKey === 'faq') {
      if (!Array.isArray(meta.faq)) meta.faq = [];
      currentFaqItem = { q: unquoteScalar(faqStartMatch[1]), a: '' };
      meta.faq.push(currentFaqItem);
      continue;
    }

    const faqAnswerMatch = line.match(/^\s+a:\s*(.+)$/);
    if (faqAnswerMatch && currentKey === 'faq' && currentFaqItem) {
      currentFaqItem.a = unquoteScalar(faqAnswerMatch[1]);
      continue;
    }

    const listItemMatch = line.match(/^\s+-\s+(.+)$/);
    if (listItemMatch && currentKey) {
      if (!Array.isArray(meta[currentKey])) meta[currentKey] = [];
      meta[currentKey].push(unquoteScalar(listItemMatch[1]));
    }
  }

  return { meta, body };
}

function slugifyHeading(text = '') {
  return String(text)
    .toLowerCase()
    .replace(/[`'"()[\]{}]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

function truncateAtWord(text = '', maxLen = 155) {
  const clean = String(text).trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 20 ? sliced.slice(0, lastSpace) : sliced).trimEnd()}…`;
}

export function formatMetaTitle(title = '', suffix = 'NanoCell CSV', maxLen = 60) {
  const clean = String(title).trim();
  if (clean.length <= maxLen && /nanocell/i.test(clean)) return clean;
  const withFullSuffix = `${clean} — ${suffix}`;
  if (withFullSuffix.length <= maxLen) return withFullSuffix;
  const withShortSuffix = `${clean} — NanoCell`;
  if (withShortSuffix.length <= maxLen) return withShortSuffix;
  if (clean.length <= maxLen) return clean;
  return truncateAtWord(clean, maxLen);
}

export function renderTermsHtml({ appMetaImage = '' } = {}) {
  const pageTpl = readFileSync(p('templates/terms.html'), 'utf-8');
  const md = (f) => new Marked().parse(readFileSync(p(f), 'utf-8'));
  const title = 'Terms of Use & License';
  const metaTitle = formatMetaTitle(title);
  const description = 'Terms of Use and PolyForm Strict License 1.0.0 for NanoCell CSV Editor.';
  const canonicalUrl = `${siteOrigin}/terms_of_use_and_license.html`;

  return pageTpl
    .replace(/\{\{META_TITLE\}\}/g, escapeHtml(metaTitle))
    .replace(/\{\{TITLE\}\}/g, escapeHtml(title))
    .replace(/\{\{DESCRIPTION\}\}/g, escapeHtml(description))
    .replace(/\{\{CANONICAL_URL\}\}/g, canonicalUrl)
    .replace(/\{\{OG_IMAGE\}\}/g, escapeHtml(appMetaImage))
    .replace(/\{\{TERMS_BODY\}\}/g, md('TERMS_OF_USE.md'))
    .replace(/\{\{LICENSE_BODY\}\}/g, md('LICENSE.md'));
}

export function parseArticleData(mdFilePath, slug, { appDescription = '', appMetaImage = '' } = {}) {
  const rawMd = readFileSync(mdFilePath, 'utf-8');
  const { meta, body } = parseFrontmatter(rawMd);

  const titleMatch = body.match(/^#\s+(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim() : slug.replace(/-/g, ' ');

  const bodyImgMatch = body.match(/!\[([^\]]*)\]\(((?:https?:\/\/[^)\s]+|\/[^)\s]+)\.(?:webp|png|jpe?g|gif))\)/i);
  const ogImage = meta.ogImage
    ? toAbsoluteUrl(meta.ogImage, appMetaImage)
    : bodyImgMatch
      ? toAbsoluteUrl(bodyImgMatch[2].trim(), appMetaImage)
      : appMetaImage;
  const ogAlt = meta.ogAlt || (bodyImgMatch && bodyImgMatch[1]?.trim()) || title;

  const cleanedMd = body
    .replace(/^#\s+.+$/m, '')
    .trim()
    .replace(/(!\[[^\]]*\]\()https?:\/\/(www\.)?nanocell-csv\.com\//gi, '$1/');

  const headings = [];
  const slugCounts = new Map();
  let imageIndex = 0;

  const articleMarked = new Marked({ breaks: true });
  articleMarked.use({
    renderer: {
      heading({ tokens, depth }) {
        const rendered = this.parser.parseInline(tokens);
        const plain = stripHtml(rendered);
        let id = slugifyHeading(plain);
        const count = slugCounts.get(id) || 0;
        slugCounts.set(id, count + 1);
        if (count > 0) id = `${id}-${count + 1}`;
        if (depth === 2 || depth === 3) {
          headings.push({ depth, id, text: plain });
        }
        return `<h${depth} id="${escapeHtml(id)}">${rendered}</h${depth}>\n`;
      },
      table(token) {
        const colCount = token.header.length;
        const plainHeaders = token.header.map((cell) => stripHtml(this.parser.parseInline(cell.tokens)));
        const headCells = token.header
          .map((cell) => {
            const align = cell.align ? ` style="text-align:${escapeHtml(cell.align)}"` : '';
            return `<th scope="col"${align}>${this.parser.parseInline(cell.tokens)}</th>`;
          })
          .join('');
        const bodyRows = token.rows
          .map((row) => {
            const cells = row
              .map((cell, idx) => {
                const align = cell.align ? ` style="text-align:${escapeHtml(cell.align)}"` : '';
                const label = plainHeaders[idx] ? ` data-label="${escapeHtml(plainHeaders[idx])}"` : '';
                return `<td${label}${align}>${this.parser.parseInline(cell.tokens)}</td>`;
              })
              .join('');
            return `<tr>${cells}</tr>`;
          })
          .join('\n');
        return `<div class="table-wrap" data-cols="${colCount}"><table><thead><tr>${headCells}</tr></thead><tbody>\n${bodyRows}\n</tbody></table></div>\n`;
      },
      image({ href, title: imgTitle, text }) {
        const cleanHref = toLocalUrl(href || '');
        const isFirst = imageIndex++ === 0;
        const isSvg = /\.svg(\?|$)/i.test(cleanHref);
        const loadingAttr = isFirst || isSvg ? '' : ' loading="lazy"';
        const priorityAttr = isFirst && !isSvg ? ' fetchpriority="high"' : '';
        const titleAttr = imgTitle ? ` title="${escapeHtml(imgTitle)}"` : '';
        return `<img src="${escapeHtml(cleanHref)}" alt="${escapeHtml(text || '')}"${titleAttr}${loadingAttr}${priorityAttr} decoding="async" />`;
      }
    }
  });

  const htmlBody = articleMarked.parse(cleanedMd);
  const firstParagraph =
    Array.from(htmlBody.matchAll(/<p>([\s\S]*?)<\/p>/gi), (m) => stripHtml(m[1])).find(Boolean) ||
    appDescription;
  const description = meta.description
    ? String(meta.description).trim()
    : truncateAtWord(firstParagraph, 155);

  const plainBody = stripHtml(htmlBody);
  const wordCount = plainBody ? plainBody.split(/\s+/).length : 0;
  const readingTimeMinutes = Math.max(1, Math.round(wordCount / 220));

  const categoryId = ARTICLE_CATEGORIES[meta.category] ? meta.category : 'workflows';
  const category = ARTICLE_CATEGORIES[categoryId];

  let fallbackDate = '2026-12-06';
  try {
    fallbackDate = statSync(mdFilePath).mtime.toISOString().slice(0, 10);
  } catch {
    // ignore stat failure
  }
  const datePublished = meta.datePublished || fallbackDate;
  const dateModified = meta.dateModified || datePublished;

  const faq = Array.isArray(meta.faq)
    ? meta.faq.filter((item) => item && item.q && item.a)
    : [];

  return {
    slug,
    title,
    metaTitle: meta.metaTitle ? String(meta.metaTitle).trim() : formatMetaTitle(title),
    ogImage,
    ogAlt,
    description,
    htmlBody,
    headings,
    wordCount,
    readingTimeMinutes,
    categoryId,
    categoryLabel: category.label,
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    related: Array.isArray(meta.related) ? meta.related : [],
    datePublished,
    dateModified,
    sampleCsv: meta.sampleCsv || '',
    sampleLabel: meta.sampleLabel || '',
    ctaTitle: meta.ctaTitle || '',
    ctaBody: meta.ctaBody || '',
    priority: meta.priority || '0.7',
    faq
  };
}

export function getAllArticles(defaults = {}) {
  const articlesDir = p('articles');
  if (!existsSync(articlesDir)) return [];
  return readdirSync(articlesDir)
    .filter((f) => f.toLowerCase().endsWith('.md'))
    .sort()
    .map((file) => parseArticleData(join(articlesDir, file), file.replace(/\.md$/i, ''), defaults));
}

function sortByFeaturedOrder(articles = []) {
  return [...articles].sort((a, b) => {
    const idxA = FEATURED_ARTICLE_ORDER.indexOf(a.slug);
    const idxB = FEATURED_ARTICLE_ORDER.indexOf(b.slug);
    const rankA = idxA === -1 ? Number.MAX_SAFE_INTEGER : idxA;
    const rankB = idxB === -1 ? Number.MAX_SAFE_INTEGER : idxB;
    return rankA - rankB || a.slug.localeCompare(b.slug);
  });
}

function rotatedSlice(items = [], offset = 0) {
  if (!items.length) return [];
  const start = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

export function pickRelatedArticles(article, allArticles = [], count = 3) {
  const bySlug = new Map(allArticles.map((a) => [a.slug, a]));
  const picked = [];
  const seen = new Set([article.slug]);

  const addCandidate = (candidate) => {
    if (!candidate || seen.has(candidate.slug) || picked.length >= count) return;
    seen.add(candidate.slug);
    picked.push(candidate);
  };

  // 1. Explicit frontmatter related slugs
  for (const relSlug of article.related || []) {
    addCandidate(bySlug.get(relSlug));
  }

  const ordered = sortByFeaturedOrder(allArticles);
  const selfIdx = Math.max(0, ordered.findIndex((a) => a.slug === article.slug));

  // 2. Same category (rotated so siblings share inbound links evenly)
  if (picked.length < count) {
    const sameCat = ordered.filter((a) => a.categoryId === article.categoryId && !seen.has(a.slug));
    for (const candidate of rotatedSlice(sameCat, selfIdx)) {
      addCandidate(candidate);
    }
  }

  // 3. Tag overlap
  if (picked.length < count && article.tags?.length) {
    const tagSet = new Set(article.tags);
    const tagMatches = ordered
      .filter((a) => !seen.has(a.slug))
      .map((a) => ({
        article: a,
        overlap: (a.tags || []).filter((t) => tagSet.has(t)).length
      }))
      .filter((x) => x.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap);
    for (const { article: candidate } of tagMatches) {
      addCandidate(candidate);
    }
  }

  // 4. Deterministic rotated fallback across remaining articles
  if (picked.length < count) {
    const remaining = ordered.filter((a) => !seen.has(a.slug));
    for (const candidate of rotatedSlice(remaining, selfIdx)) {
      addCandidate(candidate);
    }
  }

  return picked.slice(0, count);
}

export function renderArticleCards(articles = []) {
  const cardTpl = readFileSync(p('templates/article-card.html'), 'utf-8');
  return articles
    .map((a) =>
      cardTpl
        .replace(/\{\{SLUG\}\}/g, escapeHtml(a.slug))
        .replace(/\{\{READING_TIME\}\}/g, String(a.readingTimeMinutes))
        .replace(/\{\{TITLE\}\}/g, escapeHtml(a.title))
        .replace(/\{\{DESCRIPTION\}\}/g, escapeHtml(a.description))
    )
    .join('\n');
}

export function renderAllArticlesGrid(defaults = {}) {
  const ranked = sortByFeaturedOrder(getAllArticles(defaults));
  const byCategory = new Map();
  for (const a of ranked) {
    if (!byCategory.has(a.categoryId)) byCategory.set(a.categoryId, []);
    byCategory.get(a.categoryId).push(a);
  }
  const sections = [];
  for (const catId of CATEGORY_ORDER) {
    const items = byCategory.get(catId);
    const cat = ARTICLE_CATEGORIES[catId];
    if (!items?.length || !cat) continue;
    const rowsHtml = items
      .map(
        (a) => `  <a class="article-list-row" href="/article/${escapeHtml(a.slug)}.html" data-category="${escapeHtml(a.categoryId)}">
    <span class="article-list-title">${escapeHtml(a.title)}</span>
    <span class="article-list-time">${a.readingTimeMinutes} min read</span>
  </a>`
      )
      .join('\n');
    sections.push(
      `<section class="article-theme-group" data-category="${escapeHtml(catId)}" aria-labelledby="theme-${escapeHtml(catId)}">
  <h2 class="article-theme-heading" id="theme-${escapeHtml(catId)}">${escapeHtml(cat.label)}</h2>
${rowsHtml}
</section>`
    );
  }
  return sections.join('\n');
}

export function renderArticlesFilterBar(defaults = {}) {
  const all = getAllArticles(defaults);
  const counts = new Map();
  for (const a of all) {
    counts.set(a.categoryId, (counts.get(a.categoryId) || 0) + 1);
  }
  const pills = [
    `<button type="button" class="filter-pill active" data-filter="all" aria-pressed="true">All Guides <span class="filter-count">${all.length}</span></button>`
  ];
  for (const catId of CATEGORY_ORDER) {
    const cat = ARTICLE_CATEGORIES[catId];
    const count = counts.get(catId) || 0;
    if (!cat || count === 0) continue;
    pills.push(
      `<button type="button" class="filter-pill" data-filter="${escapeHtml(catId)}" aria-pressed="false">${escapeHtml(cat.label)} <span class="filter-count">${count}</span></button>`
    );
  }
  return `<div class="articles-filter-bar" role="group" aria-label="Filter guides by topic">${pills.join('')}</div>`;
}

export function renderArticlesIndexJsonLd(defaults = {}) {
  const articles = sortByFeaturedOrder(getAllArticles(defaults));
  const collectionUrl = `${siteOrigin}/articles.html`;
  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': `${collectionUrl}#collection`,
        name: 'CSV Guides, Tutorials & Data Integrity Playbooks — NanoCell CSV',
        description: 'Practical guides on editing CSV files without Excel corruption, cleaning SQL imports, fixing UTF-8 encodings and delimiters, regex filtering, and previewing multi-GB datasets offline.',
        url: collectionUrl,
        inLanguage: 'en-US',
        publisher: {
          '@type': 'Organization',
          name: 'NanoCell CSV',
          url: `${siteOrigin}/`,
          logo: {
            '@type': 'ImageObject',
            url: `${siteOrigin}/favicon-512x512.png`
          }
        },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: articles.length,
          itemListElement: articles.map((a, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            url: `${siteOrigin}/article/${a.slug}.html`,
            name: a.title
          }))
        }
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteOrigin}/` },
          { '@type': 'ListItem', position: 2, name: 'Articles & Guides', item: collectionUrl }
        ]
      }
    ]
  };
  return safeJsonLd(graph);
}

export function renderHomepageGuides(defaults = {}) {
  const all = getAllArticles(defaults);
  const bySlug = new Map(all.map((a) => [a.slug, a]));
  const preferredSlugs = [
    'why-excel-corrupts-csv-files',
    'edit-csv-without-losing-leading-zeros',
    'clean-csv-for-sql-database-import',
    'open-large-csv-files',
    'fix-csv-encoding-and-delimiters',
    'filter-and-search-csv-files-regex-offline'
  ];
  const featured = preferredSlugs
    .map((s) => bySlug.get(s))
    .filter(Boolean);
  if (featured.length < 6) {
    const seen = new Set(featured.map((a) => a.slug));
    for (const a of sortByFeaturedOrder(all)) {
      if (featured.length >= 6) break;
      if (!seen.has(a.slug)) {
        seen.add(a.slug);
        featured.push(a);
      }
    }
  }
  const listItemsHtml = featured
    .map((a) => `<li><a href="/article/${escapeHtml(a.slug)}.html">${escapeHtml(a.title)}</a></li>`)
    .join('\n          ');

  return `<div class="faq-guides" aria-label="Popular CSV Guides">
        <strong class="faq-guides-title">Popular CSV Guides</strong>
        <ul class="faq-guides-list">
          ${listItemsHtml}
        </ul>
        <a class="faq-guides-all" href="/articles.html">Browse all ${all.length} guides &rarr;</a>
      </div>`;
}

export function renderSecondaryNav({ active = 'article' } = {}) {
  const labels = {
    articles: 'Articles Navigation',
    brand: 'Brand Navigation',
    article: 'Article Navigation'
  };
  const navLabel = labels[active] || 'Site Navigation';
  const articlesLink = active === 'article'
    ? '\n      <a class="nav-link" href="/articles.html">Guides</a>'
    : '';
  return `<nav class="site-nav" aria-label="${navLabel}">
    <a class="nav-brand" href="/" aria-label="NanoCell CSV Editor">
      <img src="/logo.svg" alt="NanoCell CSV Editor Logo" width="29" height="29" />
      <span>NanoCell</span>
      <span class="nav-brand-sub">CSV Editor</span>
    </a>
    <div class="nav-actions">
      <a class="nav-link" href="/">&larr; Home</a>${articlesLink}
      <a class="btn" href="/app/" target="_blank" rel="noopener">Launch Editor &rarr;</a>
    </div>
  </nav>`;
}

export function renderSecondaryFooter({ active = 'article', appVersion = '' } = {}) {
  const versionText = appVersion ? `NanoCell CSV &bull; Version ${escapeHtml(appVersion)}` : 'NanoCell CSV';
  const links = [
    '<a href="/">Home</a>',
    '<a href="/app/" target="_blank" rel="noopener">Web App</a>',
    '<a href="https://apps.microsoft.com/detail/9NCS78MC780R" target="_blank" rel="noopener">Microsoft Store</a>',
    '<a href="https://github.com/CedricBonjour/nanocell-csv" target="_blank" rel="noopener">GitHub</a>',
    ...(active !== 'articles' ? ['<a href="/articles.html">Articles</a>'] : []),
    ...(active !== 'brand' ? ['<a href="/brand/">Brand Assets</a>'] : []),
    '<a href="/terms_of_use_and_license.html">Terms &amp; License</a>'
  ].join('\n        ');
  return `<footer class="article-footer">
    <div class="article-footer-inner">
      <span>${versionText}</span>
      <div class="article-footer-links">
        ${links}
      </div>
    </div>
  </footer>`;
}

export function renderHeroPreviewFallback(startRow = 17, endRow = 28) {
  const csvPath = p('public/csv-files/base-sample.csv');
  if (!existsSync(csvPath)) return '';
  const parser = new CsvParser({ delimiter: ',' });
  const rows = parser.parseChunk(readFileSync(csvPath, 'utf-8'), true);
  const headers = rows[0] || [];
  const slice = rows.slice(startRow - 1, endRow);
  const headCells = ['<th scope="col"></th>', ...headers.map((h) => `<th scope="col">${escapeHtml(h)}</th>`)].join('');
  const bodyRows = slice
    .map((r, idx) => {
      const rowNum = startRow + idx;
      const cells = headers.map((_, x) => `<td>${escapeHtml(r[x] ?? '')}</td>`).join('');
      return `<tr><th scope="row">${rowNum}</th>${cells}</tr>`;
    })
    .join('\n');
  return `<table class="hero-fallback-table" data-total-rows="${rows.length}" aria-label="NanoCell CSV sample data preview (rows ${startRow} to ${endRow})"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
}

export function resolveArticleCssHref() {
  const assetsDir = p('dist/assets');
  if (!existsSync(assetsDir)) return '/web/article-theme.css';
  const match = readdirSync(assetsDir).find((f) => /^article-theme-.*\.css$/.test(f));
  return match ? `/assets/${match}` : '/web/article-theme.css';
}

export function resolveLiveWidgetsJsHref() {
  const assetsDir = p('dist/assets');
  if (!existsSync(assetsDir)) return '/web/live-widgets.js';
  const match = readdirSync(assetsDir).find((f) => /^live-widgets-.*\.js$/.test(f));
  return match ? `/assets/${match}` : '/web/live-widgets.js';
}

function buildArticleJsonLd(article) {
  const canonicalUrl = `${siteOrigin}/article/${article.slug}.html`;
  const graph = [
    {
      '@type': 'TechArticle',
      '@id': `${canonicalUrl}#article`,
      headline: article.title,
      description: article.description,
      image: article.ogImage,
      url: canonicalUrl,
      inLanguage: 'en-US',
      datePublished: article.datePublished,
      dateModified: article.dateModified,
      articleSection: article.categoryLabel,
      ...(article.tags?.length ? { keywords: article.tags.join(', ') } : {}),
      wordCount: article.wordCount,
      author: {
        '@type': 'Person',
        name: 'Cedric Bonjour',
        url: 'https://CedricBonjour.github.io/'
      },
      publisher: {
        '@type': 'Organization',
        name: 'NanoCell CSV',
        url: `${siteOrigin}/`,
        logo: {
          '@type': 'ImageObject',
          url: `${siteOrigin}/favicon-512x512.png`
        }
      },
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': canonicalUrl
      }
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteOrigin}/` },
        { '@type': 'ListItem', position: 2, name: 'Articles & Guides', item: `${siteOrigin}/articles.html` },
        { '@type': 'ListItem', position: 3, name: article.title, item: canonicalUrl }
      ]
    }
  ];

  if (article.faq?.length) {
    graph.push({
      '@type': 'FAQPage',
      '@id': `${canonicalUrl}#faq`,
      mainEntity: article.faq.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.a
        }
      }))
    });
  }

  return safeJsonLd({
    '@context': 'https://schema.org',
    '@graph': graph
  });
}

function renderBreadcrumbs(article) {
  return `<nav class="breadcrumbs" aria-label="Breadcrumb">
        <a href="/">Home</a>
        <span aria-hidden="true">/</span>
        <a href="/articles.html">Articles &amp; Guides</a>
        <span aria-hidden="true">/</span>
        <span aria-current="page">${escapeHtml(article.title)}</span>
      </nav>`;
}

function renderArticleMeta(article) {
  return `<div class="article-meta">
        <a class="article-cat-pill" href="/articles.html#${escapeHtml(article.categoryId)}">${escapeHtml(article.categoryLabel)}</a>
        <span class="article-meta-sep" aria-hidden="true">&bull;</span>
        <time datetime="${escapeHtml(article.dateModified)}">Updated ${escapeHtml(article.dateModified)}</time>
        <span class="article-meta-sep" aria-hidden="true">&bull;</span>
        <span>${article.readingTimeMinutes} min read</span>
        <span class="article-meta-sep" aria-hidden="true">&bull;</span>
        <span>By Cedric Bonjour</span>
      </div>`;
}

function renderToc(headings = []) {
  const topLevel = headings.filter((h) => h.depth === 2);
  if (topLevel.length < 3) return '';
  const items = topLevel
    .map((h) => `<li><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`)
    .join('\n          ');
  return `<details class="article-toc" open>
        <summary>On this page</summary>
        <ol>
          ${items}
        </ol>
      </details>`;
}

function renderFaqSection(faq = []) {
  if (!faq.length) return '';
  const items = faq
    .map(
      (item) => `<details class="article-faq-item">
          <summary>${escapeHtml(item.q)}</summary>
          <p>${escapeHtml(item.a)}</p>
        </details>`
    )
    .join('\n      ');
  return `<section class="article-faq" id="faq" aria-label="Frequently Asked Questions">
      <h2>Frequently Asked Questions</h2>
      ${items}
    </section>`;
}

function renderCtaBanner(article) {
  const title = article.ctaTitle || 'Ready to Edit CSVs Without Fear?';
  const body = article.ctaBody || 'Open, validate, and clean CSV files right in your browser—100% offline, zero telemetry, and zero data corruption.';
  const sampleBtn = article.sampleCsv
    ? `\n        <a class="btn btn-outline-light btn-lg" href="/app/?sample=${encodeURIComponent(article.sampleCsv)}" target="_blank" rel="noopener">${escapeHtml(article.sampleLabel || 'Try Sample CSV in Editor')} &rarr;</a>`
    : '';
  return `<div class="cta-banner">
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(body)}</p>
      <div class="cta-actions">
        <a class="btn btn-lg" href="/app/" target="_blank" rel="noopener">Launch NanoCell CSV Editor &rarr;</a>${sampleBtn}
      </div>
    </div>`;
}

export function renderArticleHtml(
  article,
  allArticles = [],
  { articleCssHref = '/web/article-theme.css', liveWidgetsJsHref = '/web/live-widgets.js', appVersion = '' } = {}
) {
  const pageTpl = readFileSync(p('templates/article.html'), 'utf-8');
  const related = pickRelatedArticles(article, allArticles, 3);
  const moreArticlesHtml = renderArticleCards(related);

  const hasLiveWidget = /<nc-live-[a-z-]+/i.test(article.htmlBody);
  const liveWidgetsScript = hasLiveWidget
    ? `<script type="module" src="${escapeHtml(liveWidgetsJsHref)}"></script>`
    : '';

  const canonicalUrl = `${siteOrigin}/article/${article.slug}.html`;
  const metaTitle = article.metaTitle || formatMetaTitle(article.title);

  return pageTpl
    .replace(/\{\{META_TITLE\}\}/g, escapeHtml(metaTitle))
    .replace(/\{\{TITLE\}\}/g, escapeHtml(article.title))
    .replace(/\{\{DESCRIPTION\}\}/g, escapeHtml(article.description))
    .replace(/\{\{CANONICAL_URL\}\}/g, canonicalUrl)
    .replace(/\{\{OG_IMAGE\}\}/g, escapeHtml(article.ogImage))
    .replace(/\{\{OG_ALT\}\}/g, escapeHtml(article.ogAlt || article.title))
    .replace(/\{\{DATE_PUBLISHED\}\}/g, escapeHtml(article.datePublished))
    .replace(/\{\{DATE_MODIFIED\}\}/g, escapeHtml(article.dateModified))
    .replace(/\{\{CATEGORY_LABEL\}\}/g, escapeHtml(article.categoryLabel))
    .replace(/\{\{ARTICLE_CSS_HREF\}\}/g, escapeHtml(articleCssHref))
    .replace(/\{\{LIVE_WIDGETS_SCRIPT\}\}/g, liveWidgetsScript)
    .replace(/\{\{JSON_LD\}\}/g, () => buildArticleJsonLd(article))
    .replace(/\{\{SECONDARY_NAV\}\}/g, () => renderSecondaryNav({ active: 'article' }))
    .replace(/\{\{BREADCRUMBS\}\}/g, () => renderBreadcrumbs(article))
    .replace(/\{\{ARTICLE_META\}\}/g, () => renderArticleMeta(article))
    .replace(/\{\{TOC\}\}/g, () => renderToc(article.headings))
    .replace(/\{\{BODY\}\}/g, article.htmlBody)
    .replace(/\{\{FAQ_SECTION\}\}/g, () => renderFaqSection(article.faq))
    .replace(/\{\{CTA_BANNER\}\}/g, () => renderCtaBanner(article))
    .replace(/\{\{MORE_ARTICLES\}\}/g, moreArticlesHtml)
    .replace(/\{\{SECONDARY_FOOTER\}\}/g, () => renderSecondaryFooter({ active: 'article', appVersion }));
}

export function writeSitemap(sitemapPath, articles = []) {
  const ordered = sortByFeaturedOrder(articles);
  const latestArticleDate = ordered.reduce(
    (max, a) => (a.dateModified > max ? a.dateModified : max),
    '2026-12-06'
  );
  const urls = [
    { loc: `${siteOrigin}/`, lastmod: latestArticleDate, changefreq: 'weekly', priority: '1.0' },
    { loc: `${siteOrigin}/articles.html`, lastmod: latestArticleDate, changefreq: 'weekly', priority: '0.9' },
    { loc: `${siteOrigin}/brand/`, lastmod: '2026-12-06', changefreq: 'monthly', priority: '0.5' },
    { loc: `${siteOrigin}/terms_of_use_and_license.html`, lastmod: '2026-10-12', changefreq: 'monthly', priority: '0.4' },
    ...ordered.map((a) => ({
      loc: `${siteOrigin}/article/${a.slug}.html`,
      lastmod: a.dateModified || latestArticleDate,
      changefreq: 'monthly',
      priority: String(a.priority || '0.7')
    }))
  ];
  const entries = urls
    .map(
      (u) => `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
    )
    .join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
  writeFileSync(sitemapPath, xml, 'utf-8');
}

export function syncSitemapWithArticles(sitemapPath, articles) {
  writeSitemap(sitemapPath, articles);
}

export function serveWebpageDev(url, res, defaults = {}) {
  if (url === '/terms_of_use_and_license.html' || url === '/terms_of_use_and_license') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(renderTermsHtml(defaults));
    return true;
  }

  const articleMatch = url.match(/^\/article\/([a-zA-Z0-9_-]+)(?:\.html)?$/);
  if (!articleMatch) return false;

  const slug = articleMatch[1];
  const mdPath = p(`articles/${slug}.md`);
  if (!existsSync(mdPath)) return false;

  const allArticles = getAllArticles(defaults);
  const current = allArticles.find((a) => a.slug === slug) || parseArticleData(mdPath, slug, defaults);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(renderArticleHtml(current, allArticles, { appVersion: defaults.appVersion }));
  return true;
}

export function buildWebpages(defaults = {}) {
  if (existsSync(p('dist/web/index.html'))) {
    renameSync(p('dist/web/index.html'), p('dist/index.html'));
  }
  if (existsSync(p('dist/web/articles.html'))) {
    renameSync(p('dist/web/articles.html'), p('dist/articles.html'));
  }
  if (existsSync(p('dist/web/brand.html'))) {
    mkdirSync(p('dist/brand'), { recursive: true });
    renameSync(p('dist/web/brand.html'), p('dist/brand/index.html'));
  }
  rmSync(p('dist/web'), { recursive: true, force: true });
  writeFileSync(p('dist/terms_of_use_and_license.html'), renderTermsHtml(defaults), 'utf-8');

  const allArticles = getAllArticles(defaults);
  if (allArticles.length === 0) return;

  const articleCssHref = resolveArticleCssHref();
  const liveWidgetsJsHref = resolveLiveWidgetsJsHref();
  const outArticleDir = p('dist/article');
  mkdirSync(outArticleDir, { recursive: true });
  for (const article of allArticles) {
    writeFileSync(
      join(outArticleDir, `${article.slug}.html`),
      renderArticleHtml(article, allArticles, {
        articleCssHref,
        liveWidgetsJsHref,
        appVersion: defaults.appVersion
      }),
      'utf-8'
    );
  }
  writeSitemap(p('dist/sitemap.xml'), allArticles);
}
