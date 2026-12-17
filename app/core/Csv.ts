/**
 * @file app/core/Csv.ts
 * Streaming RFC 4180 / Backslash CSV parser, delimiter auto-detector, and multi-format serializer
 * (CSV, TSV, JSON, Markdown) with selective quoting, newline save guardrails, and fixed-width padding.
 * ZERO browser/DOM imports.
 */

import { type CellValue, normalizeCellValue, displayCellValue, detectHasHeader, QUOTED_EMPTY_CELL } from './Dataframe.ts';
import {
  ENCODING_OPTIONS,
  DELIMITER_META,
  ESCAPE_MODE_OPTIONS,
  QUOTE_CHAR_OPTIONS,
  NULL_TOKEN_OPTIONS,
  COMMENT_CHAR_OPTIONS,
  type EscapeMode,
  type QuoteChar,
  type NullToken,
  type CommentChar,
  type PreserveQuotedEmptyMode,
  escapeHtml,
  isNumeric,
  isIsoDate,
  isUrl,
  WORD_BOOL_TOKENS,
  CURRENCY_SYMBOL_ALT,
  CURRENCY_ALPHA_ALT,
  MONO_FONT_STACK,
} from './catalog.ts';

export interface CsvDialect {
  readonly delimiter: string;
  readonly quoteChar: string;
  readonly escapeMode: EscapeMode;
  readonly lineTerminator: '\r\n' | '\n' | '\r';
  readonly hasHeader: boolean;
  readonly allowNewlinesOnSave?: boolean;
  readonly trailingNewline?: boolean;
  readonly fixedWidth?: number;
  readonly trimUnquotedWhitespace?: boolean;
  readonly quoteAlways?: boolean;
  readonly commentChar?: string;
  readonly nullToken?: string;
  readonly parseSepDirective?: boolean;
  readonly skipMetadataHeaders?: boolean;
  readonly encoding?: string;
  readonly hasBom?: boolean;
  readonly preserveQuotedEmpty?: boolean;
}

export const DEFAULT_CSV_DIALECT: CsvDialect = {
  delimiter: ',',
  quoteChar: '"',
  escapeMode: 'rfc',
  lineTerminator: '\r\n',
  hasHeader: false,
  allowNewlinesOnSave: true,
  trailingNewline: false,
  fixedWidth: 0,
  trimUnquotedWhitespace: false,
  quoteAlways: false,
  commentChar: '',
  nullToken: '',
  parseSepDirective: false,
  skipMetadataHeaders: false,
  hasBom: false,
  preserveQuotedEmpty: false
};

export function normalizeEscapeMode(val?: string | null): EscapeMode {
  if (val === 'backslash_c') return 'backslash_c';
  if (val === 'backslash' || val === '\\') return 'backslash';
  return 'rfc';
}

export function formatEscapeModeLabel(mode?: string | null): string {
  const norm = normalizeEscapeMode(mode);
  return ESCAPE_MODE_OPTIONS.find(o => o.value === norm)?.label || 'RFC 4180 ("")';
}

export function normalizeQuoteChar(val?: string | null): QuoteChar {
  if (val === "'") return "'";
  if (val === '' || val === 'NONE' || val === 'none') return '';
  return '"';
}

export function formatQuoteCharLabel(val?: string | null): string {
  const norm = normalizeQuoteChar(val);
  return QUOTE_CHAR_OPTIONS.find(o => o.value === norm)?.label || 'Double (")';
}

export function normalizeNullToken(val?: string | null): NullToken {
  return val === '\\N' ? '\\N' : '';
}

export function formatNullTokenLabel(val?: string | null): string {
  const norm = normalizeNullToken(val);
  return NULL_TOKEN_OPTIONS.find(o => o.value === norm)?.label || 'Empty (,,)';
}

export function normalizeCommentChar(val?: string | null): CommentChar {
  if (val === '#' || val === '//' || val === '--') return val;
  return '';
}

export function formatCommentCharLabel(val?: string | null): string {
  const norm = normalizeCommentChar(val);
  return COMMENT_CHAR_OPTIONS.find(o => o.value === norm)?.label || 'None';
}

export function normalizePreserveQuotedEmptyMode(val?: string | boolean | null): PreserveQuotedEmptyMode {
  if (val === true || val === 'true' || val === 'on') return 'on';
  if (val === 'auto') return 'auto';
  return 'off';
}

export function parseCustomDelimiter(raw?: string | null): string {
  if (!raw) return ',';
  if (raw === 'TAB' || raw === '\\t') return '\t';
  if (raw === 'SOH' || raw === '\\x01' || raw === '\\X01') return '\x01';
  const hexMatch = /^\\x([0-9a-fA-F]{2})$/.exec(raw);
  if (hexMatch) {
    const code = parseInt(hexMatch[1], 16);
    if (code > 0 && code !== 0x0A && code !== 0x0D) return String.fromCharCode(code);
  }
  const ch = raw[0];
  if (!ch || ch === '\n' || ch === '\r') return ',';
  return ch;
}

export function normalizeDelimiter(sep?: string | null): string {
  if (!sep) return ',';
  if (sep === 'TAB' || sep === '\\t') return '\t';
  if (sep === 'SOH' || sep === '\\x01' || sep === '\\X01') return '\x01';
  if (sep.length > 1) return parseCustomDelimiter(sep);
  return (sep === '\n' || sep === '\r') ? ',' : sep;
}

export function formatDelimiterOption(sep?: string | null): string {
  if (!sep) return ',';
  const match = DELIMITER_META.find(d => d.value === sep || d.option === sep);
  return match ? match.option : 'CUSTOM';
}

export function formatCustomDelimiterInput(sep?: string | null): string {
  if (!sep) return '';
  const code = sep.charCodeAt(0);
  if (code < 0x20 || code === 0x7F) {
    return `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return sep[0];
}

export function parseSepDirectiveLine(text: string): { readonly delimiter: string; readonly bodyStart: number } | null {
  if (!text) return null;
  const offset = text.charCodeAt(0) === 0xFEFF ? 1 : 0;
  if (!text.startsWith('sep=', offset)) return null;
  const sepIdx = offset + 4;
  if (sepIdx >= text.length) return null;
  const sep = text[sepIdx];
  if (sep === '\r' || sep === '\n') return null;
  const afterSep = sepIdx + 1;
  if (afterSep >= text.length) return { delimiter: sep, bodyStart: afterSep };
  if (text[afterSep] === '\n') return { delimiter: sep, bodyStart: afterSep + 1 };
  if (text[afterSep] === '\r') {
    return { delimiter: sep, bodyStart: text[afterSep + 1] === '\n' ? afterSep + 2 : afterSep + 1 };
  }
  return null;
}

export interface MetadataHeaderOptions {
  readonly delimiter?: string | null;
  readonly quoteChar?: string;
  readonly escapeMode?: EscapeMode;
  readonly commentChar?: string;
  readonly maxPreambleRows?: number;
}

export interface MetadataHeaderResult {
  readonly bodyStart: number;
  readonly skippedRows: number;
  readonly detectedDelimiter?: string;
}

interface ScannedMetaRecord {
  readonly start: number;
  readonly end: number;
  readonly cells: string[];
  readonly rawCols: number;
  readonly nonEmpty: number;
  readonly lastNonEmptyCol: number;
  readonly firstTrimmed: string;
  readonly isQuotedCell0: boolean;
  readonly hasEol: boolean;
}

const META_MAX_SCAN_CHARS = 32768;
const META_MAX_CELLS_CAPTURED = 64;
const META_EXCEL_ERROR_TOKENS = new Set([
  '#n/a', '#value!', '#ref!', '#div/0!', '#name?', '#num!', '#null!',
]);
const META_DATE_RE = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[T\s]\d{1,2}:\d{2}.*)?|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$/;
const META_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/;
const META_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const META_LOCALE_NUM_RE = new RegExp(
  `^(?:[+-]?\\s*(?:(?:${CURRENCY_SYMBOL_ALT})|(?:${CURRENCY_ALPHA_ALT}))\\s*[\\d.,'\\s]+(?:[.,][-–—]+)?|[+-]?[\\d.,'\\s]+(?:[.,][-–—]+)?\\s*(?:(?:${CURRENCY_SYMBOL_ALT})|%|(?:${CURRENCY_ALPHA_ALT}))|\\(\\s*(?:(?:${CURRENCY_SYMBOL_ALT})|(?:${CURRENCY_ALPHA_ALT}))?\\s*[\\d.,'\\s]+\\s*(?:(?:${CURRENCY_SYMBOL_ALT})|(?:${CURRENCY_ALPHA_ALT}))?\\s*\\)|[+-]?\\d[\\d\\s',.]*\\d(?:[.,][-–—]+)?)$`,
  'i'
);

type MetaCellKind = 'empty' | 'date' | 'special' | 'number' | 'bool' | 'text';

function classifyMetaCell(raw: string | undefined): MetaCellKind {
  const s = (raw ?? '').trim();
  if (!s) return 'empty';
  if (isIsoDate(s) || META_DATE_RE.test(s)) return 'date';
  if (isUrl(s) || META_EMAIL_RE.test(s) || META_UUID_RE.test(s)) return 'special';
  if (isNumeric(s) || (/\d/.test(s) && META_LOCALE_NUM_RE.test(s))) return 'number';
  if (WORD_BOOL_TOKENS.has(s.toLowerCase())) return 'bool';
  return 'text';
}

function scanLeadingRecords(
  sample: string,
  baseOffset: number,
  sep: string,
  quote: string,
  escapeMode: EscapeMode,
  maxRecords: number
): ScannedMetaRecord[] {
  const limit = Math.min(sample.length, baseOffset + META_MAX_SCAN_CHARS);
  const hasQuote = quote.length > 0;
  const isBackslash = escapeMode === 'backslash' || escapeMode === 'backslash_c';
  const isCEscape = escapeMode === 'backslash_c';
  const records: ScannedMetaRecord[] = [];
  let i = baseOffset;

  while (i < limit && records.length < maxRecords) {
    const start = i;
    const cells: string[] = [];
    let rawCols = 0;
    let nonEmpty = 0;
    let lastNonEmptyCol = -1;
    let isQuotedCell0 = false;
    let curCell = '';
    let inQuotes = false;
    let atFieldStart = true;
    let cellQuoted = false;
    let hasEol = false;

    const pushField = () => {
      const colIdx = rawCols++;
      if (colIdx === 0) isQuotedCell0 = cellQuoted;
      if (curCell.trim().length > 0) {
        nonEmpty++;
        lastNonEmptyCol = colIdx;
      }
      if (cells.length < META_MAX_CELLS_CAPTURED) cells.push(curCell);
      curCell = '';
      atFieldStart = true;
      cellQuoted = false;
    };

    while (i < limit) {
      const ch = sample[i];
      if (inQuotes) {
        if (isBackslash && ch === '\\' && i + 1 < limit) {
          const next = sample[i + 1];
          if (next === quote || next === '\\') {
            if (curCell.length < 256) curCell += next;
            i += 2;
            continue;
          }
          if (next === '\r' || next === '\n') {
            const step = (next === '\r' && i + 2 < limit && sample[i + 2] === '\n') ? 3 : 2;
            if (curCell.length < 256) curCell += step === 3 ? '\r\n' : next;
            i += step;
            continue;
          }
          if (isCEscape && (next === 'n' || next === 'r' || next === 't' || next === '0')) {
            if (curCell.length < 256) curCell += unescapeCChar(next);
            i += 2;
            continue;
          }
        }
        if (ch === quote) {
          if (i + 1 < limit && sample[i + 1] === quote) {
            if (curCell.length < 256) curCell += quote;
            i += 2;
          } else {
            inQuotes = false;
            i++;
          }
        } else {
          if (curCell.length < 256) curCell += ch;
          i++;
        }
      } else if (isBackslash && ch === '\\' && i + 1 < limit) {
        atFieldStart = false;
        const next = sample[i + 1];
        if (next === sep || (hasQuote && next === quote) || next === '\\') {
          if (curCell.length < 256) curCell += next;
          i += 2;
        } else if (next === '\r' || next === '\n') {
          const step = (next === '\r' && i + 2 < limit && sample[i + 2] === '\n') ? 3 : 2;
          if (curCell.length < 256) curCell += step === 3 ? '\r\n' : next;
          i += step;
        } else if (isCEscape && (next === 'n' || next === 'r' || next === 't' || next === '0')) {
          if (curCell.length < 256) curCell += unescapeCChar(next);
          i += 2;
        } else {
          if (curCell.length < 256) curCell += ch;
          i++;
        }
      } else if (hasQuote && ch === quote && atFieldStart) {
        inQuotes = true;
        cellQuoted = true;
        atFieldStart = false;
        i++;
      } else if (ch === sep) {
        pushField();
        i++;
      } else if (ch === '\r' || ch === '\n') {
        hasEol = true;
        i += (ch === '\r' && i + 1 < limit && sample[i + 1] === '\n') ? 2 : 1;
        break;
      } else {
        atFieldStart = false;
        if (curCell.length < 256) curCell += ch;
        i++;
      }
    }

    pushField();
    records.push({
      start,
      end: i,
      cells,
      rawCols,
      nonEmpty,
      lastNonEmptyCol,
      firstTrimmed: (cells[0] ?? '').trim(),
      isQuotedCell0,
      hasEol,
    });
  }

  return records;
}

function isMetadataCommentRecord(
  rec: ScannedMetaRecord,
  tableCols: number,
  nextRec: ScannedMetaRecord | undefined,
  activeCommentChar: string
): boolean {
  if (rec.isQuotedCell0 || !rec.firstTrimmed) return false;
  const s = rec.firstTrimmed;
  if (META_EXCEL_ERROR_TOKENS.has(s.toLowerCase())) return false;
  if (activeCommentChar && s.startsWith(activeCommentChar)) return true;

  if (s.startsWith('##')) return true;
  if (s.startsWith('//')) {
    if (tableCols >= 2 && rec.rawCols < tableCols) return true;
    if (s.startsWith('// ') || s.startsWith('//\t')) return true;
    // Protect protocol-relative URLs (e.g. //cdn.example.com/file.js) when full width
    if (!/^\/\/[^\s/]+\.[a-z]{2,}/i.test(s)) return true;
    return false;
  }
  if (s.startsWith('--')) {
    if (tableCols >= 2 && rec.rawCols < tableCols) return true;
    if (s.startsWith('-- ') || s.startsWith('--\t') || /^-{3,}$/.test(s)) return true;
    return false;
  }
  if (s.startsWith('#')) {
    if (tableCols >= 2 && rec.rawCols < tableCols) return true;
    // Protect literal '#' or '#CHROM' / '#id' table headers at full table width
    if (s === '#') return false;
    if (s.startsWith('# ') || s.startsWith('#\t')) {
      return tableCols === 1 ? Boolean(nextRec) : Boolean(nextRec && nextRec.rawCols === tableCols);
    }
    return false;
  }
  return false;
}

interface TableBlockProfile {
  readonly tableCols: number;
  readonly tableNonEmpty: number;
  readonly runStart: number;
  readonly score: number;
  readonly usableLen: number;
}

function findTableBlockProfile(
  records: readonly ScannedMetaRecord[],
  maxPreambleRows: number,
  activeCommentChar: string,
  hitScanLimit: boolean
): TableBlockProfile {
  const usableLen = (hitScanLimit && records.length > 1 && !records[records.length - 1].hasEol)
    ? records.length - 1
    : records.length;

  const candidateWidths = new Set<number>();
  for (let i = 0; i < usableLen; i++) {
    const r = records[i];
    if (r.rawCols >= 2 && r.nonEmpty >= 2) candidateWidths.add(r.rawCols);
  }

  let bestCols = 1;
  let bestNonEmpty = 1;
  let bestRunStart = 0;
  let bestScore = 0;

  for (const w of candidateWidths) {
    // Find earliest runStart <= maxPreambleRows with >= 2 consecutive non-blank records of width w
    let runStart = -1;
    for (let i = 0; i < usableLen && i <= maxPreambleRows; i++) {
      const r = records[i];
      if (r.rawCols !== w || r.nonEmpty < 2) continue;
      if (isMetadataCommentRecord(r, w, records[i + 1], activeCommentChar)) continue;
      // Find next non-blank record
      let nextIdx = i + 1;
      while (nextIdx < usableLen && records[nextIdx].nonEmpty === 0) nextIdx++;
      if (nextIdx < usableLen && records[nextIdx].rawCols === w && nextIdx === i + 1) {
        runStart = i;
        break;
      }
    }
    if (runStart === -1) continue;

    let tailTotal = 0;
    let tailMatches = 0;
    let contigRun = 0;
    let inContig = true;
    const nonEmptyCounts: number[] = [];

    for (let i = runStart; i < usableLen; i++) {
      const r = records[i];
      if (r.nonEmpty === 0) {
        inContig = false;
        continue;
      }
      tailTotal++;
      if (r.rawCols === w) {
        tailMatches++;
        nonEmptyCounts.push(r.nonEmpty);
        if (inContig) contigRun++;
      } else {
        inContig = false;
      }
    }
    if (tailTotal < 2 || tailMatches < 2) continue;
    const consistency = tailMatches / tailTotal;
    if (consistency < 0.7) continue;

    nonEmptyCounts.sort((a, b) => a - b);
    const medianNonEmpty = nonEmptyCounts[Math.floor(nonEmptyCounts.length / 2)] || 2;
    const score = consistency * consistency * (tailMatches + contigRun * 0.25) * Math.min(w, 20);

    if (
      score > bestScore ||
      (score === bestScore && (w > bestCols || (w === bestCols && runStart < bestRunStart)))
    ) {
      bestScore = score;
      bestCols = w;
      bestNonEmpty = medianNonEmpty;
      bestRunStart = runStart;
    }
  }

  return { tableCols: bestCols, tableNonEmpty: bestNonEmpty, runStart: bestRunStart, score: bestScore, usableLen };
}

function hasVerifiedHeaderTypeContrast(records: readonly ScannedMetaRecord[], headerIdx: number, usableLen: number): boolean {
  const sampleRows: string[][] = [];
  for (let r = headerIdx; r < usableLen && sampleRows.length < 21; r++) {
    if (r > headerIdx && records[r].nonEmpty === 0) continue;
    sampleRows.push(records[r].cells);
  }
  if (sampleRows.length < 2) return false;
  if (!detectHasHeader(sampleRows)) return false;

  const row0 = sampleRows[0];
  const colCount = row0.length;
  for (let c = 0; c < colCount; c++) {
    if (classifyMetaCell(row0[c]) !== 'text') continue;
    let nonEmpty = 0;
    let typed = 0;
    for (let r = 1; r < sampleRows.length; r++) {
      const k = classifyMetaCell(sampleRows[r][c]);
      if (k === 'empty') continue;
      nonEmpty++;
      if (k !== 'text') typed++;
    }
    if (nonEmpty > 0 && typed * 2 >= nonEmpty) return true;
  }
  return false;
}

function evaluatePreambleForDelimiter(
  records: readonly ScannedMetaRecord[],
  profile: TableBlockProfile,
  maxPreambleRows: number,
  activeCommentChar: string
): number {
  const { tableCols, tableNonEmpty, usableLen } = profile;
  if (usableLen <= 1) return 0;

  const denseThreshold = tableCols >= 2 ? Math.max(2, Math.ceil(tableNonEmpty * 0.7)) : 1;
  const maxCheck = Math.min(maxPreambleRows, usableLen - 1);

  // Locate first dense table row index k (for padded-sparse Rule D checks)
  let firstDenseIdx = -1;
  if (tableCols >= 2) {
    for (let j = 0; j < usableLen; j++) {
      const r = records[j];
      if (r.rawCols === tableCols && r.nonEmpty >= denseThreshold && !isMetadataCommentRecord(r, tableCols, records[j + 1], activeCommentChar)) {
        // Verify at least one more matching row follows
        let nextNonBlank = j + 1;
        while (nextNonBlank < usableLen && records[nextNonBlank].nonEmpty === 0) nextNonBlank++;
        if (nextNonBlank < usableLen && records[nextNonBlank].rawCols === tableCols) {
          firstDenseIdx = j;
          break;
        }
      }
    }
  }

  let headerTypeContrastCached: boolean | null = null;
  const checkHeaderContrast = () => {
    if (headerTypeContrastCached === null) {
      headerTypeContrastCached = firstDenseIdx > 0
        ? hasVerifiedHeaderTypeContrast(records, firstDenseIdx, usableLen)
        : false;
    }
    return headerTypeContrastCached;
  };

  let skipCount = 0;
  for (let i = 0; i < maxCheck; i++) {
    const rec = records[i];
    if (!rec.hasEol) break;

    // Rule A: Blank or delimiter-only row (e.g. empty line or ",,,")
    if (rec.nonEmpty === 0) {
      skipCount = i + 1;
      continue;
    }

    // Rule B: Comment preamble line (#, ##, //, --)
    if (isMetadataCommentRecord(rec, tableCols, records[i + 1], activeCommentChar)) {
      skipCount = i + 1;
      continue;
    }

    // Rule C: Unpadded narrow banner / title / key-value row above a wider consistent table
    if (tableCols >= 2 && firstDenseIdx > i && rec.rawCols < tableCols) {
      skipCount = i + 1;
      continue;
    }

    // Rule D: Excel-padded sparse banner / key-value row (same rawCols due to trailing commas)
    if (
      tableCols >= 2 &&
      firstDenseIdx > i &&
      rec.rawCols === tableCols &&
      rec.nonEmpty >= 1 &&
      rec.nonEmpty <= 2 &&
      rec.nonEmpty < tableNonEmpty &&
      rec.lastNonEmptyCol < rec.nonEmpty &&
      (rec.nonEmpty * 2 <= tableNonEmpty || (rec.nonEmpty === 2 && rec.firstTrimmed.endsWith(':'))) &&
      classifyMetaCell(rec.firstTrimmed) === 'text'
    ) {
      let hasSeparatorBetween = false;
      for (let m = i + 1; m < firstDenseIdx; m++) {
        const mid = records[m];
        if (
          mid.nonEmpty === 0 ||
          mid.rawCols < tableCols ||
          isMetadataCommentRecord(mid, tableCols, records[m + 1], activeCommentChar)
        ) {
          hasSeparatorBetween = true;
          break;
        }
      }
      const hasExplicitLabel = rec.firstTrimmed.includes(':') || /^[-=]{3,}$/.test(rec.firstTrimmed) || /^sep=.?$/i.test(rec.firstTrimmed);
      if (hasSeparatorBetween || checkHeaderContrast() || hasExplicitLabel) {
        skipCount = i + 1;
        continue;
      }
    }

    break;
  }

  // Never strip if no non-blank, non-comment data/header row remains
  if (skipCount > 0) {
    let hasRemainingContent = false;
    for (let j = skipCount; j < usableLen; j++) {
      const r = records[j];
      if (r.nonEmpty === 0) continue;
      if (isMetadataCommentRecord(r, tableCols, records[j + 1], activeCommentChar)) continue;
      const t = r.firstTrimmed;
      const isTrailingComment = !r.isQuotedCell0 && !META_EXCEL_ERROR_TOKENS.has(t.toLowerCase()) && (
        t.startsWith('##') || t.startsWith('# ') || t.startsWith('#\t') ||
        t.startsWith('//') || t.startsWith('-- ') || t.startsWith('--\t')
      );
      if (!isTrailingComment) {
        hasRemainingContent = true;
        break;
      }
    }
    if (!hasRemainingContent) return 0;
  }

  return skipCount;
}

export function detectMetadataHeaderPrefix(
  sample: string,
  options?: MetadataHeaderOptions
): MetadataHeaderResult {
  if (!sample || typeof sample !== 'string') return { bodyStart: 0, skippedRows: 0 };
  const baseOffset = sample.charCodeAt(0) === 0xFEFF ? 1 : 0;
  if (baseOffset >= sample.length) return { bodyStart: 0, skippedRows: 0 };

  const quoteChar = options?.quoteChar !== undefined ? normalizeQuoteChar(options.quoteChar) : '"';
  const escapeMode = normalizeEscapeMode(options?.escapeMode);
  const activeCommentChar = normalizeCommentChar(options?.commentChar);
  const maxPreambleRows = Math.max(1, Math.min(100, options?.maxPreambleRows ?? 50));
  const maxRecords = Math.max(maxPreambleRows + 16, 64);
  const hitScanLimit = sample.length > baseOffset + META_MAX_SCAN_CHARS;

  let chosenSep: string;
  let chosenRecords: ScannedMetaRecord[];
  let chosenProfile: TableBlockProfile;
  let detectedDelimiter: string | undefined;

  if (options?.delimiter) {
    chosenSep = normalizeDelimiter(options.delimiter);
    chosenRecords = scanLeadingRecords(sample, baseOffset, chosenSep, quoteChar, escapeMode, maxRecords);
    chosenProfile = findTableBlockProfile(chosenRecords, maxPreambleRows, activeCommentChar, hitScanLimit);
  } else {
    let bestSep = '';
    let bestRecords: ScannedMetaRecord[] | null = null;
    let bestProfile: TableBlockProfile | null = null;

    for (const cand of DEFAULT_DELIMITERS) {
      if (sample.indexOf(cand, baseOffset) === -1) continue;
      const recs = scanLeadingRecords(sample, baseOffset, cand, quoteChar, escapeMode, maxRecords);
      const prof = findTableBlockProfile(recs, maxPreambleRows, activeCommentChar, hitScanLimit);
      if (prof.score > 0 && (!bestProfile || prof.score > bestProfile.score)) {
        bestSep = cand;
        bestRecords = recs;
        bestProfile = prof;
      }
    }

    if (bestProfile && bestRecords) {
      chosenSep = bestSep;
      chosenRecords = bestRecords;
      chosenProfile = bestProfile;
      detectedDelimiter = bestSep;
    } else {
      chosenSep = SeparatorDetector.detect(sample, undefined, quoteChar, activeCommentChar);
      chosenRecords = scanLeadingRecords(sample, baseOffset, chosenSep, quoteChar, escapeMode, maxRecords);
      chosenProfile = findTableBlockProfile(chosenRecords, maxPreambleRows, activeCommentChar, hitScanLimit);
    }
  }

  const skippedRows = evaluatePreambleForDelimiter(chosenRecords, chosenProfile, maxPreambleRows, activeCommentChar);
  if (skippedRows <= 0 || skippedRows >= chosenRecords.length) {
    return { bodyStart: 0, skippedRows: 0, ...(detectedDelimiter ? { detectedDelimiter } : {}) };
  }

  return {
    bodyStart: chosenRecords[skippedRows].start,
    skippedRows,
    ...(detectedDelimiter ? { detectedDelimiter } : {}),
  };
}

export function detectQuotedEmptyStrings(sample: string, sep = ',', quoteChar = '"'): boolean {
  if (!sample || !quoteChar) return false;
  const len = Math.min(sample.length, 8192);
  let hasQuotedEmpty = false;
  let hasUnquotedField = false;
  let inQuotes = false;
  let atFieldStart = true;
  let fieldWasQuoted = false;
  let fieldLen = 0;

  const finishField = () => {
    if (fieldWasQuoted) {
      if (fieldLen === 0) hasQuotedEmpty = true;
    } else {
      hasUnquotedField = true;
    }
    atFieldStart = true;
    fieldWasQuoted = false;
    fieldLen = 0;
  };

  for (let i = 0; i < len; i++) {
    const ch = sample[i];
    if (inQuotes) {
      if (ch === quoteChar) {
        if (i + 1 < len && sample[i + 1] === quoteChar) {
          fieldLen++;
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        fieldLen++;
      }
    } else if (ch === quoteChar && atFieldStart) {
      inQuotes = true;
      fieldWasQuoted = true;
      atFieldStart = false;
    } else if (ch === sep) {
      finishField();
      if (hasQuotedEmpty && hasUnquotedField) return true;
    } else if (ch === '\r' || ch === '\n') {
      finishField();
      if (hasQuotedEmpty && hasUnquotedField) return true;
      if (ch === '\r' && i + 1 < len && sample[i + 1] === '\n') i++;
    } else {
      fieldLen++;
      if (atFieldStart && !(i === 0 && ch === '\uFEFF')) atFieldStart = false;
    }
  }
  if (!inQuotes && (fieldWasQuoted || fieldLen > 0)) finishField();
  return hasQuotedEmpty && hasUnquotedField;
}

export function normalizeLineTerminator(eol?: string | null): '\r\n' | '\n' | '\r' {
  if (eol === 'LF' || eol === '\n') return '\n';
  if (eol === 'CR' || eol === '\r') return '\r';
  return '\r\n';
}

export function formatLineTerminatorOption(eol?: string | null): 'CRLF' | 'LF' | 'CR' {
  if (eol === '\n' || eol === 'LF') return 'LF';
  if (eol === '\r' || eol === 'CR') return 'CR';
  return 'CRLF';
}

export function supportsBom(encoding?: string | null): boolean {
  const enc = String(encoding || 'utf-8').toLowerCase();
  return enc === 'utf-8' || enc === 'utf-16le' || enc === 'utf-16be';
}

export function formatEncodingLabel(encoding?: string | null): string {
  const enc = String(encoding || 'utf-8').toLowerCase();
  return ENCODING_OPTIONS.find(o => o.value === enc)?.label || enc.toUpperCase();
}

function resolveDialect(base: CsvDialect, override?: Partial<CsvDialect>): CsvDialect {
  if (!override) return base;
  const merged = { ...base, ...override };
  return {
    ...merged,
    delimiter: normalizeDelimiter(merged.delimiter),
    quoteChar: merged.quoteChar !== undefined ? normalizeQuoteChar(merged.quoteChar) : base.quoteChar,
    escapeMode: normalizeEscapeMode(merged.escapeMode),
    nullToken: merged.nullToken !== undefined ? normalizeNullToken(merged.nullToken) : (base.nullToken ?? ''),
    commentChar: merged.commentChar !== undefined ? normalizeCommentChar(merged.commentChar) : (base.commentChar ?? ''),
    lineTerminator: normalizeLineTerminator(merged.lineTerminator),
  };
}

const unescapeCChar = (ch: string) =>
  ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch === '0' ? '\0' : ch;

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  bull: '\u2022',
  hellip: '\u2026',
  euro: '\u20AC',
  pound: '\u00A3',
  yen: '\u00A5',
  cent: '\u00A2',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
  times: '\u00D7',
  divide: '\u00F7',
  plusmn: '\u00B1',
};

function decodeHtmlEntities(str: string): string {
  if (!str || !str.includes('&')) return str;
  return str.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z0-9]+));/g, (match, dec, hex, named) => {
    if (dec !== undefined) {
      const code = parseInt(dec, 10);
      return code === 160 ? ' ' : (code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match);
    }
    if (hex !== undefined) {
      const code = parseInt(hex, 16);
      return code === 0xA0 ? ' ' : (code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match);
    }
    if (named !== undefined) {
      const lower = named.toLowerCase();
      if (lower in NAMED_HTML_ENTITIES) return NAMED_HTML_ENTITIES[lower];
    }
    return match;
  });
}

const GB18030_MAX_BMP_PTR = 39419;            // 0x84 0x31 0xA4 0x39 -> U+FFFF
const GB18030_SUPP_BASE_PTR = 189000;         // 0x90 0x30 0x81 0x30 -> U+10000
const GB18030_MIN_EVIDENCE_SUPP_PTR = 250440; // U+1F000 (Emoji/Symbols + CJK Ext B-I)
const GB18030_MAX_EVIDENCE_SUPP_PTR = 385607; // U+3FFFF
const GB18030_MAX_SUPP_PTR = 1237575;         // 0xE3 0x32 0x9A 0x35 -> U+10FFFF
const GB18030_FFFD_PTR = 39417;               // 0x84 0x31 0xA4 0x37 -> U+FFFD

function writeGb18030Pointer(out: Uint8Array, pos: number, ptr: number): number {
  let n = ptr;
  const b3 = (n % 10) + 0x30; n = (n / 10) | 0;
  const b2 = (n % 126) + 0x81; n = (n / 126) | 0;
  const b1 = (n % 10) + 0x30; n = (n / 10) | 0;
  out[pos] = n + 0x81;
  out[pos + 1] = b1;
  out[pos + 2] = b2;
  out[pos + 3] = b3;
  return pos + 4;
}

function packGb18030Pointer(ptr: number): number {
  let n = ptr;
  const b3 = (n % 10) + 0x30; n = (n / 10) | 0;
  const b2 = (n % 126) + 0x81; n = (n / 126) | 0;
  const b1 = (n % 10) + 0x30; n = (n / 10) | 0;
  const b0 = n + 0x81;
  return (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0);
}

export class EncodingDetector {
  private static readonly SAMPLE_BYTE_LIMIT = 8192;

  static detectBOM(bytes: Uint8Array): string | null {
    if (!bytes || bytes.length < 2) return null;
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return 'utf-8';
    }
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) {
      return 'utf-16le';
    }
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) {
      return 'utf-16be';
    }
    return null;
  }

  static detect(input: Uint8Array | ArrayBufferLike | ArrayBufferView | null | undefined): string {
    if (!input) return 'utf-8';
    const bytes = input instanceof Uint8Array
      ? input
      : (ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : (input instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && input instanceof SharedArrayBuffer)
          ? new Uint8Array(input)
          : null));
    if (!bytes || bytes.length === 0) return 'utf-8';

    const bom = EncodingDetector.detectBOM(bytes);
    if (bom) return bom;

    const len = Math.min(bytes.length, EncodingDetector.SAMPLE_BYTE_LIMIT);
    const isTruncatedSample = bytes.length > len;

    // 1. BOM-less UTF-16LE / UTF-16BE detection via null-byte stride on 16-bit pairs
    const pairs = len >> 1;
    if (pairs >= 2) {
      let evenNulls = 0;
      let oddNulls = 0;
      for (let i = 0, limit = pairs << 1; i < limit; i += 2) {
        if (bytes[i] === 0x00) evenNulls++;
        if (bytes[i + 1] === 0x00) oddNulls++;
      }
      if (oddNulls > pairs * 0.3 && evenNulls <= pairs * 0.05) return 'utf-16le';
      if (evenNulls > pairs * 0.3 && oddNulls <= pairs * 0.05) return 'utf-16be';
    }

    // 2. Single-pass UTF-8 sequence validation
    let highBytes = 0;
    let utf8Invalid = 0;
    for (let i = 0; i < len;) {
      const b0 = bytes[i];
      if (b0 < 0x80) { i++; continue; }
      highBytes++;
      if (b0 < 0xC2 || b0 > 0xF4) { utf8Invalid++; i++; continue; }

      const seqLen = b0 <= 0xDF ? 2 : b0 <= 0xEF ? 3 : 4;
      const avail = Math.min(len, i + seqLen) - i;
      let valid = true;
      if (avail > 1) {
        const b1 = bytes[i + 1];
        if (
          (b1 & 0xC0) !== 0x80 ||
          (b0 === 0xE0 && b1 < 0xA0) ||
          (b0 === 0xED && b1 > 0x9F) ||
          (b0 === 0xF0 && b1 < 0x90) ||
          (b0 === 0xF4 && b1 > 0x8F)
        ) {
          valid = false;
        }
        for (let k = 2; valid && k < avail; k++) {
          if ((bytes[i + k] & 0xC0) !== 0x80) valid = false;
        }
      }
      if (avail < seqLen) {
        if (!isTruncatedSample || !valid) utf8Invalid++;
        break;
      }
      if (valid) {
        highBytes += seqLen - 1;
        i += seqLen;
      } else {
        utf8Invalid++;
        i++;
      }
    }

    if (highBytes === 0 || utf8Invalid === 0) return 'utf-8';

    // 3. Non-UTF-8 Heuristic Classification (Shift-JIS, GB18030/GBK, Windows-1251, Windows-1252)
    let sjisPairs = 0;
    let sjisInvalid = 0;
    let sjisLowLeadPairs = 0;
    let sjisHighTrailPairs = 0;
    let win1252SmartPunctPairs = 0;
    for (let i = 0; i < len;) {
      const b0 = bytes[i];
      if (b0 < 0x80 || (b0 >= 0xA1 && b0 <= 0xDF)) {
        i++;
      } else if ((b0 >= 0x81 && b0 <= 0x9F) || (b0 >= 0xE0 && b0 <= 0xEF)) {
        if (i + 1 >= len) {
          if (!isTruncatedSample) sjisInvalid++;
          break;
        }
        const b1 = bytes[i + 1];
        if ((b1 >= 0x40 && b1 <= 0x7E) || (b1 >= 0x80 && b1 <= 0xFC)) {
          sjisPairs++;
          if (b0 <= 0x9F) sjisLowLeadPairs++;
          if (b1 >= 0x80) sjisHighTrailPairs++;
          else if (b0 >= 0x91 && b0 <= 0x97) win1252SmartPunctPairs++;
          i += 2;
        } else {
          sjisInvalid++;
          i++;
        }
      } else {
        sjisInvalid++;
        i++;
      }
    }

    let gbPairs = 0;
    let gb2312CorePairs = 0;
    let gb4ByteCount = 0;
    let gb4ByteEvidence = 0;
    let gbInvalid = 0;
    for (let i = 0; i < len;) {
      const b0 = bytes[i];
      if (b0 <= 0x80) {
        // ASCII 0x00..0x7F plus GBK/GB18030 single-byte Euro alias 0x80
        i++;
      } else if (b0 <= 0xFE) {
        if (i + 1 >= len) {
          if (!isTruncatedSample) gbInvalid++;
          break;
        }
        const b1 = bytes[i + 1];
        if ((b1 >= 0x40 && b1 <= 0x7E) || (b1 >= 0x80 && b1 <= 0xFE)) {
          gbPairs++;
          if (b0 >= 0xA1 && b0 <= 0xD7 && b1 >= 0xA1) gb2312CorePairs++;
          i += 2;
        } else if (b1 >= 0x30 && b1 <= 0x39) {
          if (i + 3 >= len) {
            if (
              !isTruncatedSample ||
              b0 > 0xE3 || (b0 > 0x84 && b0 < 0x90) ||
              (i + 2 < len && (bytes[i + 2] < 0x81 || bytes[i + 2] > 0xFE))
            ) {
              gbInvalid++;
            }
            break;
          }
          const b2 = bytes[i + 2];
          const b3 = bytes[i + 3];
          if (b2 >= 0x81 && b2 <= 0xFE && b3 >= 0x30 && b3 <= 0x39) {
            const ptr = (((b0 - 0x81) * 10 + (b1 - 0x30)) * 126 + (b2 - 0x81)) * 10 + (b3 - 0x30);
            if (ptr <= GB18030_MAX_BMP_PTR || (ptr >= GB18030_SUPP_BASE_PTR && ptr <= GB18030_MAX_SUPP_PTR)) {
              gb4ByteCount++;
              if (ptr <= GB18030_MAX_BMP_PTR || (ptr >= GB18030_MIN_EVIDENCE_SUPP_PTR && ptr <= GB18030_MAX_EVIDENCE_SUPP_PTR)) {
                gb4ByteEvidence++;
              }
              i += 4;
              continue;
            }
          }
          gbInvalid++;
          i++;
        } else {
          gbInvalid++;
          i++;
        }
      } else {
        gbInvalid++;
        i++;
      }
    }

    const isCyrillicUpper = (b: number) => (b >= 0xC0 && b <= 0xDF) || b === 0xA8;
    const isCyrillicLower = (b: number) => (b >= 0xE0 && b <= 0xFF) || b === 0xB8;
    const isCyrillicLetter = (b: number) => isCyrillicUpper(b) || isCyrillicLower(b);

    let cyrillicBytes = 0;
    let cyrillicLowerBytes = 0;
    let cyrillicWordRuns = 0;
    for (let i = 0; i < len;) {
      if (!isCyrillicLetter(bytes[i])) { i++; continue; }
      let runEnd = i;
      let allLowerAfterFirst = true;
      let allUpper = isCyrillicUpper(bytes[i]);
      while (runEnd < len && isCyrillicLetter(bytes[runEnd])) {
        const b = bytes[runEnd];
        cyrillicBytes++;
        if (isCyrillicLower(b)) cyrillicLowerBytes++;
        else if (runEnd > i) allLowerAfterFirst = false;
        if (!isCyrillicUpper(b)) allUpper = false;
        runEnd++;
      }
      if (runEnd - i >= 3 && (allLowerAfterFirst || allUpper)) cyrillicWordRuns++;
      i = runEnd;
    }

    if (
      sjisInvalid === 0 &&
      sjisLowLeadPairs > 0 &&
      (sjisHighTrailPairs > 0 || (sjisPairs >= 2 && win1252SmartPunctPairs === 0)) &&
      sjisPairs * 2 >= highBytes * 0.5
    ) {
      return 'shift_jis';
    }
    if (
      cyrillicWordRuns > 0 &&
      cyrillicBytes >= highBytes * 0.75 &&
      (gbInvalid > 0 || (gb2312CorePairs === 0 && gb4ByteCount === 0) || (gb4ByteCount === 0 && cyrillicLowerBytes >= cyrillicBytes * 0.5))
    ) {
      return 'windows-1251';
    }
    if (gbInvalid === 0 && ((gb2312CorePairs > 0 && gbPairs > 0) || gb4ByteEvidence > 0)) {
      return 'gb18030';
    }

    return 'windows-1252';
  }

  static detectFallback(bytes: Uint8Array): string {
    let pos = 0;
    const len = bytes.length;
    while (pos < len) {
      while (pos < len && bytes[pos] < 0x80) pos++;
      if (pos >= len) break;
      const detected = EncodingDetector.detect(bytes.subarray(pos));
      if (detected !== 'utf-8') return detected;
      pos += EncodingDetector.SAMPLE_BYTE_LIMIT;
    }
    return 'windows-1252';
  }

  static getIncompleteUtf8Tail(bytes: Uint8Array): Uint8Array | null {
    const len = bytes.length;
    if (len === 0 || bytes[len - 1] < 0x80) return null;
    let i = len - 1;
    while (i >= 0 && len - i <= 3 && (bytes[i] & 0xC0) === 0x80) i--;
    if (i < 0) return null;
    const lead = bytes[i];
    const expectedLen = lead < 0xE0 ? 2 : lead < 0xF0 ? 3 : 4;
    return (len - i) < expectedLen ? bytes.slice(i) : null;
  }
}

const DEFAULT_DELIMITERS: readonly string[] = [',', '\t', ';', '|', '\x01'];

function scanUnquotedSample(
  sample: string,
  limit: number,
  quoteChar: string,
  delimiters: readonly string[],
  onDelimiter?: (idx: number) => void,
  onEol?: (eol: '\r\n' | '\n' | '\r') => void,
  commentChar = ''
): void {
  const len = Math.min(sample.length, limit);
  const hasQuote = quoteChar.length > 0;
  const singleDelim = delimiters.length === 1 ? delimiters[0] : '';
  const tabIsDelimiter = singleDelim ? singleDelim === '\t' : delimiters.includes('\t');
  let inQuotes = false;
  let atFieldStart = true;
  let atLineStart = true;

  for (let i = 0; i < len; i++) {
    if (commentChar && !inQuotes && atLineStart) {
      let checkIdx = i;
      if (checkIdx === 0 && sample.charCodeAt(0) === 0xFEFF) checkIdx++;
      while (checkIdx < len && (sample[checkIdx] === ' ' || (sample[checkIdx] === '\t' && !tabIsDelimiter))) checkIdx++;
      if (checkIdx < len && sample.startsWith(commentChar, checkIdx)) {
        i = checkIdx + commentChar.length;
        while (i < len && sample[i] !== '\n' && sample[i] !== '\r') i++;
        if (i < len && sample[i] === '\r' && i + 1 < len && sample[i + 1] === '\n') i++;
        atFieldStart = true;
        atLineStart = true;
        continue;
      }
    }

    const ch = sample[i];
    if (inQuotes) {
      if (ch === quoteChar) {
        if (i + 1 < len && sample[i + 1] === quoteChar) i++;
        else inQuotes = false;
      }
    } else if (hasQuote && ch === quoteChar && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      atLineStart = false;
    } else if (ch === '\r') {
      if (i + 1 < len && sample[i + 1] === '\n') {
        onEol?.('\r\n');
        i++;
      } else if (i + 1 < sample.length && sample[i + 1] === '\n') {
        onEol?.('\r\n');
        break;
      } else {
        onEol?.('\r');
      }
      atFieldStart = true;
      atLineStart = true;
    } else if (ch === '\n') {
      onEol?.('\n');
      atFieldStart = true;
      atLineStart = true;
    } else {
      atLineStart = false;
      const idx = singleDelim ? (ch === singleDelim ? 0 : -1) : delimiters.indexOf(ch);
      if (idx !== -1) {
        onDelimiter?.(idx);
        atFieldStart = true;
      } else if (atFieldStart && ch !== ' ' && !(ch === '\t' && !tabIsDelimiter) && !(i === 0 && ch === '\uFEFF')) {
        atFieldStart = false;
      }
    }
  }
}

export class SeparatorDetector {
  private static readonly CANDIDATES = DEFAULT_DELIMITERS;
  private static readonly SAMPLE_LIMIT = 2000;

  static detect(
    sample: string,
    candidates: readonly string[] = SeparatorDetector.CANDIDATES,
    quoteChar = '"',
    commentChar = ''
  ): string {
    if (!sample || typeof sample !== 'string') return ',';
    const counts = new Array<number>(candidates.length).fill(0);
    scanUnquotedSample(sample, SeparatorDetector.SAMPLE_LIMIT, quoteChar, candidates, (idx) => { counts[idx]++; }, undefined, commentChar);

    let maxCount = 0, dominantIndex = 0;
    for (let j = 0; j < counts.length; j++) {
      if (counts[j] > maxCount) {
        maxCount = counts[j];
        dominantIndex = j;
      }
    }
    return maxCount > 0 ? candidates[dominantIndex] : ',';
  }
}

export class LineTerminatorDetector {
  private static readonly SAMPLE_LIMIT = 8192;

  static detect(sample: string, quoteChar = '"', delimiter?: string, commentChar = ''): '\r\n' | '\n' | '\r' | null {
    if (!sample || typeof sample !== 'string') return null;
    let crlf = 0, lf = 0, cr = 0;
    const delimiters = delimiter ? [delimiter] : DEFAULT_DELIMITERS;
    scanUnquotedSample(sample, LineTerminatorDetector.SAMPLE_LIMIT, quoteChar, delimiters, undefined, (eol) => {
      if (eol === '\r\n') crlf++;
      else if (eol === '\n') lf++;
      else cr++;
    }, commentChar);

    if (crlf === 0 && lf === 0 && cr === 0) return null;
    if (crlf >= lf && crlf >= cr) return '\r\n';
    if (lf >= cr) return '\n';
    return '\r';
  }
}

export interface EncodeResult {
  readonly bytes: Uint8Array;
  readonly textPayload: string | null;
  readonly encoding: string;
  readonly hasBom: boolean;
  readonly fallbackUsed: boolean;
  readonly unrepresentableSample?: string;
}

export interface StreamingTextDecoder {
  readonly encoding: string;
  readonly hasBom: boolean;
  readonly isConfirmed: boolean;
  decode(bytes: Uint8Array, isFinal: boolean): string;
  decodeSlice(bytes: Uint8Array, isFinal?: boolean): string;
}

function growByteBuffer(out: Uint8Array, pos: number, needed: number): Uint8Array<ArrayBuffer> {
  let nextLen = Math.max(16, out.length * 2);
  while (nextLen < pos + needed) nextLen *= 2;
  const grown = new Uint8Array(nextLen);
  grown.set(out.subarray(0, pos));
  return grown;
}

function makeUtf8EncodeResult(
  fullText: string,
  hasBom: boolean,
  fallbackUsed: boolean,
  unrepresentableSample?: string
): EncodeResult {
  let cachedBytes: Uint8Array | null = null;
  return {
    get bytes(): Uint8Array {
      return (cachedBytes ??= new TextEncoder().encode(fullText));
    },
    textPayload: fullText,
    encoding: 'utf-8',
    hasBom,
    fallbackUsed,
    ...(unrepresentableSample !== undefined ? { unrepresentableSample } : {}),
  };
}

export class TextCodec {
  private static readonly encoderCache = new Map<string, Map<number, number>>();

  private static getLegacyMap(encoding: string): Map<number, number> {
    const cached = TextCodec.encoderCache.get(encoding);
    if (cached) return cached;

    const map = new Map<number, number>();
    for (let b = 0; b < 0x80; b++) map.set(b, b);

    if (encoding === 'shift_jis' || encoding === 'gb18030') {
      const dec = new TextDecoder(encoding, { fatal: false });
      if (encoding === 'shift_jis') {
        const singleBuf = new Uint8Array((0xDF - 0xA1 + 1) * 2);
        let sp = 0;
        for (let b = 0xA1; b <= 0xDF; b++) {
          singleBuf[sp++] = b;
          singleBuf[sp++] = 0x0A;
        }
        const singleLines = dec.decode(singleBuf).split('\n');
        for (let i = 0; i <= 0xDF - 0xA1; i++) {
          const s = singleLines[i];
          if (s && s !== '\uFFFD' && s.length === 1) {
            const cp = s.charCodeAt(0);
            if (!map.has(cp)) map.set(cp, 0xA1 + i);
          }
        }
      }

      const leadRanges = encoding === 'shift_jis' ? [[0x81, 0x9F], [0xE0, 0xFC]] : [[0x81, 0xFE]];
      const trailMax = encoding === 'shift_jis' ? 0xFC : 0xFE;
      const pairs: number[] = [];
      const buf = new Uint8Array(25000 * 3);
      let p = 0;

      for (const [l0, l1] of leadRanges) {
        for (let l = l0; l <= l1; l++) {
          for (let t = 0x40; t <= trailMax; t++) {
            if (t === 0x7F) continue;
            buf[p++] = l;
            buf[p++] = t;
            buf[p++] = 0x0A;
            pairs.push((l << 8) | t);
          }
        }
      }

      const lines = dec.decode(buf.subarray(0, p)).split('\n');
      for (let i = 0; i < pairs.length; i++) {
        const s = lines[i];
        if (!s || s === '\uFFFD') continue;
        const cp = s.codePointAt(0)!;
        if (s.length === (cp > 0xFFFF ? 2 : 1) && !map.has(cp)) {
          map.set(cp, pairs[i]);
        }
      }

      if (encoding === 'gb18030') {
        const count = GB18030_MAX_BMP_PTR + 1;
        const buf4 = new Uint8Array(count * 5);
        let p4 = 0;
        for (let ptr = 0; ptr < count; ptr++) {
          p4 = writeGb18030Pointer(buf4, p4, ptr);
          buf4[p4++] = 0x0A;
        }
        let lines4: string[];
        try {
          lines4 = new TextDecoder('gb18030', { fatal: true }).decode(buf4).split('\n');
        } catch {
          lines4 = dec.decode(buf4).split('\n');
        }
        for (let ptr = 0; ptr < count; ptr++) {
          const s = lines4[ptr];
          if (!s || (s === '\uFFFD' && ptr !== GB18030_FFFD_PTR)) continue;
          const cp = s.codePointAt(0)!;
          if (s.length === (cp > 0xFFFF ? 2 : 1) && !map.has(cp)) {
            map.set(cp, packGb18030Pointer(ptr));
          }
        }
      }
    } else {
      const upperBytes = new Uint8Array(128);
      for (let i = 0; i < 128; i++) upperBytes[i] = i + 128;
      const upperDecoded = new TextDecoder(encoding, { fatal: false }).decode(upperBytes);
      for (let i = 0; i < 128; i++) {
        const cp = upperDecoded.charCodeAt(i);
        if (cp !== 0xFFFD && !map.has(cp)) map.set(cp, i + 128);
      }
    }

    TextCodec.encoderCache.set(encoding, map);
    return map;
  }

  static encode(text: string, rawEncoding = 'utf-8', rawHasBom = false): EncodeResult {
    const encoding = String(rawEncoding || 'utf-8').toLowerCase();
    const hasBom = Boolean(rawHasBom) && supportsBom(encoding);

    if (encoding === 'utf-8') {
      const fullText = hasBom ? `\uFEFF${text}` : text;
      return makeUtf8EncodeResult(fullText, hasBom, false);
    }

    if (encoding === 'utf-16le' || encoding === 'utf-16be') {
      const isLE = encoding === 'utf-16le';
      const offset = hasBom ? 2 : 0;
      const out = new Uint8Array(offset + text.length * 2);
      if (hasBom) {
        out[0] = isLE ? 0xFF : 0xFE;
        out[1] = isLE ? 0xFE : 0xFF;
      }
      for (let i = 0, len = text.length; i < len; i++) {
        const code = text.charCodeAt(i);
        if (isLE) {
          out[offset + i * 2] = code & 0xFF;
          out[offset + i * 2 + 1] = (code >> 8) & 0xFF;
        } else {
          out[offset + i * 2] = (code >> 8) & 0xFF;
          out[offset + i * 2 + 1] = code & 0xFF;
        }
      }
      return {
        bytes: out,
        textPayload: null,
        encoding,
        hasBom,
        fallbackUsed: false,
      };
    }

    let map: Map<number, number>;
    try {
      map = TextCodec.getLegacyMap(encoding);
    } catch {
      return makeUtf8EncodeResult(text, false, true);
    }

    const isGb18030 = encoding === 'gb18030';
    let out = new Uint8Array((encoding === 'shift_jis' || isGb18030) ? text.length * 2 : text.length);
    let pos = 0;

    if (isGb18030) {
      for (let i = 0, len = text.length; i < len; i++) {
        const c0 = text.charCodeAt(i);
        if (c0 < 0x80) {
          if (pos >= out.length) out = growByteBuffer(out, pos, 1);
          out[pos++] = c0;
          continue;
        }
        const cp = text.codePointAt(i)!;
        if (cp > 0xFFFF) {
          i++;
          if (pos + 4 > out.length) out = growByteBuffer(out, pos, 4);
          pos = writeGb18030Pointer(out, pos, cp - 0x10000 + GB18030_SUPP_BASE_PTR);
          continue;
        }
        const encoded = map.get(cp);
        if (encoded === undefined) {
          return makeUtf8EncodeResult(text, false, true, String.fromCodePoint(cp));
        }
        if (encoded > 0xFFFF) {
          if (pos + 4 > out.length) out = growByteBuffer(out, pos, 4);
          out[pos++] = (encoded >>> 24) & 0xFF;
          out[pos++] = (encoded >>> 16) & 0xFF;
          out[pos++] = (encoded >>> 8) & 0xFF;
          out[pos++] = encoded & 0xFF;
        } else {
          if (pos + 2 > out.length) out = growByteBuffer(out, pos, 2);
          out[pos++] = (encoded >>> 8) & 0xFF;
          out[pos++] = encoded & 0xFF;
        }
      }
    } else {
      for (let i = 0, len = text.length; i < len; i++) {
        const c0 = text.charCodeAt(i);
        if (c0 < 0x80) {
          out[pos++] = c0;
          continue;
        }
        const cp = text.codePointAt(i)!;
        if (cp > 0xFFFF) i++;
        const encoded = map.get(cp);
        if (encoded === undefined) {
          return makeUtf8EncodeResult(text, false, true, String.fromCodePoint(cp));
        }
        if (encoded > 0xFF) {
          out[pos++] = (encoded >> 8) & 0xFF;
          out[pos++] = encoded & 0xFF;
        } else {
          out[pos++] = encoded;
        }
      }
    }

    return {
      bytes: pos === out.length ? out : out.subarray(0, pos),
      textPayload: null,
      encoding,
      hasBom: false,
      fallbackUsed: false,
    };
  }

  static createDecoder(options?: {
    readonly encoding?: string | null;
    readonly fatalExplicit?: boolean;
  }): StreamingTextDecoder {
    const explicit = Boolean(options?.encoding);
    const fatalExplicit = Boolean(options?.fatalExplicit);
    let encoding = explicit ? String(options!.encoding).toLowerCase() : 'utf-8';
    let hasBom = false;
    let confirmed = explicit && !fatalExplicit;
    let initialized = false;
    let decoder: TextDecoder | null = null;
    let decoderFatal = false;
    let utf8Tail: Uint8Array | null = null;

    const ensureInit = (bytes: Uint8Array) => {
      if (initialized || bytes.length === 0) return;
      initialized = true;
      const bomEnc = EncodingDetector.detectBOM(bytes);
      if (explicit) {
        hasBom = bomEnc === encoding;
      } else {
        encoding = EncodingDetector.detect(bytes);
        hasBom = bomEnc !== null;
      }
      if (hasBom || encoding !== 'utf-8') {
        confirmed = true;
      }
    };

    const isFatalUtf8 = () => (!explicit || fatalExplicit) && !confirmed && encoding === 'utf-8';

    return {
      get encoding() { return encoding; },
      get hasBom() { return hasBom; },
      get isConfirmed() { return confirmed; },
      decode(bytes: Uint8Array, isFinal: boolean): string {
        if (bytes.length === 0 && !initialized) return '';
        ensureInit(bytes);
        if (!decoder) {
          decoderFatal = isFatalUtf8();
          decoder = new TextDecoder(encoding, { fatal: decoderFatal });
        }
        try {
          const prevTailLen = utf8Tail ? utf8Tail.length : 0;
          const text = decoder.decode(bytes, { stream: !isFinal });
          utf8Tail = (decoderFatal && !isFinal)
            ? EncodingDetector.getIncompleteUtf8Tail(bytes)
            : null;
          if (!confirmed && text.length > 0 && text.length < prevTailLen + bytes.byteLength - (utf8Tail ? utf8Tail.length : 0)) {
            confirmed = true;
          }
          return text;
        } catch {
          let fullBytes = bytes;
          if (utf8Tail) {
            fullBytes = new Uint8Array(utf8Tail.length + bytes.length);
            fullBytes.set(utf8Tail, 0);
            fullBytes.set(bytes, utf8Tail.length);
            utf8Tail = null;
          }
          hasBom = false;
          encoding = EncodingDetector.detectFallback(fullBytes);
          confirmed = true;
          decoderFatal = false;
          decoder = new TextDecoder(encoding, { fatal: false });
          return decoder.decode(fullBytes, { stream: !isFinal });
        }
      },
      decodeSlice(bytes: Uint8Array, isFinal = true): string {
        if (bytes.length === 0) return '';
        ensureInit(bytes);
        try {
          const text = new TextDecoder(encoding, { fatal: isFatalUtf8() }).decode(bytes, { stream: !isFinal });
          if (!confirmed && text.length > 0) {
            const nextTail = isFinal ? null : EncodingDetector.getIncompleteUtf8Tail(bytes);
            if (text.length < bytes.byteLength - (nextTail ? nextTail.length : 0)) {
              confirmed = true;
            }
          }
          return text;
        } catch {
          hasBom = false;
          encoding = EncodingDetector.detectFallback(bytes);
          confirmed = true;
          return new TextDecoder(encoding, { fatal: false }).decode(bytes, { stream: !isFinal });
        }
      },
    };
  }
}

export class CsvParser {
  private dialect: CsvDialect;
  private buffer = '';
  private streamDecoder: StreamingTextDecoder | null = null;
  private _endedInQuotes = false;

  constructor(dialect?: Partial<CsvDialect>) {
    this.dialect = resolveDialect(DEFAULT_CSV_DIALECT, dialect);
  }

  get endedInQuotes(): boolean {
    return this._endedInQuotes;
  }

  reset(): void {
    this.buffer = '';
    this.streamDecoder = null;
    this._endedInQuotes = false;
  }

  parseChunk(chunk: string | Uint8Array, isLastChunk: boolean): string[][] {
    let textChunk = '';
    if (chunk instanceof Uint8Array || ArrayBuffer.isView(chunk)) {
      const bytes = chunk instanceof Uint8Array
        ? chunk
        : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      this.streamDecoder ||= TextCodec.createDecoder({
        encoding: this.dialect.encoding,
        fatalExplicit: true,
      });
      textChunk = this.streamDecoder.decode(bytes, isLastChunk);
    } else if (typeof chunk === 'string') {
      textChunk = chunk;
    }

    let text = this.buffer + textChunk;
    if (this.buffer === '' && text.charCodeAt(0) === 0xFEFF) text = text.slice(1);

    const len = text.length;
    const {
      delimiter: sep,
      commentChar = '',
      trimUnquotedWhitespace: trimUnquoted = false,
      preserveQuotedEmpty = false,
      nullToken = '',
    } = this.dialect;
    const quote = this.dialect.quoteChar ?? '"';
    const hasQuote = quote.length > 0;
    const isBackslashEscape = this.dialect.escapeMode === 'backslash' || this.dialect.escapeMode === 'backslash_c';
    const isCEscape = this.dialect.escapeMode === 'backslash_c';
    const hasNullToken = nullToken.length > 0;

    let parsedRows: string[][] = [];
    let i = 0, inQuotes = false, cellWasQuoted = false, quoteClosed = false, atFieldStart = true, cellHadEscape = false;
    let currentCell = '', currentRow: string[] = [];
    let lastSafeIndex = 0, segmentStart = 0;

    const flushCell = (stripCr = false) => {
      if (i > segmentStart) {
        let tail = text.slice(segmentStart, i);
        if (stripCr && tail.endsWith('\r')) tail = tail.slice(0, -1);
        if (!cellWasQuoted) currentCell += tail;
        else if (!quoteClosed) currentCell += trimUnquoted ? tail.replace(/[ \t]+$/, '') : tail;
        else if (!trimUnquoted) currentCell += tail;
      } else if (stripCr && currentCell.endsWith('\r')) {
        currentCell = currentCell.slice(0, -1);
      }
      const cellVal = (!cellWasQuoted && trimUnquoted) ? currentCell.trim() : currentCell;
      if (hasNullToken && !cellWasQuoted && !cellHadEscape && cellVal === nullToken) {
        currentRow.push('');
      } else if (preserveQuotedEmpty && cellVal === '' && (cellWasQuoted || (hasNullToken && !cellHadEscape))) {
        currentRow.push(QUOTED_EMPTY_CELL);
      } else {
        currentRow.push(cellVal);
      }
      currentCell = '';
      cellWasQuoted = quoteClosed = cellHadEscape = false;
      atFieldStart = true;
    };

    while (i < len) {
      const c = text[i];

      if (commentChar && !inQuotes && currentRow.length === 0 && currentCell === '' && i === segmentStart) {
        let checkIdx = i;
        while (checkIdx < len && text[checkIdx] !== sep && (text[checkIdx] === ' ' || text[checkIdx] === '\t')) checkIdx++;
        if (checkIdx < len) {
          if (!isLastChunk && commentChar.length > 1 && checkIdx + commentChar.length > len && commentChar.startsWith(text.slice(checkIdx))) {
            break;
          }
          if (text.startsWith(commentChar, checkIdx)) {
            i = checkIdx;
            while (i < len && text[i] !== '\n' && text[i] !== '\r') i++;
            if (i < len) {
              i += (text[i] === '\r' && i + 1 < len && text[i + 1] === '\n') ? 2 : 1;
              lastSafeIndex = segmentStart = i;
            } else {
              if (!isLastChunk) break;
              lastSafeIndex = segmentStart = i;
            }
            continue;
          }
        }
      }

      if (inQuotes) {
        if (isBackslashEscape && c === '\\') {
          if (i + 1 < len) {
            const next = text[i + 1];
            if (next === quote || next === '\\') {
              if (i > segmentStart) currentCell += text.slice(segmentStart, i);
              currentCell += next;
              cellHadEscape = true;
              segmentStart = i += 2;
            } else if (next === '\n' || next === '\r') {
              if (next === '\r' && i + 2 >= len && !isLastChunk) break;
              if (i > segmentStart) currentCell += text.slice(segmentStart, i);
              if (next === '\r' && i + 2 < len && text[i + 2] === '\n') {
                currentCell += '\r\n';
                segmentStart = i += 3;
              } else {
                currentCell += next;
                segmentStart = i += 2;
              }
              cellHadEscape = true;
            } else if (isCEscape && (next === 'n' || next === 'r' || next === 't' || next === '0')) {
              if (i > segmentStart) currentCell += text.slice(segmentStart, i);
              currentCell += unescapeCChar(next);
              cellHadEscape = true;
              segmentStart = i += 2;
            } else {
              i++;
            }
          } else if (isLastChunk) i++;
          else break;
        } else if (c === quote) {
          if (i > segmentStart) currentCell += text.slice(segmentStart, i);
          if (i + 1 < len && text[i + 1] === quote) {
            currentCell += quote;
            segmentStart = i += 2;
          } else if (i + 1 < len || isLastChunk) {
            inQuotes = false;
            cellWasQuoted = quoteClosed = true;
            segmentStart = ++i;
          } else {
            break;
          }
        } else {
          i++;
        }
      } else if (isBackslashEscape && c === '\\') {
        if (i + 1 < len) {
          atFieldStart = false;
          const next = text[i + 1];
          if (next === sep || (hasQuote && next === quote) || next === '\\') {
            if (i > segmentStart) currentCell += text.slice(segmentStart, i);
            currentCell += next;
            cellHadEscape = true;
            segmentStart = i += 2;
          } else if (next === '\n' || next === '\r') {
            if (next === '\r' && i + 2 >= len && !isLastChunk) break;
            if (i > segmentStart) currentCell += text.slice(segmentStart, i);
            if (next === '\r' && i + 2 < len && text[i + 2] === '\n') {
              currentCell += '\r\n';
              segmentStart = i += 3;
            } else {
              currentCell += next;
              segmentStart = i += 2;
            }
            cellHadEscape = true;
          } else if (isCEscape && (next === 'n' || next === 'r' || next === 't' || next === '0')) {
            if (i > segmentStart) currentCell += text.slice(segmentStart, i);
            currentCell += unescapeCChar(next);
            cellHadEscape = true;
            segmentStart = i += 2;
          } else i++;
        } else if (isLastChunk) {
          atFieldStart = false;
          i++;
        } else break;
      } else if (hasQuote && c === quote && atFieldStart) {
        currentCell = '';
        inQuotes = cellWasQuoted = true;
        quoteClosed = false;
        atFieldStart = false;
        segmentStart = ++i;
      } else if (c === sep) {
        flushCell(false);
        segmentStart = ++i;
      } else if (c === '\n' || c === '\r') {
        if (c === '\r' && i + 1 >= len && !isLastChunk) break;
        flushCell(true);
        parsedRows.push(currentRow);
        currentRow = [];
        i += (c === '\r' && i + 1 < len && text[i + 1] === '\n') ? 2 : 1;
        lastSafeIndex = segmentStart = i;
      } else {
        if (quoteClosed && c !== ' ' && c !== '\t') quoteClosed = false;
        if (atFieldStart && (!trimUnquoted || (c !== ' ' && c !== '\t'))) atFieldStart = false;
        i++;
      }
    }

    if (!isLastChunk) {
      if (lastSafeIndex > 0) this.buffer = text.slice(lastSafeIndex);
      else {
        this.buffer = text;
        parsedRows = [];
      }
    } else {
      const endedUnclosed = inQuotes;
      if (cellWasQuoted || i > segmentStart || currentCell.length > 0 || currentRow.length > 0) {
        flushCell(true);
        parsedRows.push(currentRow);
      }
      this.reset();
      this._endedInQuotes = endedUnclosed;
    }

    return parsedRows;
  }

  parse(input: string | Uint8Array, dialect?: Partial<CsvDialect>): string[][] {
    this.dialect = resolveDialect(this.dialect, dialect);
    this.reset();
    return this.parseChunk(input, true);
  }

  static parseHtmlTable(html: string, options?: { trimWhitespace?: boolean; preserveQuotedEmpty?: boolean }): string[][] | null {
    if (!html || typeof html !== 'string' || !/<table[\s>]/i.test(html)) return null;
    const trimWhitespace = options?.trimWhitespace ?? true;
    const preserveQuotedEmpty = Boolean(options?.preserveQuotedEmpty);

    const cleaned = html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|head|colgroup|caption)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

    const tableMatch = /<table\b[^>]*>([\s\S]*)/i.exec(cleaned);
    if (!tableMatch) return null;

    const content = tableMatch[1];
    const tagRegex = /<\/?(table|tr|td|th|thead|tbody|tfoot)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;

    let tableDepth = 1;
    let inRow = false;
    let inCell = false;
    let cellStartIdx = 0;
    let cellColspan = 1;
    let cellRowspan = 1;
    let cellEmptyStr = false;

    const rawRows: { text: string; colspan: number; rowspan: number }[][] = [];
    let currentRow: { text: string; colspan: number; rowspan: number }[] = [];

    const parseSpanAttr = (attrs: string, name: string): number => {
      const m = new RegExp(`\\b${name}\\s*=\\s*(?:"(\\d+)"|'(\\d+)'|(\\d+))`, 'i').exec(attrs);
      const val = m ? parseInt(m[1] || m[2] || m[3], 10) : 1;
      return Number.isFinite(val) && val > 1 ? Math.min(val, 1000) : 1;
    };

    const extractCellText = (rawInner: string): string => {
      let s = rawInner
        .replace(/<br\b[^>]*\/?>/gi, '\0BR\0')
        .replace(/(?:<\/(p|div|li|blockquote|pre|h[1-6])\s*>\s*)+/gi, '\0BR\0')
        .replace(/<(?:(?:"[^"]*"|'[^']*'|[^'">])*)>/g, '')
        .replace(/^(?:[ \t\r\n]*\0BR\0)+|(?:\0BR\0[ \t\r\n]*)+$/g, '');

      s = s.replace(/\r\n?/g, '\n');
      if (trimWhitespace) {
        s = s.replace(/^[ \t\n]+|[ \t\n]+$/g, '');
      }
      s = decodeHtmlEntities(s);
      s = s.replace(/\0BR\0/g, '\n');
      return trimWhitespace ? s.replace(/^[ \t]+|[ \t]+$/g, '') : s;
    };

    const closeCell = (endIdx: number) => {
      if (!inCell) return;
      const rawInner = content.slice(cellStartIdx, endIdx);
      const text = extractCellText(rawInner);
      currentRow.push({
        text: (cellEmptyStr && text === '') ? QUOTED_EMPTY_CELL : text,
        colspan: cellColspan,
        rowspan: cellRowspan,
      });
      inCell = false;
      cellEmptyStr = false;
    };

    const closeRow = (endIdx: number) => {
      if (inCell) closeCell(endIdx);
      if (inRow && currentRow.length > 0) {
        rawRows.push(currentRow);
      }
      currentRow = [];
      inRow = false;
    };

    let match: RegExpExecArray | null;
    while ((match = tagRegex.exec(content)) !== null) {
      const fullTag = match[0];
      const isClosing = fullTag.charCodeAt(1) === 47;
      const tagName = match[1].toLowerCase();
      const attrs = match[2] || '';
      const tagStart = match.index;
      const tagEnd = tagStart + fullTag.length;

      if (tagName === 'table') {
        if (isClosing) {
          tableDepth--;
          if (tableDepth <= 0) {
            closeRow(tagStart);
            break;
          }
        } else {
          tableDepth++;
        }
        continue;
      }

      if (tableDepth !== 1) continue;

      if (tagName === 'tr') {
        if (isClosing) {
          closeRow(tagStart);
        } else {
          if (inRow) closeRow(tagStart);
          inRow = true;
        }
      } else if (tagName === 'td' || tagName === 'th') {
        if (isClosing) {
          closeCell(tagStart);
        } else {
          if (!inRow) inRow = true;
          if (inCell) closeCell(tagStart);
          inCell = true;
          cellStartIdx = tagEnd;
          cellColspan = parseSpanAttr(attrs, 'colspan');
          cellRowspan = parseSpanAttr(attrs, 'rowspan');
          cellEmptyStr = preserveQuotedEmpty && /\bdata-empty-str\b/i.test(attrs);
        }
      } else if (isClosing && (tagName === 'thead' || tagName === 'tbody' || tagName === 'tfoot')) {
        if (inRow) closeRow(tagStart);
      }
    }

    if (inRow) closeRow(content.length);
    if (rawRows.length === 0) return null;

    const matrix: string[][] = [];
    const pendingRowspans: number[] = [];

    for (const rawRow of rawRows) {
      const rowOut: string[] = [];
      let colIdx = 0;

      for (const cell of rawRow) {
        while ((pendingRowspans[colIdx] ?? 0) > 0) {
          pendingRowspans[colIdx]--;
          rowOut.push('');
          colIdx++;
        }

        rowOut.push(cell.text);
        if (cell.rowspan > 1) {
          pendingRowspans[colIdx] = (pendingRowspans[colIdx] ?? 0) + (cell.rowspan - 1);
        }
        colIdx++;

        for (let c = 1; c < cell.colspan; c++) {
          rowOut.push('');
          if (cell.rowspan > 1) {
            pendingRowspans[colIdx] = (pendingRowspans[colIdx] ?? 0) + (cell.rowspan - 1);
          }
          colIdx++;
        }
      }

      while (colIdx < pendingRowspans.length) {
        if ((pendingRowspans[colIdx] ?? 0) > 0) {
          pendingRowspans[colIdx]--;
          rowOut.push('');
        }
        colIdx++;
      }

      matrix.push(rowOut);
    }

    return matrix;
  }
}

export class CsvSerializer {
  private dialect: CsvDialect;

  constructor(dialect?: Partial<CsvDialect>) {
    this.dialect = resolveDialect(DEFAULT_CSV_DIALECT, dialect);
  }

  serialize(matrix: readonly (readonly CellValue[])[], dialect?: Partial<CsvDialect>, rowOffset = 0): string {
    const opts = resolveDialect(this.dialect, dialect);
    const sep = opts.delimiter;
    const quote = opts.quoteChar ?? '"';
    const hasQuote = quote.length > 0;
    const emptyQuoted = hasQuote ? `${quote}${quote}` : '';
    const fw = opts.fixedWidth ?? 0;
    const spaces = fw > 0 ? ' '.repeat(fw) : '';
    const disallowNewlines = opts.allowNewlinesOnSave === false;
    const lineTerm = opts.lineTerminator ?? '\r\n';
    const isBackslash = opts.escapeMode === 'backslash' || opts.escapeMode === 'backslash_c';
    const isCEscape = opts.escapeMode === 'backslash_c';
    const nullToken = opts.nullToken ?? '';
    const hasNullToken = nullToken.length > 0;

    const body = matrix.map((row, r) => row.map((val, c) => {
      if (val === QUOTED_EMPTY_CELL) {
        if (!opts.preserveQuotedEmpty && !opts.quoteAlways) {
          const out = hasNullToken ? nullToken : '';
          return fw > out.length ? (spaces + out).slice(-fw) : out;
        }
        return fw > emptyQuoted.length ? (spaces + emptyQuoted).slice(-fw) : emptyQuoted;
      }
      let cellStr = normalizeCellValue(val);
      if (hasNullToken && cellStr === '') {
        return fw > nullToken.length ? (spaces + nullToken).slice(-fw) : nullToken;
      }
      if (disallowNewlines && (cellStr.includes('\n') || cellStr.includes('\r'))) {
        throw new Error(`Line return in value is not authorized on save (Row ${rowOffset + r + 1}, Col ${c + 1}): save aborted`);
      }
      let requiresQuote = hasQuote && (opts.quoteAlways ?? false);
      const needsNullDisambig = hasNullToken && cellStr === nullToken;

      if (isBackslash && cellStr.includes('\\')) cellStr = cellStr.replaceAll('\\', '\\\\');
      if (isCEscape) {
        if (cellStr.includes('\r')) cellStr = cellStr.replaceAll('\r', '\\r');
        if (cellStr.includes('\n')) cellStr = cellStr.replaceAll('\n', '\\n');
        if (cellStr.includes('\t')) cellStr = cellStr.replaceAll('\t', '\\t');
        if (cellStr.includes('\0')) cellStr = cellStr.replaceAll('\0', '\\0');
      }
      if (hasQuote && cellStr.includes(quote)) {
        requiresQuote = true;
        cellStr = cellStr.replaceAll(quote, isBackslash ? `\\${quote}` : emptyQuoted);
      }
      if (!hasQuote) {
        if (isBackslash && cellStr.includes(sep)) cellStr = cellStr.replaceAll(sep, `\\${sep}`);
        if (isBackslash && !isCEscape && (cellStr.includes('\n') || cellStr.includes('\r'))) {
          cellStr = cellStr.replace(/\r\n|\r|\n/g, '\\$&');
        }
      } else {
        if (needsNullDisambig && !isBackslash) requiresQuote = true;
        if (!requiresQuote && (cellStr.includes(sep) || cellStr.includes('\n') || cellStr.includes('\r'))) {
          requiresQuote = true;
        }
        if (requiresQuote) cellStr = `${quote}${cellStr}${quote}`;
      }
      if (fw > cellStr.length) cellStr = (spaces + cellStr).slice(-fw);
      return cellStr;
    }).join(sep)).join(lineTerm);

    return (opts.trailingNewline && matrix.length > 0) ? `${body}${lineTerm}` : body;
  }

  serializeJson(matrix: readonly (readonly CellValue[])[], options?: { hasHeader?: boolean; pretty?: boolean }): string {
    if (!matrix || matrix.length === 0) return options?.pretty !== false ? '[]\n' : '[]';
    const hasHeader = options?.hasHeader ?? (matrix.length > 1);
    const indent = options?.pretty !== false ? 2 : undefined;

    if (!hasHeader) {
      return JSON.stringify(matrix.map(row => row.map(displayCellValue)), null, indent);
    }

    const usedHeaders = new Set<string>();
    const headers = matrix[0].map((h, colIdx) => {
      const base = displayCellValue(h).trim() || `col_${colIdx + 1}`;
      let key = base;
      let suffix = 2;
      while (usedHeaders.has(key)) key = `${base}_${suffix++}`;
      usedHeaders.add(key);
      return key;
    });

    const records = matrix.slice(1).map(row => {
      const record: Record<string, string> = {};
      for (let c = 0; c < headers.length; c++) record[headers[c]] = displayCellValue(row[c]);
      return record;
    });

    return JSON.stringify(records, null, indent);
  }

  serializeMarkdown(matrix: readonly (readonly CellValue[])[], options?: { hasHeader?: boolean }): string {
    if (!matrix || matrix.length === 0 || matrix[0].length === 0) return '';
    const hasHeader = options?.hasHeader ?? true;
    const colCount = Math.max(0, ...matrix.map(r => r.length));
    if (colCount === 0) return '';

    const formatCell = (val: CellValue) =>
      displayCellValue(val).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');

    const headerRow = hasHeader ? matrix[0] : null;
    const headers = Array.from({ length: colCount }, (_, c) => {
      const raw = headerRow ? displayCellValue(headerRow[c]).trim() : '';
      return raw ? formatCell(headerRow![c]) : `col_${c + 1}`;
    });

    const startRow = headerRow ? 1 : 0;
    const bodyRows: string[][] = [];
    const colWidths = headers.map(h => Math.max(3, h.length));

    for (let r = startRow; r < matrix.length; r++) {
      const row = matrix[r];
      const formattedRow = Array.from({ length: colCount }, (_, c) => {
        const cell = formatCell(row[c]);
        if (cell.length > colWidths[c]) colWidths[c] = cell.length;
        return cell;
      });
      bodyRows.push(formattedRow);
    }

    const formatRow = (cells: string[]) =>
      `| ${cells.map((cell, c) => cell.padEnd(colWidths[c], ' ')).join(' | ')} |`;

    const lines = [
      formatRow(headers),
      `| ${colWidths.map(w => '-'.repeat(w)).join(' | ')} |`
    ];

    for (let r = 0; r < bodyRows.length; r++) {
      lines.push(formatRow(bodyRows[r]));
    }
    return lines.join('\n');
  }
  serializeTsv(matrix: readonly (readonly CellValue[])[], dialect?: Partial<CsvDialect>): string {
    return this.serialize(matrix, { ...dialect, delimiter: '\t' });
  }

  serializeHtml(matrix: readonly (readonly CellValue[])[], options?: { hasHeader?: boolean }): string {
    if (!matrix || matrix.length === 0 || matrix[0].length === 0) return '';
    const hasHeader = Boolean(options?.hasHeader && matrix.length > 1);
    const preserveEmpty = Boolean(this.dialect.preserveQuotedEmpty);

    const formatCell = (val: CellValue): string =>
      escapeHtml(displayCellValue(val)).replace(/\r?\n/g, '<br style="mso-data-placement:same-cell;">');

    const emptyAttr = (val: CellValue) => (preserveEmpty && val === QUOTED_EMPTY_CELL) ? ' data-empty-str="1"' : '';
    const cellStyle = 'mso-number-format:\'\\@\';padding:4px 8px;border:1px solid #d0d7de;';
    const headStyle = `${cellStyle}font-weight:600;background:#f6f8fa;`;

    const sections: string[] = [];
    const startRow = hasHeader ? 1 : 0;

    if (hasHeader) {
      const ths = matrix[0].map(c => `<th${emptyAttr(c)} style="${headStyle}">${formatCell(c)}</th>`).join('');
      sections.push(`<thead><tr>${ths}</tr></thead>`);
    }

    const bodyRows: string[] = [];
    for (let r = startRow; r < matrix.length; r++) {
      const tds = matrix[r].map(c => `<td${emptyAttr(c)} style="${cellStyle}">${formatCell(c)}</td>`).join('');
      bodyRows.push(`<tr>${tds}</tr>`);
    }
    sections.push(`<tbody>${bodyRows.join('')}</tbody>`);

    return `<table style="border-collapse:collapse;font-family:${MONO_FONT_STACK};font-size:13px;">${sections.join('')}</table>`;
  }

  static format(
    format: string,
    matrix: readonly (readonly CellValue[])[],
    options?: { pretty?: boolean; hasHeader?: boolean; preserveQuotedEmpty?: boolean; csvDialect?: Partial<CsvDialect> }
  ): string {
    const preserveQuotedEmpty = Boolean(options?.preserveQuotedEmpty);
    if (format === 'csv') return new CsvSerializer({ ...options?.csvDialect, preserveQuotedEmpty }).serialize(matrix);
    const s = new CsvSerializer(format === 'tsv' ? { delimiter: '\t', preserveQuotedEmpty } : { preserveQuotedEmpty });
    const hasHeader = Boolean(options?.hasHeader);
    if (format === 'json') return s.serializeJson(matrix, { pretty: options?.pretty ?? true, hasHeader });
    if (format === 'md') return s.serializeMarkdown(matrix, { hasHeader });
    if (format === 'html') return s.serializeHtml(matrix, { hasHeader });
    return s.serialize(matrix);
  }
}

export interface CsvChunkEncodeResult {
  readonly payload: Uint8Array | string;
  readonly isBinary: boolean;
  readonly appliedEncoding: string;
  readonly appliedHasBom: boolean;
  readonly fallbackUsed: boolean;
  readonly unrepresentableSample?: string;
  readonly needsRestart: boolean;
}

/**
 * Pure stateful chunked CSV serializer & encoder (zero DOM/Worker globals).
 * Used inside the CSV Web Worker (`csvWorker.js`) and as an
 * identical in-process fallback when Web Workers are unavailable.
 */
export class CsvChunkWriter {
  private readonly dialect: CsvDialect;
  private readonly serializer: CsvSerializer;
  private readonly preferBinaryUtf8: boolean;
  private activeEncoding: string;
  private activeHasBom: boolean;
  private fallbackUsed = false;
  private unrepresentableSample: string | undefined;
  private rowsEncoded = 0;

  constructor(dialect?: Partial<CsvDialect>, options?: { preferBinaryUtf8?: boolean }) {
    this.dialect = resolveDialect(DEFAULT_CSV_DIALECT, dialect);
    this.serializer = new CsvSerializer(this.dialect);
    this.preferBinaryUtf8 = options?.preferBinaryUtf8 !== false;
    this.activeEncoding = String(this.dialect.encoding || 'utf-8').toLowerCase();
    this.activeHasBom = Boolean(this.dialect.hasBom) && supportsBom(this.activeEncoding);
  }

  encodeChunk(
    rows: readonly (readonly CellValue[])[],
    options?: { isFirst?: boolean; isLast?: boolean }
  ): CsvChunkEncodeResult {
    const isFirst = Boolean(options?.isFirst);
    if (isFirst) this.rowsEncoded = 0;
    const lineTerm = this.dialect.lineTerminator ?? '\r\n';
    const serialized = rows.length > 0
      ? this.serializer.serialize(rows, { trailingNewline: false }, this.rowsEncoded)
      : '';
    let chunkText = (!isFirst && rows.length > 0) ? `${lineTerm}${serialized}` : serialized;
    if (options?.isLast && this.dialect.trailingNewline && (this.rowsEncoded + rows.length > 0)) {
      chunkText += lineTerm;
    }
    const emitBom = Boolean(isFirst && this.activeHasBom);
    const encoded = TextCodec.encode(chunkText, this.activeEncoding, emitBom);

    if (encoded.fallbackUsed) {
      this.fallbackUsed = true;
      if (this.unrepresentableSample === undefined) {
        this.unrepresentableSample = encoded.unrepresentableSample;
      }
      if (!isFirst) {
        return {
          payload: new Uint8Array(0),
          isBinary: true,
          appliedEncoding: 'utf-8',
          appliedHasBom: false,
          fallbackUsed: true,
          ...(this.unrepresentableSample !== undefined ? { unrepresentableSample: this.unrepresentableSample } : {}),
          needsRestart: true,
        };
      }
      this.activeEncoding = 'utf-8';
      this.activeHasBom = false;
    }

    let payload: Uint8Array | string;
    let isBinary: boolean;
    if (encoded.textPayload !== null) {
      if (this.preferBinaryUtf8) {
        payload = encoded.bytes;
        isBinary = true;
      } else {
        payload = encoded.textPayload;
        isBinary = false;
      }
    } else {
      payload = encoded.bytes;
      isBinary = true;
    }

    this.rowsEncoded += rows.length;
    return {
      payload,
      isBinary,
      appliedEncoding: this.activeEncoding,
      appliedHasBom: this.activeHasBom,
      fallbackUsed: this.fallbackUsed,
      ...(this.unrepresentableSample !== undefined ? { unrepresentableSample: this.unrepresentableSample } : {}),
      needsRestart: false,
    };
  }
}
