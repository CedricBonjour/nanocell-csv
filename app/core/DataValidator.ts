/**
 * @file app/core/DataValidator.ts
 * Unified tabular data, header, calendar date, and currency column validator with declarative rule registry.
 * ZERO browser/DOM imports.
 */

import { Dataframe, isNumeric, isIsoDate, isUrl, roundNumericString, displayCellValue, QUOTED_EMPTY_CELL } from './Dataframe.js';

export interface ValidationProposal {
  x: number;
  y: number;
  readonly oldValue: string;
  readonly newValue: string;
  readonly iso3?: string;
  readonly hasPrecisionLoss?: boolean;
  readonly isRowDeletion?: boolean;
  readonly isColDeletion?: boolean;
  dupOfY?: number;
  status?: 'pending' | 'accepted' | 'rejected';
}

export interface PrecisionLossSummary {
  readonly count: number;
  readonly sample: { readonly oldValue: string; readonly newValue: string } | null;
}

export interface ValidationRunResult {
  readonly proposals: ValidationProposal[];
  readonly reason?: 'coexistence' | 'ambiguous' | 'no_dates';
}

export interface CurrencyValidationResult {
  readonly changedCount: number;
  readonly formattedCount: number;
  readonly currencyCount: number;
  readonly insertedCol: boolean;
}

export interface ValidationOptions {
  readonly commaReplacement?: string;
  readonly booleanFormat?: string;
  readonly preserveQuotedEmpty?: boolean;
  readonly cols?: readonly number[];
}

export interface MacroExecutionOptions extends ValidationOptions {
  readonly abortOnPrecisionLoss?: boolean;
}

export interface MacroExecutionResult {
  readonly totalChanges: number;
  readonly stepsApplied: number;
  readonly precisionLoss?: PrecisionLossSummary;
}

export interface ValidationRule {
  readonly id: string;
  readonly cmdId: string;
  readonly label: string;
  readonly description: string;
  readonly icon: string;
  readonly skipColumns?: boolean;
  readonly key?: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly transform?: (val: string) => string;
}

export const COMMA_REPLACEMENTS = ['-', ';', '|', '/', '_', ':'] as const;

const COMMA_REPLACEMENT_META: Record<string, { name: string; desc: string }> = {
  '-': { name: 'Dash', desc: 'hyphens (-)' },
  ';': { name: 'Semicolon', desc: 'semicolons (;)' },
  '|': { name: 'Pipe', desc: 'pipe character (|)' },
  '/': { name: 'Slash', desc: 'slashes (/)' },
  '_': { name: 'Underscore', desc: 'underscores (_)' },
  ':': { name: 'Colon', desc: 'colons (:)' },
};

export const BOOLEAN_FORMATS = [
  'true/false',
  'TRUE/FALSE',
  'True/False',
  '1/0',
  'Yes/No',
  'Y/N',
  'T/F',
  'On/Off',
  '✓/✕',
  '✅/❌',
] as const;

const BOOLEAN_FORMAT_PAIRS: Record<string, readonly [string, string]> = {
  'true/false': ['true', 'false'],
  'TRUE/FALSE': ['TRUE', 'FALSE'],
  'True/False': ['True', 'False'],
  '1/0': ['1', '0'],
  'Yes/No': ['Yes', 'No'],
  'Y/N': ['Y', 'N'],
  'T/F': ['T', 'F'],
  'On/Off': ['On', 'Off'],
  '✓/✕': ['✓', '✕'],
  '✅/❌': ['✅', '❌'],
};

let commaReplacement = '-';
let booleanFormat = 'true/false';
let preserveQuotedEmpty = false;

export function setCommaReplacement(char: string): void {
  commaReplacement = char || '-';
}

export function setBooleanFormat(format: string): void {
  booleanFormat = BOOLEAN_FORMAT_PAIRS[format] ? format : 'true/false';
}

function resolveBooleanPair(format?: string): readonly [string, string] {
  const key = format ?? booleanFormat;
  return BOOLEAN_FORMAT_PAIRS[key] ?? BOOLEAN_FORMAT_PAIRS['true/false'];
}

export function setPreserveQuotedEmpty(val: boolean): void {
  preserveQuotedEmpty = Boolean(val);
}

const TEXT_COMMA_RE = /([^\S\r\n]*),([^\S\r\n]*)/g;

function replaceTextCommas(val: string, rep: string = commaReplacement): string {
  if (!val || isNumeric(val) || !val.includes(',')) return val;
  return val.replace(TEXT_COMMA_RE, (match, before: string, after: string, offset: number, str: string) => {
    if (before.length > 0 || after.length > 0) {
      const hasPrev = offset > 0 && str[offset - 1] !== '\n' && str[offset - 1] !== '\r';
      const nextIdx = offset + match.length;
      const hasNext = nextIdx < str.length && str[nextIdx] !== '\n' && str[nextIdx] !== '\r';
      return `${hasPrev ? ' ' : ''}${rep}${hasNext ? ' ' : ''}`;
    }
    return rep;
  });
}

export const VALIDATION_RULES: readonly ValidationRule[] = [
  { id: 'headers', cmdId: 'validateHeaders', label: 'Headers & SQL Compliance', description: 'Sanitize column headers for SQL identifier standards and duplicates', icon: 'validate_headers', skipColumns: true, key: 'H', ctrl: true, shift: true },
  { id: 'dates', cmdId: 'validateDates', label: 'Format Dates', description: 'Standardize date formats across columns to YYYY-mm-dd', icon: 'date_checker' },
  { id: 'currency_split', cmdId: 'validateCurrencySplit', label: 'Format & Split Currency', description: 'Extract currency symbols/ISO codes to a new column and format numbers', icon: 'decimal' },
  { id: 'currency_inline', cmdId: 'validateCurrencyInline', label: 'Format Currency (No Split)', description: 'Format currency amounts and normalize symbols/ISO codes in-place (e.g. 1234.56 EUR)', icon: 'decimal' },
  { id: 'numbers', cmdId: 'validateNumbers', label: 'Format Numbers', description: 'Normalize locale thousand separators, decimal commas, and accounting negatives', icon: '123', transform: val => formatNumberCell(val) },
  { id: 'integers', cmdId: 'validateIntegers', label: 'Format Integers', description: 'Normalize numbers and round decimal values to whole integers', icon: 'integer', transform: val => formatIntegerCell(val) },
  {
    id: 'booleans',
    cmdId: 'validateBooleans',
    get label() {
      return `Format Booleans (${booleanFormat})`;
    },
    get description() {
      return `Standardize boolean values (Yes/No, Y/N, True/False, 1/0, On/Off, ✓/✕, ✅/❌) to ${booleanFormat}`;
    },
    icon: 'true',
  },
  { id: 'null_literals', cmdId: 'validateNulls', label: 'Standardize Null Values', description: 'Clear placeholder tokens (NULL, N/A, #N/A, NaN, None, undefined) to empty cells', icon: 'remove', transform: val => normalizeNullLiteral(val) },
  { id: 'clean_empty', cmdId: 'validateCleanEmpty', label: 'Clean Empty Cells', description: 'Clear cells containing only non-visual characters (spaces, line returns, tabs, zero-width spaces) to empty', icon: 'remove', transform: val => cleanEmptyCell(val) },
  { id: 'empty_rows_cols', cmdId: 'validateEmptyRowsCols', label: 'Trim Empty Rows & Columns', description: 'Detect and remove completely empty rows and columns across the sheet', icon: 'trim', skipColumns: true, key: 'T', ctrl: true, alt: true },
  { id: 'duplicate_rows', cmdId: 'validateDuplicates', label: 'Remove Duplicate Rows', description: 'Detect and remove exact duplicate rows across the sheet', icon: 'dup_rows', skipColumns: true },
  { id: 'trim_whitespace', cmdId: 'validateWhitespace', label: 'Trim Whitespace', description: 'Remove edge whitespace, non-breaking spaces, and multiple internal spaces', icon: 'trim', transform: val => cleanWhitespace(val) },
  { id: 'strip_accents', cmdId: 'validateAccents', label: 'Strip Accents / Diacritics', description: 'Replace accented and diacritic characters with ASCII equivalents', icon: 'replace', transform: val => stripAccents(val) },
  { id: 'line_returns', cmdId: 'validateLineReturns', label: 'Replace Line Returns by Pipe', description: 'Replace embedded newline line breaks with pipe character (|)', icon: 'replace', transform: val => (!isNumeric(val) && val.includes('\n')) ? val.replaceAll('\n', '|') : val },
  { id: 'double_quotes', cmdId: 'validateQuotes', label: 'Replace Double Quotes by Single', description: 'Replace double quotation marks (") with single quotes (\')', icon: 'replace', transform: val => (!isNumeric(val) && val.includes('"')) ? val.replaceAll('"', "'") : val },
  {
    id: 'text_commas',
    cmdId: 'validateTextCommas',
    get label() {
      const meta = COMMA_REPLACEMENT_META[commaReplacement];
      return `Replace Text Commas by ${meta ? meta.name : `'${commaReplacement}'`}`;
    },
    get description() {
      const meta = COMMA_REPLACEMENT_META[commaReplacement];
      return `Replace commas inside text cells with ${meta ? meta.desc : `'${commaReplacement}'`}`;
    },
    icon: 'replace',
    transform: val => replaceTextCommas(val),
  },
  { id: 'lowercase', cmdId: 'validateLowercase', label: 'Force Lowercase', description: 'Convert all text cells to lowercase', icon: 'match_case', transform: val => (!isNumeric(val) && !isIsoDate(val) && !isUrl(val)) ? val.toLowerCase() : val },
  { id: 'uppercase', cmdId: 'validateUppercase', label: 'Force Uppercase', description: 'Convert all text cells to UPPERCASE', icon: 'match_case', transform: val => (!isNumeric(val) && !isIsoDate(val) && !isUrl(val)) ? val.toUpperCase() : val },
  { id: 'titlecase', cmdId: 'validateTitleCase', label: 'Format Title Case', description: 'Capitalize the first letter of each word in text cells', icon: 'match_case', transform: val => toTitleCase(val) },
];

export const VALIDATION_RULE_MAP: ReadonlyMap<string, ValidationRule> = new Map(
  VALIDATION_RULES.map(r => [r.id, r])
);

export interface MacroDefinition {
  id: string;
  title: string;
  description: string;
  steps: string[];
}

export const DEFAULT_MACROS: readonly MacroDefinition[] = [
  {
    id: 'clean_import',
    title: 'Clean Imported CSV',
    description: 'Clean invisible empty cells, trim whitespace, standardize null tokens, remove duplicate rows, and trim empty rows and columns',
    steps: ['clean_empty', 'trim_whitespace', 'null_literals', 'duplicate_rows', 'empty_rows_cols'],
  },
  {
    id: 'strict_csv',
    title: 'Strict RFC-4180 Safe Text',
    description: 'Trim whitespace and replace embedded line returns, double quotes, and text commas',
    steps: ['trim_whitespace', 'line_returns', 'double_quotes', 'text_commas'],
  },
];

// --- High-Performance Currency Token Registry & Compiled Matchers ---

const SYMBOL_ENTRIES: readonly [string, string][] = [
  ['CLP$', 'CLP'], ['COL$', 'COP'], ['Can$', 'CAD'], ['Mex$', 'MXN'], ['SFr.', 'CHF'],
  ['CA$', 'CAD'], ['AU$', 'AUD'], ['NZ$', 'NZD'], ['HK$', 'HKD'], ['NT$', 'TWD'],
  ['MX$', 'MXN'], ['US$', 'USD'], ['AR$', 'ARS'], ['CN¥', 'CNY'], ['JP¥', 'JPY'],
  ['Fr.', 'CHF'], ['Rs.', 'INR'], ['kr.', 'SEK'],
  ['C$', 'CAD'], ['A$', 'AUD'], ['S$', 'SGD'], ['R$', 'BRL'],
  ['zł', 'PLN'], ['Kč', 'CZK'],
  ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['￥', 'JPY'],
  ['₹', 'INR'], ['₩', 'KRW'], ['₽', 'RUB'], ['₺', 'TRY'], ['₪', 'ILS'],
  ['฿', 'THB'], ['₱', 'PHP'], ['₫', 'VND'], ['₴', 'UAH'], ['元', 'CNY'],
];

const ALPHA_ENTRIES: readonly [string, string][] = [
  ['USD', 'USD'], ['EUR', 'EUR'], ['GBP', 'GBP'], ['JPY', 'JPY'], ['CHF', 'CHF'],
  ['CAD', 'CAD'], ['AUD', 'AUD'], ['CNY', 'CNY'], ['RMB', 'CNY'], ['HKD', 'HKD'],
  ['SGD', 'SGD'], ['NZD', 'NZD'], ['INR', 'INR'], ['KRW', 'KRW'], ['BRL', 'BRL'],
  ['MXN', 'MXN'], ['RUB', 'RUB'], ['TRY', 'TRY'], ['ZAR', 'ZAR'], ['SEK', 'SEK'],
  ['NOK', 'NOK'], ['DKK', 'DKK'], ['PLN', 'PLN'], ['THB', 'THB'], ['ILS', 'ILS'],
  ['AED', 'AED'], ['SAR', 'SAR'], ['TWD', 'TWD'], ['MYR', 'MYR'], ['IDR', 'IDR'],
  ['PHP', 'PHP'], ['VND', 'VND'], ['UAH', 'UAH'], ['CZK', 'CZK'], ['HUF', 'HUF'],
  ['CLP', 'CLP'], ['COP', 'COP'], ['ARS', 'ARS'],
  ['SFr', 'CHF'], ['Fr', 'CHF'], ['Rs', 'INR'], ['kr', 'SEK'],
  ['RM', 'MYR'], ['Rp', 'IDR'], ['Ft', 'HUF'],
];

const CURRENCY_LOOKUP = new Map<string, string>();
for (const [tok, iso] of SYMBOL_ENTRIES) CURRENCY_LOOKUP.set(tok.toLowerCase(), iso);
for (const [tok, iso] of ALPHA_ENTRIES) CURRENCY_LOOKUP.set(tok.toLowerCase(), iso);

const GENERIC_SYMBOLS = new Set(['$', '¥', '￥']);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SYMBOL_ALT = SYMBOL_ENTRIES.map(([k]) => escapeRe(k)).join('|');
const ALPHA_ALT = ALPHA_ENTRIES.map(([k]) => escapeRe(k)).join('|');

// Lookbehind-free anchored prefix/suffix regexes for V8 fast-path execution
const PREFIX_RE = new RegExp(`^([+-]?\\s*)(?:(${SYMBOL_ALT})|(${ALPHA_ALT})(?![a-zA-Z]))\\s*`, 'i');
const SUFFIX_RE = new RegExp(`(?:\\s*(${SYMBOL_ALT})|(^|[^a-zA-Z])(${ALPHA_ALT}))(\\s*[+-]?)$`, 'i');
const HAS_DIGIT_RE = /\d/;
const UNICODE_MINUS_RE = /\u2212/g;
const CANONICAL_NUM_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const ALL_ZEROS_NUM_RE = /^0(?:\.0+)?$/;
const ALLOWED_BODY_RE = /^[0-9., \u00A0\u202F\u2009'`\u2019\u2018]+$/;
const SPACE_GROUP_SEP_RE = /[ \u00A0\u202F\u2009]/;
const SPACE_GROUP_SEP_GLOBAL_RE = /[ \u00A0\u202F\u2009]/g;
const APOS_GROUP_SEP_RE = /['`\u2019\u2018]/;
const APOS_GROUP_SEP_GLOBAL_RE = /['`\u2019\u2018]/g;
const SPACE_THOUSANDS_INT_RE = /^[1-9]\d{0,2}(?:[ \u00A0\u202F\u2009]\d{3})+$/;
const APOS_THOUSANDS_INT_RE = /^[1-9]\d{0,2}(?:['`\u2019\u2018]\d{3})+$/;
const SWISS_DASH_SUFFIX_RE = /^(.+?)([.,])[-–—]$/;
const US_THOUSANDS_DEC_RE = /^(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})*,\d{3})\.\d+$/;
const EU_THOUSANDS_DEC_RE = /^[1-9]\d{0,2}(?:\.\d{3})+,\d+$/;
const US_THOUSANDS_INT_RE = /^[1-9]\d{0,2}(?:,\d{3})+$/;
const INDIAN_THOUSANDS_INT_RE = /^[1-9]\d?(?:,\d{2})+,\d{3}$/;
const US_THOUSANDS_COMMA_DEC_RE = /^[1-9]\d{0,2}(?:,\d{3})+,\d{1,2}$/;
const EU_THOUSANDS_INT_RE = /^[1-9]\d{0,2}(?:\.\d{3})+$/;
const DIGITS_ONLY_RE = /^\d+$/;
const PLAIN_DEC_DOT_RE = /^\d*\.\d+$/;
const PLAIN_DEC_COMMA_RE = /^\d*,\d+$/;

function stripLeadingZeros(digits: string): string {
  let i = 0;
  const last = digits.length - 1;
  while (i < last && digits.charCodeAt(i) === 48) i++;
  return i === 0 ? digits : digits.slice(i);
}

export interface CurrencyExtractResult {
  readonly iso3: string | null;
  readonly remaining: string;
}

export function extractCurrency(rawVal: unknown): CurrencyExtractResult {
  if (rawVal == null) return { iso3: null, remaining: '' };
  const trimmed = String(rawVal).trim();
  if (!trimmed) return { iso3: null, remaining: '' };

  const c0 = trimmed.charCodeAt(0);
  const cLast = trimmed.charCodeAt(trimmed.length - 1);

  // Fast O(1) ASCII digit boundary guard: if both first and last chars are '0'..'9', no prefix/suffix currency exists
  if (c0 >= 48 && c0 <= 57 && cLast >= 48 && cLast <= 57) {
    return { iso3: null, remaining: trimmed };
  }

  // Must contain at least one digit to have a numeric amount
  if (!HAS_DIGIT_RE.test(trimmed)) {
    return { iso3: null, remaining: trimmed };
  }

  let s = trimmed.includes('\u2212') ? trimmed.replace(UNICODE_MINUS_RE, '-') : trimmed;
  const s0 = s.charCodeAt(0);
  const sLast = s.charCodeAt(s.length - 1);

  // Unwrap accounting negative parentheses e.g. "($1,234.56)" or "(100 CHF)"
  if (s0 === 40 && sLast === 41) {
    s = '-' + s.slice(1, -1).trim();
  } else if ((s0 === 45 || s0 === 43) && s.slice(1).trimStart().startsWith('(') && sLast === 41) {
    const inner = s.slice(1).trimStart().slice(1, -1).trim();
    s = (s0 === 45 ? '-' : '+') + inner;
  }

  let iso3: string | null = null;
  let matchedGeneric = false;

  const recordToken = (rawTok: string) => {
    const lower = rawTok.toLowerCase();
    const mapped = CURRENCY_LOOKUP.get(lower);
    if (!mapped) return;
    const isGeneric = GENERIC_SYMBOLS.has(rawTok);
    if (!iso3 || (matchedGeneric && !isGeneric)) {
      iso3 = mapped;
      matchedGeneric = isGeneric;
    }
  };

  // 1. Prefix extraction (up to 2 passes to handle combined "CAD $50" or "USD $100")
  if (!(s0 >= 48 && s0 <= 57)) {
    for (let pass = 0; pass < 2 && s.length > 0; pass++) {
      const m = s.match(PREFIX_RE);
      if (!m) break;
      recordToken(m[2] || m[3]);
      s = ((m[1] ? m[1].trim() : '') + s.slice(m[0].length)).trim();
    }
  }

  // 2. Suffix extraction (up to 2 passes to handle "100 € EUR" or "$100 USD")
  if (s.length > 0) {
    const endCh = s.charCodeAt(s.length - 1);
    if (!(endCh >= 48 && endCh <= 57)) {
      for (let pass = 0; pass < 2 && s.length > 0; pass++) {
        const m = s.match(SUFFIX_RE);
        if (!m) break;
        recordToken(m[1] || m[3]);
        const prefixChar = m[2] || '';
        const trailSign = m[4] ? m[4].trim() : '';
        const cutStart = s.length - m[0].length + prefixChar.length;
        s = s.slice(0, cutStart).trim() + trailSign;
      }
    }
  }

  // Only valid if the remaining string after currency extraction is a recognizable number
  if (iso3 !== null && normalizeNumberString(s) === null) {
    return { iso3: null, remaining: trimmed };
  }

  return { iso3, remaining: s };
}

export function normalizeNumberString(rawText: string): string | null {
  if (typeof rawText !== 'string' || !rawText) return null;
  let s = rawText.trim();
  if (!s) return null;
  if (s.includes('\u2212')) s = s.replace(UNICODE_MINUS_RE, '-');

  // Fast path for already-canonical decimal numbers (e.g. "42", "-123.45", "0.5")
  if (CANONICAL_NUM_RE.test(s)) {
    if (s.charCodeAt(0) === 45 && ALL_ZEROS_NUM_RE.test(s.slice(1))) {
      return s.slice(1);
    }
    return s;
  }

  // 1. Parse sign and accounting parentheses strictly (reject double/conflicting signs)
  let isNegative = false;
  let hasLeadingSign = false;
  const c0 = s.charCodeAt(0);
  const cLast = s.charCodeAt(s.length - 1);

  if (c0 === 40 && cLast === 41) {
    s = s.slice(1, -1).trim();
    if (!s) return null;
    const i0 = s.charCodeAt(0);
    if (i0 === 43 || i0 === 45 || i0 === 40) return null;
    isNegative = true;
    hasLeadingSign = true;
  } else if (c0 === 45 || c0 === 43) {
    isNegative = c0 === 45;
    hasLeadingSign = true;
    s = s.slice(1).trimStart();
    if (!s) return null;
    if (s.charCodeAt(0) === 40 && s.charCodeAt(s.length - 1) === 41) {
      s = s.slice(1, -1).trim();
      if (!s) return null;
      const i0 = s.charCodeAt(0);
      if (i0 === 43 || i0 === 45 || i0 === 40) return null;
    }
  }

  // 2. Parse optional single-dash Swiss cents suffix (.- / ,- / .– / .—) or trailing sign (1,234.56-)
  let swissSep: '.' | ',' | null = null;
  const swissMatch = s.match(SWISS_DASH_SUFFIX_RE);
  if (swissMatch) {
    s = swissMatch[1];
    swissSep = swissMatch[2] as '.' | ',';
  } else if (!hasLeadingSign) {
    const tail = s.charCodeAt(s.length - 1);
    if (tail === 45 || tail === 43) {
      isNegative = tail === 45;
      s = s.slice(0, -1);
      if (!s) return null;
    }
  }

  // Strictly reject any remaining character outside decimal digits and supported separators
  if (!ALLOWED_BODY_RE.test(s)) return null;

  // 3. Validate grouping separators & disambiguate decimal marker
  const hasSpace = SPACE_GROUP_SEP_RE.test(s);
  const hasApos = APOS_GROUP_SEP_RE.test(s);
  let magnitude: string | null = null;

  if (hasSpace || hasApos) {
    if (hasSpace && hasApos) return null;
    const intRe = hasSpace ? SPACE_THOUSANDS_INT_RE : APOS_THOUSANDS_INT_RE;
    const stripSepRe = hasSpace ? SPACE_GROUP_SEP_GLOBAL_RE : APOS_GROUP_SEP_GLOBAL_RE;

    if (swissSep !== null) {
      if (!intRe.test(s)) return null;
      magnitude = s.replace(stripSepRe, '') + '.00';
    } else {
      const firstComma = s.indexOf(',');
      const firstDot = s.indexOf('.');
      if (firstComma !== -1 && firstDot !== -1) return null;
      const decIdx = firstComma !== -1 ? firstComma : firstDot;
      if (decIdx !== -1) {
        if (s.lastIndexOf(s[decIdx]) !== decIdx) return null;
        const intPart = s.slice(0, decIdx);
        const fracPart = s.slice(decIdx + 1);
        if (!intRe.test(intPart) || !DIGITS_ONLY_RE.test(fracPart)) return null;
        magnitude = intPart.replace(stripSepRe, '') + '.' + fracPart;
      } else {
        if (!intRe.test(s)) return null;
        magnitude = s.replace(stripSepRe, '');
      }
    }
  } else if (swissSep !== null) {
    if (DIGITS_ONLY_RE.test(s)) {
      magnitude = stripLeadingZeros(s) + '.00';
    } else if (swissSep === '.' && (US_THOUSANDS_INT_RE.test(s) || INDIAN_THOUSANDS_INT_RE.test(s))) {
      magnitude = s.replaceAll(',', '') + '.00';
    } else if (swissSep === ',' && EU_THOUSANDS_INT_RE.test(s)) {
      magnitude = s.replaceAll('.', '') + '.00';
    } else {
      return null;
    }
  } else {
    const firstComma = s.indexOf(',');
    const firstDot = s.indexOf('.');

    if (firstComma !== -1 && firstDot !== -1) {
      const lastComma = s.lastIndexOf(',');
      const lastDot = s.lastIndexOf('.');
      if (lastDot > lastComma) {
        if (firstDot === lastDot && US_THOUSANDS_DEC_RE.test(s)) {
          magnitude = s.replaceAll(',', '');
        } else {
          return null;
        }
      } else {
        if (firstComma === lastComma && EU_THOUSANDS_DEC_RE.test(s)) {
          magnitude = s.replaceAll('.', '').replace(',', '.');
        } else {
          return null;
        }
      }
    } else if (firstComma !== -1) {
      const lastComma = s.lastIndexOf(',');
      if (firstComma === lastComma) {
        const afterLen = s.length - lastComma - 1;
        if (afterLen === 3 && US_THOUSANDS_INT_RE.test(s)) {
          magnitude = s.replace(',', '');
        } else if (PLAIN_DEC_COMMA_RE.test(s)) {
          const before = s.slice(0, lastComma);
          const after = s.slice(lastComma + 1);
          magnitude = (before ? stripLeadingZeros(before) : '0') + '.' + after;
        } else {
          return null;
        }
      } else if (US_THOUSANDS_INT_RE.test(s) || INDIAN_THOUSANDS_INT_RE.test(s)) {
        magnitude = s.replaceAll(',', '');
      } else if (US_THOUSANDS_COMMA_DEC_RE.test(s)) {
        magnitude = s.slice(0, lastComma).replaceAll(',', '') + '.' + s.slice(lastComma + 1);
      } else {
        return null;
      }
    } else if (firstDot !== -1) {
      if (firstDot === s.lastIndexOf('.')) {
        if (!PLAIN_DEC_DOT_RE.test(s)) return null;
        const before = s.slice(0, firstDot);
        const after = s.slice(firstDot + 1);
        magnitude = (before ? stripLeadingZeros(before) : '0') + '.' + after;
      } else if (EU_THOUSANDS_INT_RE.test(s)) {
        magnitude = s.replaceAll('.', '');
      } else {
        return null;
      }
    } else {
      if (!DIGITS_ONLY_RE.test(s)) return null;
      magnitude = stripLeadingZeros(s);
    }
  }

  if (magnitude === null) return null;
  if (isNegative && !ALL_ZEROS_NUM_RE.test(magnitude)) {
    return '-' + magnitude;
  }
  return magnitude;
}

export function parseCurrencyNumber(rawText: string): string | null {
  const s = normalizeNumberString(rawText);
  return s !== null ? roundNumericString(s, 2) : null;
}

export function hasExcessDecimals(normalizedNum: string, maxDecimals = 2): boolean {
  const dotIdx = normalizedNum.indexOf('.');
  return dotIdx !== -1 && (normalizedNum.length - dotIdx - 1) > maxDecimals;
}

export function summarizePrecisionLoss(proposals: readonly ValidationProposal[]): PrecisionLossSummary {
  let count = 0;
  let sample: { readonly oldValue: string; readonly newValue: string } | null = null;
  for (const p of proposals) {
    if (p.hasPrecisionLoss) {
      count++;
      if (!sample) sample = { oldValue: p.oldValue, newValue: p.newValue };
    }
  }
  return { count, sample };
}

function evaluateCurrencyCell(raw: string): {
  readonly iso3: string | null;
  readonly formatted: string;
  readonly hasPrecisionLoss: boolean;
} | null {
  const { iso3, remaining } = extractCurrency(raw);
  const normalized = normalizeNumberString(remaining);
  if (normalized === null) return null;
  return {
    iso3,
    formatted: roundNumericString(normalized, 2),
    hasPrecisionLoss: hasExcessDecimals(normalized, 2),
  };
}

class PrecisionLossAbort extends Error {
  readonly summary: PrecisionLossSummary;
  constructor(summary: PrecisionLossSummary) {
    super('Precision loss confirmation required');
    this.summary = summary;
  }
}

function formatNumberCell(val: string): string {
  const trimmed = val.trim();
  if (!trimmed) return val;
  const normalized = normalizeNumberString(trimmed);
  if (normalized === null || normalized === trimmed) return val;
  return normalized;
}

function formatIntegerCell(val: string): string {
  const trimmed = val.trim();
  if (!trimmed) return val;
  const normalized = normalizeNumberString(trimmed);
  if (normalized === null) return val;
  const formatted = normalized.includes('.') ? roundNumericString(normalized, 0) : normalized;
  return formatted === val ? val : formatted;
}

function resolveTargetCols(width: number, cols?: readonly number[]): number[] | null {
  if (!cols) return null;
  const seen = new Set<number>();
  const valid: number[] = [];
  for (const col of cols) {
    if (Number.isInteger(col) && col >= 0 && col < width && !seen.has(col)) {
      seen.add(col);
      valid.push(col);
    }
  }
  return valid;
}

const NON_ASCII_RE = /[^\u0000-\u007f]/;
const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
const LATIN_LIGATURE_RE = /[ßẞæÆœŒøØłŁđĐðÐþÞı]/g;
const LATIN_LIGATURE_MAP: Record<string, string> = {
  'ß': 'ss', 'ẞ': 'SS', 'æ': 'ae', 'Æ': 'AE', 'œ': 'oe', 'Œ': 'OE',
  'ø': 'o', 'Ø': 'O', 'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D',
  'ð': 'd', 'Ð': 'D', 'þ': 'th', 'Þ': 'TH', 'ı': 'i',
};

export function stripAccents(val: string): string {
  if (!val || !NON_ASCII_RE.test(val)) return val;
  return val
    .normalize('NFD')
    .replace(COMBINING_MARKS_RE, '')
    .replace(LATIN_LIGATURE_RE, ch => LATIN_LIGATURE_MAP[ch] || ch);
}

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
const H_SPACE_RUN_RE = /[^\S\r\n]+/g;
const LINE_EDGE_SPACE_RE = /^ | $/gm;

function cleanWhitespace(val: string): string {
  if (!val) return val;
  return val
    .replace(ZERO_WIDTH_RE, '')
    .replace(H_SPACE_RUN_RE, ' ')
    .replace(LINE_EDGE_SPACE_RE, '')
    .trim();
}

const NULL_TOKENS = new Set([
  'null', 'n/a', '#n/a', '#na', 'nan', '-nan', 'none', 'nil',
  'undefined', '<na>', 'n.a.', 'not available', '#value!', '#ref!', '#div/0!', '#name?'
]);

function normalizeNullLiteral(val: string): string {
  if (!val) return val;
  const trimmed = val.trim();
  return trimmed && NULL_TOKENS.has(trimmed.toLowerCase()) ? '' : val;
}

export const NON_VISUAL_ONLY_RE = /^[\s\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]+$/;

function cleanEmptyCell(val: string, preserveEmpty: boolean = preserveQuotedEmpty): string {
  if (preserveEmpty && val === QUOTED_EMPTY_CELL) return val;
  return val && NON_VISUAL_ONLY_RE.test(val) ? '' : val;
}

const TITLE_WORD_START_RE = /(?:^|[\s\-_/(['"])\p{L}/gu;

function toTitleCase(val: string): string {
  if (!val || isNumeric(val) || isIsoDate(val) || isUrl(val)) return val;
  return val.toLowerCase().replace(TITLE_WORD_START_RE, m => m.toUpperCase());
}

const BOOL_MAP = new Map<string, boolean>([
  ['true', true], ['yes', true], ['y', true], ['t', true], ['1', true],
  ['on', true], ['vrai', true], ['oui', true],
  ['✓', true], ['✔', true], ['☑', true], ['✅', true],
  ['false', false], ['no', false], ['n', false], ['f', false], ['0', false],
  ['off', false], ['faux', false], ['non', false],
  ['🗙', false], ['✗', false], ['✘', false], ['✕', false], ['✖', false], ['☐', false], ['❌', false],
]);
const WORD_BOOL_TOKENS = new Set([
  'true', 'false', 'yes', 'no', 'vrai', 'faux', 'oui', 'non',
  '✓', '✔', '☑', '✅', '🗙', '✗', '✘', '✕', '✖', '☐', '❌',
]);
const ALPHA_BOOL_TOKENS = new Set([
  'true', 'false', 'yes', 'no', 'y', 'n', 't', 'f', 'on', 'off', 'vrai', 'faux', 'oui', 'non',
  '✓', '✔', '☑', '✅', '🗙', '✗', '✘', '✕', '✖', '☐', '❌',
]);

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1) return false;
  const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function parseDateCandidate(rawVal: unknown): { p1: number; p2: number; year: number; raw: string } | null {
  if (rawVal == null) return null;
  const raw = String(rawVal).trim();
  const m = raw.match(/^(\d{1,2})[^0-9a-zA-Z]+(\d{1,2})[^0-9a-zA-Z]+(\d{4})$/);
  if (!m) return null;

  const p1 = parseInt(m[1], 10), p2 = parseInt(m[2], 10), year = parseInt(m[3], 10);
  if (p1 < 1 || p1 > 31 || p2 < 1 || p2 > 31 || year < 1 || (p1 > 12 && p2 > 12)) return null;
  if ((p1 > 12 && !isValidCalendarDate(year, p2, p1)) || (p2 > 12 && !isValidCalendarDate(year, p1, p2))) return null;
  return { p1, p2, year, raw };
}

function parseYearFirstDate(rawVal: unknown): { year: number; month: number; day: number; raw: string } | null {
  if (rawVal == null) return null;
  const raw = String(rawVal).trim();
  const m = raw.match(/^(\d{4})[^0-9a-zA-Z]+(\d{1,2})[^0-9a-zA-Z]+(\d{1,2})$/);
  if (!m) return null;

  const year = parseInt(m[1], 10), month = parseInt(m[2], 10), day = parseInt(m[3], 10);
  return isValidCalendarDate(year, month, day) ? { year, month, day, raw } : null;
}

const fmtIsoDate = (y: number, m: number, d: number) =>
  `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export class DataValidator {
  private static forEachCell(
    dataframe: Dataframe,
    fn: (val: string, x: number, y: number) => void,
    preserveEmpty: boolean = preserveQuotedEmpty,
    cols?: readonly number[]
  ): void {
    const rows = dataframe.data;
    const height = Math.min(dataframe.height, rows.length);
    const width = dataframe.width;
    const startY = dataframe.hasHeader ? 1 : 0;
    const targetCols = resolveTargetCols(width, cols);
    for (let y = startY; y < height; y++) {
      const row = rows[y];
      if (!row) continue;
      if (targetCols) {
        for (let i = 0; i < targetCols.length; i++) {
          const x = targetCols[i];
          const raw = row[x];
          if (raw && (!preserveEmpty || raw !== QUOTED_EMPTY_CELL)) fn(String(raw), x, y);
        }
      } else {
        const rowLen = Math.min(width, row.length);
        for (let x = 0; x < rowLen; x++) {
          const raw = row[x];
          if (raw && (!preserveEmpty || raw !== QUOTED_EMPTY_CELL)) fn(String(raw), x, y);
        }
      }
    }
  }

  static runRule(dataframe: Dataframe, ruleId: string, options?: ValidationOptions): ValidationRunResult {
    if (ruleId === 'headers') return { proposals: this.validateHeaders(dataframe) };
    if (ruleId === 'dates') return this.validateDates(dataframe, options);
    if (ruleId === 'currency_split') return { proposals: this.validateCurrencySplit(dataframe, options) };
    if (ruleId === 'currency_inline') return { proposals: this.validateCurrencyInline(dataframe, options) };
    if (ruleId === 'booleans') return { proposals: this.validateBooleans(dataframe, options) };
    if (ruleId === 'duplicate_rows') return { proposals: this.validateDuplicateRows(dataframe, options) };
    if (ruleId === 'empty_rows_cols') return { proposals: this.validateEmptyRowsCols(dataframe, options) };
    if (ruleId === 'text_commas') {
      const rep = options?.commaReplacement ?? commaReplacement;
      return { proposals: this.scanCells(dataframe, val => replaceTextCommas(val, rep), options) };
    }
    if (ruleId === 'clean_empty') {
      const preserveEmpty = options?.preserveQuotedEmpty ?? preserveQuotedEmpty;
      return { proposals: this.scanCells(dataframe, val => cleanEmptyCell(val, preserveEmpty), options) };
    }
    const rule = VALIDATION_RULE_MAP.get(ruleId);
    return { proposals: rule?.transform ? this.scanCells(dataframe, rule.transform, options) : [] };
  }

  static applyProposals(
    dataframe: Dataframe,
    ruleId: string,
    itemsList: ValidationProposal[],
    allItems: ValidationProposal[] = itemsList,
    currencySplitColMap: Map<number, number> = new Map()
  ): void {
    if (dataframe.lock || !itemsList?.length) return;
    if (ruleId === 'currency_split') {
      this.applyCurrencySplitProposals(dataframe, itemsList, allItems, currencySplitColMap);
    } else if (ruleId === 'duplicate_rows') {
      this.applyDuplicateRowProposals(dataframe, itemsList, allItems);
    } else if (ruleId === 'empty_rows_cols') {
      this.applyEmptyRowColProposals(dataframe, itemsList, allItems);
    } else {
      dataframe.applyChanges(itemsList.map(({ x, y, oldValue, newValue }) => ({ x, y, oldValue, newValue })));
    }
  }

  static executeMacro(
    dataframe: Dataframe,
    stepIds: readonly string[],
    options?: MacroExecutionOptions
  ): MacroExecutionResult {
    if (dataframe.lock || !stepIds?.length) return { totalChanges: 0, stepsApplied: 0 };
    let totalChanges = 0;
    let stepsApplied = 0;

    try {
      dataframe.runTransaction('Macro', () => {
        for (const ruleId of stepIds) {
          const { proposals } = this.runRule(dataframe, ruleId, options);
          if (proposals && proposals.length > 0) {
            if (options?.abortOnPrecisionLoss) {
              const loss = summarizePrecisionLoss(proposals);
              if (loss.count > 0) throw new PrecisionLossAbort(loss);
            }
            this.applyProposals(dataframe, ruleId, proposals, proposals, new Map());
            totalChanges += proposals.length;
            stepsApplied++;
          }
        }
      });
    } catch (err) {
      if (err instanceof PrecisionLossAbort) {
        return { totalChanges: 0, stepsApplied: 0, precisionLoss: err.summary };
      }
      throw err;
    }

    return { totalChanges, stepsApplied };
  }

  static validateBooleans(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    const preserveEmpty = options?.preserveQuotedEmpty ?? preserveQuotedEmpty;
    const [trueVal, falseVal] = resolveBooleanPair(options?.booleanFormat);
    const proposals: ValidationProposal[] = [];
    const rows = dataframe.data;
    const height = Math.min(dataframe.height, rows.length);
    const width = dataframe.width;
    const startY = dataframe.hasHeader ? 1 : 0;

    const targetCols = resolveTargetCols(width, options?.cols);
    const colIndices = targetCols ?? Array.from({ length: width }, (_, i) => i);

    for (const x of colIndices) {
      let nonEmpty = 0;
      let boolCount = 0;
      let alphaBoolCount = 0;

      for (let y = startY; y < height; y++) {
        const raw = rows[y]?.[x];
        if (!raw || (preserveEmpty && raw === QUOTED_EMPTY_CELL)) continue;
        const lower = String(raw).trim().toLowerCase();
        if (!lower) continue;
        nonEmpty++;
        if (BOOL_MAP.has(lower)) {
          boolCount++;
          if (ALPHA_BOOL_TOKENS.has(lower)) alphaBoolCount++;
        }
      }

      const isBoolCol = nonEmpty > 0 && boolCount === nonEmpty && (alphaBoolCount > 0 || nonEmpty >= 2);

      for (let y = startY; y < height; y++) {
        const raw = rows[y]?.[x];
        if (!raw || (preserveEmpty && raw === QUOTED_EMPTY_CELL)) continue;
        const str = String(raw);
        const lower = str.trim().toLowerCase();
        if (!lower) continue;

        const boolVal = BOOL_MAP.get(lower);
        if (boolVal === undefined) continue;
        const targetVal = boolVal ? trueVal : falseVal;
        if (targetVal === str) continue;

        if (isBoolCol || WORD_BOOL_TOKENS.has(lower)) {
          proposals.push({ x, y, oldValue: str, newValue: targetVal, status: 'pending' });
        }
      }
    }

    return proposals;
  }

  static validateDuplicateRows(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    const preserveEmpty = options?.preserveQuotedEmpty ?? preserveQuotedEmpty;
    const proposals: ValidationProposal[] = [];
    const rows = dataframe.data;
    const height = Math.min(dataframe.height, rows.length);
    const width = dataframe.width;
    const seen = new Map<string, number>();
    const startY = dataframe.hasHeader ? 1 : 0;

    for (let y = startY; y < height; y++) {
      const row = rows[y];
      if (!row) continue;
      let hasContent = false;
      let key = '';
      for (let x = 0; x < width; x++) {
        const v = String(row[x] ?? '');
        if (!hasContent && ((preserveEmpty && v === QUOTED_EMPTY_CELL) || v.trim() !== '')) hasContent = true;
        key = x === 0 ? v : `${key}\x1f${v}`;
      }
      if (!hasContent) continue;

      const firstY = seen.get(key);
      if (firstY !== undefined) {
        proposals.push({
          x: 0,
          y,
          oldValue: `Row ${y + 1}`,
          newValue: `Row ${firstY + 1}`,
          dupOfY: firstY,
          isRowDeletion: true,
          status: 'pending'
        });
      } else {
        seen.set(key, y);
      }
    }

    return proposals;
  }

  static applyDuplicateRowProposals(
    dataframe: Dataframe,
    items: ValidationProposal[],
    allItems: ValidationProposal[] = []
  ): void {
    if (dataframe.lock || !items?.length) return;
    const initialRows = dataframe.data;
    let uniqueYs = Array.from(new Set(items.map(it => it.y)))
      .filter(y => y >= 0 && y < dataframe.height)
      .sort((a, b) => a - b);

    if (uniqueYs.length >= dataframe.height) {
      uniqueYs = uniqueYs.slice(1);
    }
    if (uniqueYs.length === 0) return;

    const countLessThan = (target: number): number => {
      let lo = 0, hi = uniqueYs.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (uniqueYs[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };

    const snapshots = uniqueYs.map(y => ({ y, row: [...(initialRows[y] || [])] }));
    const savedCoords = allItems.map(it => ({
      item: it,
      oldY: it.y,
      oldDupOfY: it.dupOfY,
      newY: it.y - countLessThan(it.y),
      newDupOfY: it.dupOfY !== undefined ? it.dupOfY - countLessThan(it.dupOfY!) : undefined,
    }));

    const deletedSet = new Set(uniqueYs);

    const doFn = () => {
      const liveRows = dataframe.data;
      let writeIdx = 0;
      for (let readIdx = 0; readIdx < liveRows.length; readIdx++) {
        if (!deletedSet.has(readIdx)) liveRows[writeIdx++] = liveRows[readIdx];
      }
      liveRows.length = writeIdx;
      for (const c of savedCoords) {
        c.item.y = c.newY;
        if (c.newDupOfY !== undefined) c.item.dupOfY = c.newDupOfY;
      }
    };

    const undoFn = () => {
      const liveRows = dataframe.data;
      const oldLen = liveRows.length;
      const newLen = oldLen + snapshots.length;
      let readIdx = oldLen - 1;
      let snapIdx = snapshots.length - 1;
      liveRows.length = newLen;
      for (let writeIdx = newLen - 1; writeIdx >= 0; writeIdx--) {
        if (snapIdx >= 0 && snapshots[snapIdx].y === writeIdx) {
          liveRows[writeIdx] = [...snapshots[snapIdx--].row];
        } else {
          liveRows[writeIdx] = liveRows[readIdx--];
        }
      }
      for (const c of savedCoords) {
        c.item.y = c.oldY;
        if (c.oldDupOfY !== undefined) c.item.dupOfY = c.oldDupOfY;
      }
    };

    dataframe.record(doFn, undoFn);
  }

  static validateEmptyRowsCols(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    const preserveEmpty = options?.preserveQuotedEmpty ?? preserveQuotedEmpty;
    const rows = dataframe.data;
    const height = Math.min(dataframe.height, rows.length);
    const width = dataframe.width;
    const hasContent = (raw: unknown): boolean => {
      if (raw == null || raw === '') return false;
      const v = String(raw);
      return v === QUOTED_EMPTY_CELL ? preserveEmpty : v.trim() !== '';
    };

    const emptyCols: number[] = [];
    for (let x = 0; x < width; x++) {
      let colHasContent = false;
      for (let y = 0; y < height; y++) {
        if (hasContent(rows[y]?.[x])) {
          colHasContent = true;
          break;
        }
      }
      if (!colHasContent) emptyCols.push(x);
    }

    const emptyRows: number[] = [];
    for (let y = 0; y < height; y++) {
      const row = rows[y];
      let rowHasContent = false;
      if (row) {
        for (let x = 0; x < width; x++) {
          if (hasContent(row[x])) {
            rowHasContent = true;
            break;
          }
        }
      }
      if (!rowHasContent) emptyRows.push(y);
    }

    const removableCols = emptyCols.length >= width ? emptyCols.slice(1) : emptyCols;
    const removableRows = emptyRows.length >= height ? emptyRows.slice(1) : emptyRows;
    const proposals: ValidationProposal[] = [];

    for (const x of removableCols) {
      proposals.push({
        x,
        y: 0,
        oldValue: `Col ${x + 1}`,
        newValue: 'empty column',
        isColDeletion: true,
        status: 'pending',
      });
    }
    for (const y of removableRows) {
      proposals.push({
        x: 0,
        y,
        oldValue: `Row ${y + 1}`,
        newValue: 'empty row',
        isRowDeletion: true,
        status: 'pending',
      });
    }

    return proposals;
  }

  static applyEmptyRowColProposals(
    dataframe: Dataframe,
    items: ValidationProposal[],
    allItems: ValidationProposal[] = []
  ): void {
    if (dataframe.lock || !items?.length) return;
    const initialRows = dataframe.data;
    const initialHeight = dataframe.height;
    const initialWidth = dataframe.width;

    let uniqueXs = Array.from(new Set(items.filter(it => it.isColDeletion).map(it => it.x)))
      .filter(x => x >= 0 && x < initialWidth)
      .sort((a, b) => a - b);
    if (uniqueXs.length >= initialWidth) uniqueXs = uniqueXs.slice(1);

    let uniqueYs = Array.from(new Set(items.filter(it => it.isRowDeletion).map(it => it.y)))
      .filter(y => y >= 0 && y < initialHeight)
      .sort((a, b) => a - b);
    if (uniqueYs.length >= initialHeight) uniqueYs = uniqueYs.slice(1);

    if (uniqueXs.length === 0 && uniqueYs.length === 0) return;

    const countLessThan = (sorted: number[], target: number): number => {
      let lo = 0, hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sorted[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };

    const deletedRowSet = new Set(uniqueYs);
    const deletedColSet = new Set(uniqueXs);
    const rowSnapshots = uniqueYs.map(y => ({ y, row: [...(initialRows[y] || [])] }));
    const survivingRowYs: number[] = [];
    for (let y = 0; y < initialHeight; y++) {
      if (!deletedRowSet.has(y)) survivingRowYs.push(y);
    }
    const colSnapshots = uniqueXs.map(x => ({
      x,
      values: survivingRowYs.map(y => initialRows[y]?.[x] ?? ''),
    }));

    const savedCoords = allItems.map(it => ({
      item: it,
      oldX: it.x,
      oldY: it.y,
      newX: it.isColDeletion ? it.x - countLessThan(uniqueXs, it.x) : it.x,
      newY: it.isRowDeletion ? it.y - countLessThan(uniqueYs, it.y) : it.y,
    }));

    const doFn = () => {
      const liveRows = dataframe.data;
      if (deletedRowSet.size > 0) {
        let writeY = 0;
        for (let readY = 0; readY < liveRows.length; readY++) {
          if (!deletedRowSet.has(readY)) liveRows[writeY++] = liveRows[readY];
        }
        liveRows.length = writeY;
      }
      if (deletedColSet.size > 0) {
        for (let r = 0; r < liveRows.length; r++) {
          const row = liveRows[r];
          let writeX = 0;
          for (let readX = 0; readX < row.length; readX++) {
            if (!deletedColSet.has(readX)) row[writeX++] = row[readX];
          }
          row.length = writeX;
        }
      }
      for (const c of savedCoords) {
        c.item.x = c.newX;
        c.item.y = c.newY;
      }
    };

    const undoFn = () => {
      const liveRows = dataframe.data;
      if (colSnapshots.length > 0) {
        for (let r = 0; r < liveRows.length; r++) {
          const row = liveRows[r];
          const oldLen = row.length;
          const newLen = oldLen + colSnapshots.length;
          let readX = oldLen - 1;
          let snapIdx = colSnapshots.length - 1;
          row.length = newLen;
          for (let writeX = newLen - 1; writeX >= 0; writeX--) {
            if (snapIdx >= 0 && colSnapshots[snapIdx].x === writeX) {
              row[writeX] = colSnapshots[snapIdx--].values[r] ?? '';
            } else {
              row[writeX] = row[readX--];
            }
          }
        }
      }
      if (rowSnapshots.length > 0) {
        const oldLen = liveRows.length;
        const newLen = oldLen + rowSnapshots.length;
        let readY = oldLen - 1;
        let snapIdx = rowSnapshots.length - 1;
        liveRows.length = newLen;
        for (let writeY = newLen - 1; writeY >= 0; writeY--) {
          if (snapIdx >= 0 && rowSnapshots[snapIdx].y === writeY) {
            liveRows[writeY] = [...rowSnapshots[snapIdx--].row];
          } else {
            liveRows[writeY] = liveRows[readY--];
          }
        }
      }
      for (const c of savedCoords) {
        c.item.x = c.oldX;
        c.item.y = c.oldY;
      }
    };

    dataframe.record(doFn, undoFn);
  }

  static validateCurrencySplit(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    const preserveEmpty = options?.preserveQuotedEmpty ?? preserveQuotedEmpty;
    const proposals: ValidationProposal[] = [];
    this.forEachCell(dataframe, (raw, x, y) => {
      const parsed = evaluateCurrencyCell(raw);
      if (parsed && (parsed.formatted !== raw || parsed.iso3)) {
        proposals.push({
          x,
          y,
          oldValue: raw,
          newValue: parsed.formatted,
          iso3: parsed.iso3 || undefined,
          ...(parsed.hasPrecisionLoss ? { hasPrecisionLoss: true } : {}),
          status: 'pending',
        });
      }
    }, preserveEmpty, options?.cols);
    return proposals;
  }

  static validateCurrencyInline(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    const preserveEmpty = options?.preserveQuotedEmpty ?? preserveQuotedEmpty;
    const proposals: ValidationProposal[] = [];
    this.forEachCell(dataframe, (raw, x, y) => {
      const parsed = evaluateCurrencyCell(raw);
      if (!parsed) return;
      const newValue = parsed.iso3 ? `${parsed.formatted} ${parsed.iso3}` : parsed.formatted;
      if (newValue !== raw) {
        proposals.push({
          x,
          y,
          oldValue: raw,
          newValue,
          ...(parsed.hasPrecisionLoss ? { hasPrecisionLoss: true } : {}),
          status: 'pending',
        });
      }
    }, preserveEmpty, options?.cols);
    return proposals;
  }

  static applyCurrencySplitProposals(
    dataframe: Dataframe,
    items: ValidationProposal[],
    allItems: ValidationProposal[] = [],
    colMap: Map<number, number> = new Map()
  ): void {
    if (dataframe.lock || !items?.length) return;

    const byCol = new Map<number, ValidationProposal[]>();
    for (const item of items) {
      let list = byCol.get(item.x);
      if (!list) {
        list = [];
        byCol.set(item.x, list);
      }
      list.push(item);
    }

    const sortedCols = Array.from(byCol.keys()).sort((a, b) => b - a);
    const height = dataframe.height;
    const initialRows = dataframe.data;

    interface ColOp {
      x: number;
      insertCol: boolean;
      isoColIdx: number;
      isoCol: string[];
      cellEdits: { y: number; oldVal: string; newVal: string; oldIso?: string; newIso?: string }[];
    }

    const ops: ColOp[] = [];

    for (const x of sortedCols) {
      const colItems = byCol.get(x)!;
      const hasCurrency = colItems.some(it => Boolean(it.iso3));
      const existingIsoCol = colMap.get(x);
      const insertCol = hasCurrency && existingIsoCol === undefined;
      const isoColIdx = existingIsoCol ?? (x + 1);
      const isoCol = insertCol ? new Array<string>(height).fill('') : [];

      const cellEdits: ColOp['cellEdits'] = [];
      for (const item of colItems) {
        const y = item.y;
        const oldVal = initialRows[y]?.[x] ?? item.oldValue;
        const newVal = item.newValue;
        const newIso = item.iso3;

        if (insertCol && newIso) {
          isoCol[y] = newIso;
        }

        const oldIso = !insertCol && existingIsoCol !== undefined && newIso !== undefined
          ? (initialRows[y]?.[existingIsoCol] ?? '')
          : undefined;

        cellEdits.push({ y, oldVal, newVal, oldIso, newIso: !insertCol ? newIso : undefined });
      }

      if (insertCol && dataframe.hasHeader) {
        const headerBase = displayCellValue(initialRows[0]?.[x]).trim();
        isoCol[0] = headerBase ? `${headerBase}_currency` : 'currency';
      }

      ops.push({ x, insertCol, isoColIdx, isoCol, cellEdits });
    }

    const shiftRefs = (col: number, delta: number) => {
      for (const item of allItems) {
        if (item.x > col) item.x += delta;
      }
      const nextEntries: [number, number][] = [];
      for (const [k, v] of colMap.entries()) {
        if (delta < 0 && k === col) continue;
        nextEntries.push([k > col ? k + delta : k, v > col ? v + delta : v]);
      }
      if (delta > 0) nextEntries.push([col, col + 1]);
      colMap.clear();
      for (const [k, v] of nextEntries) colMap.set(k, v);
    };

    const doFn = () => {
      const liveRows = dataframe.data;
      const rowCount = Math.min(height, liveRows.length);
      for (const op of ops) {
        for (const edit of op.cellEdits) {
          if (liveRows[edit.y]) liveRows[edit.y][op.x] = edit.newVal;
          if (!op.insertCol && edit.newIso !== undefined && liveRows[edit.y]) {
            liveRows[edit.y][op.isoColIdx] = edit.newIso;
          }
        }
        if (op.insertCol) {
          for (let y = 0; y < rowCount; y++) {
            liveRows[y]?.splice(op.x + 1, 0, op.isoCol[y]);
          }
          shiftRefs(op.x, 1);
        }
      }
    };

    const undoFn = () => {
      const liveRows = dataframe.data;
      const rowCount = Math.min(height, liveRows.length);
      for (let i = ops.length - 1; i >= 0; i--) {
        const op = ops[i];
        if (op.insertCol) {
          for (let y = 0; y < rowCount; y++) {
            liveRows[y]?.splice(op.x + 1, 1);
          }
          shiftRefs(op.x, -1);
        }
        for (const edit of op.cellEdits) {
          if (liveRows[edit.y]) liveRows[edit.y][op.x] = edit.oldVal;
          if (!op.insertCol && edit.oldIso !== undefined && liveRows[edit.y]) {
            liveRows[edit.y][op.isoColIdx] = edit.oldIso;
          }
        }
      }
    };

    dataframe.record(doFn, undoFn);
  }

  static validateCurrencyColumn(
    dataframe: Dataframe,
    colIndex: number,
    options?: ValidationOptions
  ): CurrencyValidationResult {
    if (dataframe.lock || colIndex < 0 || colIndex >= dataframe.width || dataframe.height === 0) {
      return { changedCount: 0, formattedCount: 0, currencyCount: 0, insertedCol: false };
    }

    const preserveEmpty = options?.preserveQuotedEmpty ?? preserveQuotedEmpty;
    const initialRows = dataframe.data;
    const height = dataframe.height;
    const hasHeader = dataframe.hasHeader;
    const startY = hasHeader ? 1 : 0;
    const swapCol = new Array<string>(height);
    const isoCol = new Array<string>(height);

    let changedCount = 0;
    let formattedCount = 0;
    let currencyCount = 0;

    if (hasHeader) {
      swapCol[0] = initialRows[0]?.[colIndex] ?? '';
      isoCol[0] = '';
    }

    for (let y = startY; y < height; y++) {
      const raw = initialRows[y]?.[colIndex] ?? '';
      if (!raw || (preserveEmpty && raw === QUOTED_EMPTY_CELL)) {
        swapCol[y] = raw;
        isoCol[y] = '';
        continue;
      }

      const { iso3, remaining } = extractCurrency(raw);
      const formattedNum = parseCurrencyNumber(remaining);

      if (formattedNum !== null) {
        swapCol[y] = formattedNum;
        formattedCount++;
        if (iso3) {
          isoCol[y] = iso3;
          currencyCount++;
        } else {
          isoCol[y] = '';
        }
      } else {
        swapCol[y] = raw;
        isoCol[y] = '';
      }

      if (swapCol[y] !== raw) changedCount++;
    }

    const insertedCol = currencyCount > 0;
    if (!insertedCol && changedCount === 0) {
      return { changedCount: 0, formattedCount: 0, currencyCount: 0, insertedCol: false };
    }

    if (insertedCol && hasHeader) {
      const headerBase = displayCellValue(swapCol[0]).trim();
      isoCol[0] = headerBase ? `${headerBase}_currency` : 'currency';
    }

    let applied = false;
    const toggle = () => {
      const liveRows = dataframe.data;
      const rowCount = Math.min(height, liveRows.length);
      const insertNow = !applied;
      applied = insertNow;
      for (let y = 0; y < rowCount; y++) {
        const row = liveRows[y];
        const tmp = row[colIndex];
        row[colIndex] = swapCol[y];
        swapCol[y] = tmp;
        if (insertedCol) {
          if (insertNow) row.splice(colIndex + 1, 0, isoCol[y]);
          else row.splice(colIndex + 1, 1);
        }
      }
    };

    dataframe.record(toggle, toggle);
    return { changedCount, formattedCount, currencyCount, insertedCol };
  }

  static scanCells(
    dataframe: Dataframe,
    transform: (val: string) => string,
    options?: ValidationOptions
  ): ValidationProposal[] {
    const preserveEmpty = options?.preserveQuotedEmpty ?? preserveQuotedEmpty;
    const proposals: ValidationProposal[] = [];
    this.forEachCell(dataframe, (oldValue, x, y) => {
      const newValue = transform(oldValue);
      if (newValue !== oldValue) proposals.push({ x, y, oldValue, newValue, status: 'pending' });
    }, preserveEmpty, options?.cols);
    return proposals;
  }

  static validateHeaders(dataframe: Dataframe): ValidationProposal[] {
    if (!dataframe.hasHeader) return [];
    const proposals: ValidationProposal[] = [];
    const seen = new Set<string>();

    for (let x = 0; x < dataframe.width; x++) {
      const oldValue = dataframe.get(x, 0);
      let base = stripAccents(oldValue)
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
      if (!base) base = `col_${x + 1}`;
      else if (base.charCodeAt(0) >= 48 && base.charCodeAt(0) <= 57) base = `_${base}`;

      let candidate = base;
      let suffix = 1;
      while (seen.has(candidate)) candidate = `${base}_c${x + suffix++}`;
      seen.add(candidate);
      if (candidate !== oldValue) proposals.push({ x, y: 0, oldValue, newValue: candidate, status: 'pending' });
    }
    return proposals;
  }

  static validateDates(dataframe: Dataframe, options?: ValidationOptions): ValidationRunResult {
    const preserveEmpty = options?.preserveQuotedEmpty ?? preserveQuotedEmpty;
    const yfList: { x: number; y: number; year: number; month: number; day: number; raw: string }[] = [];
    const ylList: { x: number; y: number; p1: number; p2: number; year: number; raw: string }[] = [];
    let dayFirst = 0, monthFirst = 0;

    this.forEachCell(dataframe, (val, x, y) => {
      const yf = parseYearFirstDate(val);
      if (yf) {
        yfList.push({ x, y, ...yf });
        return;
      }
      const yl = parseDateCandidate(val);
      if (yl) {
        if (yl.p1 > 12) dayFirst++;
        else if (yl.p2 > 12) monthFirst++;
        ylList.push({ x, y, ...yl });
      }
    }, preserveEmpty, options?.cols);

    if (yfList.length === 0 && ylList.length === 0) return { proposals: [], reason: 'no_dates' };

    const proposals: ValidationProposal[] = [];
    for (const c of yfList) {
      const newValue = fmtIsoDate(c.year, c.month, c.day);
      if (c.raw !== newValue) proposals.push({ x: c.x, y: c.y, oldValue: c.raw, newValue, status: 'pending' });
    }

    let reason: 'coexistence' | 'ambiguous' | undefined;
    if (ylList.length > 0) {
      if (dayFirst > 0 && monthFirst > 0) {
        reason = 'coexistence';
      } else if (dayFirst === 0 && monthFirst === 0) {
        reason = 'ambiguous';
      } else {
        const isDayFirst = dayFirst > 0;
        for (const c of ylList) {
          const newValue = fmtIsoDate(c.year, isDayFirst ? c.p2 : c.p1, isDayFirst ? c.p1 : c.p2);
          if (c.raw !== newValue) proposals.push({ x: c.x, y: c.y, oldValue: c.raw, newValue, status: 'pending' });
        }
      }
    }

    return { proposals, reason };
  }
}
