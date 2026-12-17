/**
 * @file app/core/DataValidator.ts
 * Unified tabular data, header, calendar date, and currency column validator with declarative rule registry.
 * ZERO browser/DOM imports.
 */

import {
  Dataframe,
  type CellRange,
  roundNumericString,
  displayCellValue,
  QUOTED_EMPTY_CELL,
} from './Dataframe.ts';
import {
  COMMA_REPLACEMENTS,
  BOOLEAN_FORMATS,
  BOOLEAN_FORMAT_PAIRS,
  CURRENCY_SYMBOL_ENTRIES,
  CURRENCY_ALPHA_ENTRIES,
  CURRENCY_SYMBOL_ALT,
  CURRENCY_ALPHA_ALT,
  WORD_BOOL_TOKENS,
  DEFAULT_MACROS,
  type MacroDefinition,
  VALIDATION_RULE_DEFS,
  type ValidationRuleMeta,
  formatRuleLabel,
  formatRuleDescription,
  isNumeric,
  isIsoDate,
  isUrl,
  isFormulaTrigger,
  isValidCalendarDate,
  formatYmd,
} from './catalog.ts';

export {
  COMMA_REPLACEMENTS,
  BOOLEAN_FORMATS,
  DEFAULT_MACROS,
  formatRuleLabel,
  formatRuleDescription,
};
export type { MacroDefinition };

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

export interface NumberParseOptions {
  readonly commaDecimal?: boolean;
}

export interface ValidationOptions {
  readonly commaReplacement?: string;
  readonly booleanFormat?: string;
  readonly preserveQuotedEmpty?: boolean;
  readonly delimiter?: string;
  readonly commaDecimal?: boolean;
  readonly cols?: readonly number[];
  readonly range?: CellRange;
}

export interface MacroExecutionOptions extends ValidationOptions {
  readonly abortOnPrecisionLoss?: boolean;
}

export interface MacroExecutionResult {
  readonly totalChanges: number;
  readonly stepsApplied: number;
  readonly precisionLoss?: PrecisionLossSummary;
}

export interface ValidationRule extends ValidationRuleMeta {
  readonly transform?: (val: string, options?: ValidationOptions) => string;
}

function resolveBooleanPair(format?: string): readonly [string, string] {
  const key = format ?? 'true/false';
  return BOOLEAN_FORMAT_PAIRS[key] ?? BOOLEAN_FORMAT_PAIRS['true/false'];
}

const TEXT_COMMA_RE = /([^\S\r\n]*),([^\S\r\n]*)/g;
const LINE_RETURN_RE = /\r\n|[\r\n]/g;
const DELETION_RULE_IDS: ReadonlySet<string> = new Set([
  'duplicate_rows',
  'empty_rows_cols',
  'comment_rows_hash',
  'comment_rows_slash',
]);

function replaceTextCommas(val: string, rep = '-'): string {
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

const RULE_TRANSFORMS: Readonly<Record<string, (val: string, options?: ValidationOptions) => string>> = {
  null_literals: val => normalizeNullLiteral(val),
  neutralize_formulas: val => isFormulaTrigger(val) ? `'${val}` : val,
  clean_empty: (val, opts) => cleanEmptyCell(val, Boolean(opts?.preserveQuotedEmpty)),
  trim_whitespace: val => cleanWhitespace(val),
  strip_accents: val => stripAccents(val),
  line_returns: val => (!isNumeric(val) && (val.includes('\n') || val.includes('\r'))) ? val.replace(LINE_RETURN_RE, '|') : val,
  double_quotes: val => (!isNumeric(val) && val.includes('"')) ? val.replaceAll('"', "'") : val,
  text_commas: (val, opts) => replaceTextCommas(val, opts?.commaReplacement || '-'),
  lowercase: val => (!isNumeric(val) && !isIsoDate(val) && !isUrl(val)) ? val.toLowerCase() : val,
  uppercase: val => (!isNumeric(val) && !isIsoDate(val) && !isUrl(val)) ? val.toUpperCase() : val,
  titlecase: val => toTitleCase(val),
};

export const VALIDATION_RULES: readonly ValidationRule[] = VALIDATION_RULE_DEFS.map(def =>
  RULE_TRANSFORMS[def.id] ? { ...def, transform: RULE_TRANSFORMS[def.id] } : { ...def }
);

export const VALIDATION_RULE_MAP: ReadonlyMap<string, ValidationRule> = new Map(
  VALIDATION_RULES.map(r => [r.id, r])
);

// --- High-Performance Currency Token Registry & Compiled Matchers ---

const CURRENCY_LOOKUP = new Map<string, string>();
for (const [tok, iso] of CURRENCY_SYMBOL_ENTRIES) CURRENCY_LOOKUP.set(tok.toLowerCase(), iso);
for (const [tok, iso] of CURRENCY_ALPHA_ENTRIES) CURRENCY_LOOKUP.set(tok.toLowerCase(), iso);

const GENERIC_SYMBOLS = new Set(['$', '¥', '￥']);
// ISO-4217 currencies with 0 minor units: never default to 3-decimal comma interpretation without explicit evidence
const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'VND', 'CLP']);

// Lookbehind-free anchored prefix/suffix regexes for V8 fast-path execution
const PREFIX_RE = new RegExp(`^([+-]?\\s*)(?:(${CURRENCY_SYMBOL_ALT})|(${CURRENCY_ALPHA_ALT})(?![a-zA-Z]))\\s*`, 'i');
const SUFFIX_RE = new RegExp(`(?:\\s*(${CURRENCY_SYMBOL_ALT})|(^|[^a-zA-Z])(${CURRENCY_ALPHA_ALT}))(\\s*[+-]?)$`, 'i');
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
const SINGLE_AMBIGUOUS_DOT_RE = /^[1-9]\d{0,2}\.\d{3}$/;
const DIGITS_ONLY_RE = /^\d+$/;
const PLAIN_DEC_DOT_RE = /^\d*\.\d+$/;
const PLAIN_DEC_COMMA_RE = /^\d*,\d+$/;

type NumberEvidenceKind =
  | 'comma_decimal'
  | 'comma_thousands'
  | 'dot_decimal'
  | 'ambiguous_comma'
  | 'neutral';

interface ParsedNumberInfo {
  readonly normalized: string;
  readonly kind: NumberEvidenceKind;
}

interface DetailedCurrencyExtractResult extends CurrencyExtractResult {
  readonly kind?: NumberEvidenceKind;
}

interface LocaleEvidence {
  commaDecimal: number;
  commaThousands: number;
  dotDecimal: number;
}

interface ColumnLocaleStats {
  readonly total: LocaleEvidence;
  readonly byCurrency: Map<string, LocaleEvidence>;
  readonly distinctCurrencies: Set<string>;
}

function createLocaleEvidence(): LocaleEvidence {
  return { commaDecimal: 0, commaThousands: 0, dotDecimal: 0 };
}

function recordEvidenceKind(ev: LocaleEvidence, kind: NumberEvidenceKind): void {
  if (kind === 'comma_decimal') ev.commaDecimal++;
  else if (kind === 'comma_thousands') ev.commaThousands++;
  else if (kind === 'dot_decimal') ev.dotDecimal++;
}

function isMixedEvidence(ev: LocaleEvidence): boolean {
  return ev.commaDecimal > 0 && ev.commaThousands > 0;
}

function resolveEvidence(ev: LocaleEvidence): boolean | null {
  if (ev.commaDecimal > 0 && ev.commaThousands === 0) return true;
  if (ev.commaThousands > 0 && ev.commaDecimal === 0) return false;
  if (ev.commaDecimal === 0 && ev.commaThousands === 0 && ev.dotDecimal > 0) return false;
  return null;
}

function stripLeadingZeros(digits: string): string {
  let i = 0;
  const last = digits.length - 1;
  while (i < last && digits.charCodeAt(i) === 48) i++;
  return i === 0 ? digits : digits.slice(i);
}

export interface CurrencyExtractResult {
  readonly iso3: string | null;
  readonly remaining: string;
  readonly normalized?: string;
}

function extractCurrencyDetailed(rawVal: unknown, commaDecimal = false): DetailedCurrencyExtractResult {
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
  if (iso3 !== null) {
    const parsed = parseNumberDetailed(s, commaDecimal);
    if (parsed === null) return { iso3: null, remaining: trimmed };
    return { iso3, remaining: s, normalized: parsed.normalized, kind: parsed.kind };
  }

  return { iso3, remaining: s };
}

export function extractCurrency(rawVal: unknown, options?: NumberParseOptions): CurrencyExtractResult {
  const res = extractCurrencyDetailed(rawVal, Boolean(options?.commaDecimal));
  return res.normalized !== undefined
    ? { iso3: res.iso3, remaining: res.remaining, normalized: res.normalized }
    : { iso3: res.iso3, remaining: res.remaining };
}

function parseNumberDetailed(rawText: string, commaDecimal = false): ParsedNumberInfo | null {
  if (typeof rawText !== 'string' || !rawText) return null;
  let s = rawText.trim();
  if (!s) return null;
  if (s.includes('\u2212')) s = s.replace(UNICODE_MINUS_RE, '-');

  // Fast path for already-canonical decimal numbers (e.g. "42", "-123.45", "0.5")
  if (CANONICAL_NUM_RE.test(s)) {
    const normalized = (s.charCodeAt(0) === 45 && ALL_ZEROS_NUM_RE.test(s.slice(1)))
      ? s.slice(1)
      : s;
    const dotIdx = normalized.indexOf('.');
    let kind: NumberEvidenceKind = 'neutral';
    if (dotIdx !== -1) {
      const unsigned = normalized.charCodeAt(0) === 45 ? normalized.slice(1) : normalized;
      kind = SINGLE_AMBIGUOUS_DOT_RE.test(unsigned) ? 'neutral' : 'dot_decimal';
    }
    return { normalized, kind };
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
  let kind: NumberEvidenceKind = 'neutral';

  if (hasSpace || hasApos) {
    if (hasSpace && hasApos) return null;
    const intRe = hasSpace ? SPACE_THOUSANDS_INT_RE : APOS_THOUSANDS_INT_RE;
    const stripSepRe = hasSpace ? SPACE_GROUP_SEP_GLOBAL_RE : APOS_GROUP_SEP_GLOBAL_RE;

    if (swissSep !== null) {
      if (!intRe.test(s)) return null;
      magnitude = s.replace(stripSepRe, '') + '.00';
      kind = swissSep === ',' ? 'comma_decimal' : 'dot_decimal';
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
        kind = s[decIdx] === ',' ? 'comma_decimal' : 'dot_decimal';
      } else {
        if (!intRe.test(s)) return null;
        magnitude = s.replace(stripSepRe, '');
      }
    }
  } else if (swissSep !== null) {
    if (DIGITS_ONLY_RE.test(s)) {
      magnitude = stripLeadingZeros(s) + '.00';
      kind = swissSep === ',' ? 'comma_decimal' : 'dot_decimal';
    } else if (swissSep === '.' && (US_THOUSANDS_INT_RE.test(s) || INDIAN_THOUSANDS_INT_RE.test(s))) {
      magnitude = s.replaceAll(',', '') + '.00';
      kind = 'comma_thousands';
    } else if (swissSep === ',' && EU_THOUSANDS_INT_RE.test(s)) {
      magnitude = s.replaceAll('.', '') + '.00';
      kind = 'comma_decimal';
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
          kind = 'comma_thousands';
        } else {
          return null;
        }
      } else {
        if (firstComma === lastComma && EU_THOUSANDS_DEC_RE.test(s)) {
          magnitude = s.replaceAll('.', '').replace(',', '.');
          kind = 'comma_decimal';
        } else {
          return null;
        }
      }
    } else if (firstComma !== -1) {
      const lastComma = s.lastIndexOf(',');
      if (firstComma === lastComma) {
        const afterLen = s.length - lastComma - 1;
        if (afterLen === 3 && US_THOUSANDS_INT_RE.test(s)) {
          kind = 'ambiguous_comma';
          magnitude = commaDecimal ? s.replace(',', '.') : s.replace(',', '');
        } else if (PLAIN_DEC_COMMA_RE.test(s)) {
          const before = s.slice(0, lastComma);
          const after = s.slice(lastComma + 1);
          magnitude = (before ? stripLeadingZeros(before) : '0') + '.' + after;
          kind = 'comma_decimal';
        } else {
          return null;
        }
      } else if (US_THOUSANDS_INT_RE.test(s) || INDIAN_THOUSANDS_INT_RE.test(s)) {
        magnitude = s.replaceAll(',', '');
        kind = 'comma_thousands';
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
        kind = SINGLE_AMBIGUOUS_DOT_RE.test(s) ? 'neutral' : 'dot_decimal';
      } else if (EU_THOUSANDS_INT_RE.test(s)) {
        magnitude = s.replaceAll('.', '');
        kind = 'comma_decimal';
      } else {
        return null;
      }
    } else {
      if (!DIGITS_ONLY_RE.test(s)) return null;
      magnitude = stripLeadingZeros(s);
    }
  }

  if (magnitude === null) return null;
  const normalized = (isNegative && !ALL_ZEROS_NUM_RE.test(magnitude))
    ? '-' + magnitude
    : magnitude;
  return { normalized, kind };
}

export function normalizeNumberString(rawText: string, options?: NumberParseOptions): string | null {
  const parsed = parseNumberDetailed(rawText, Boolean(options?.commaDecimal));
  return parsed ? parsed.normalized : null;
}

export function parseCurrencyNumber(rawText: string, options?: NumberParseOptions): string | null {
  const s = normalizeNumberString(rawText, options);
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

function classifyCellEvidence(raw: string, isCurrencyRule: boolean): { readonly kind: NumberEvidenceKind; readonly iso3: string | null } | null {
  // Fast O(1) guard: cells without ',' or '.' never contribute comma/dot decimal or thousands evidence
  if (raw.indexOf(',') === -1 && raw.indexOf('.') === -1) {
    if (!isCurrencyRule) return null;
    // Still track distinct currencies (e.g. "$50", "€100") so multi-currency columns are detected accurately
    const c = extractCurrencyDetailed(raw);
    return c.iso3 !== null ? { kind: 'neutral', iso3: c.iso3 } : null;
  }
  if (isCurrencyRule) {
    const ext = extractCurrencyDetailed(raw);
    if (ext.kind !== undefined) return { kind: ext.kind, iso3: ext.iso3 };
    const parsed = parseNumberDetailed(ext.remaining);
    return parsed ? { kind: parsed.kind, iso3: null } : null;
  }
  const parsed = parseNumberDetailed(raw);
  return parsed ? { kind: parsed.kind, iso3: null } : null;
}

function scanColumnLocaleStats(
  dataframe: Dataframe,
  col: number,
  yStart: number,
  yEnd: number,
  preserveEmpty: boolean,
  isCurrencyRule: boolean
): ColumnLocaleStats {
  const total = createLocaleEvidence();
  const byCurrency = new Map<string, LocaleEvidence>();
  const distinctCurrencies = new Set<string>();
  const rows = dataframe.data;

  for (let y = yStart; y < yEnd; y++) {
    const raw = rows[y]?.[col];
    if (!raw || (preserveEmpty && raw === QUOTED_EMPTY_CELL)) continue;
    const str = String(raw);
    const info = classifyCellEvidence(str, isCurrencyRule);
    if (!info) continue;
    recordEvidenceKind(total, info.kind);
    if (isCurrencyRule && info.iso3 !== null) {
      distinctCurrencies.add(info.iso3);
      let currEv = byCurrency.get(info.iso3);
      if (!currEv) {
        currEv = createLocaleEvidence();
        byCurrency.set(info.iso3, currEv);
      }
      recordEvidenceKind(currEv, info.kind);
    } else if (!isCurrencyRule && isMixedEvidence(total)) {
      // Non-currency column is guaranteed mixed once both comma_decimal and comma_thousands appear
      break;
    }
  }

  return { total, byCurrency, distinctCurrencies };
}

class NumericLocaleContext {
  private readonly dataframe: Dataframe;
  private readonly isCurrencyRule: boolean;
  private readonly preserveEmpty: boolean;
  private readonly delimiter?: string;
  private readonly explicitCommaDecimal?: boolean;
  private readonly fullStartY: number;
  private readonly fullEndY: number;
  private readonly sliceStartY: number | null;
  private readonly sliceEndY: number | null;
  private readonly scopedCols: readonly number[] | null;
  private readonly sliceCache = new Map<number, ColumnLocaleStats>();
  private readonly colCache = new Map<number, ColumnLocaleStats>();
  private scopedEvidence: LocaleEvidence | null = null;
  private sheetEvidence: LocaleEvidence | null = null;

  constructor(dataframe: Dataframe, isCurrencyRule: boolean, options?: ValidationOptions) {
    this.dataframe = dataframe;
    this.isCurrencyRule = isCurrencyRule;
    this.preserveEmpty = Boolean(options?.preserveQuotedEmpty);
    this.delimiter = options?.delimiter;
    this.explicitCommaDecimal = options?.commaDecimal;
    const height = Math.min(dataframe.height, dataframe.data.length);
    const width = dataframe.width;
    this.fullStartY = dataframe.hasHeader ? 1 : 0;
    this.fullEndY = height;

    const bounds = resolveRangeBounds(width, height, options?.range);
    if (bounds) {
      if (bounds.ymin > this.fullStartY || bounds.ymax + 1 < this.fullEndY) {
        this.sliceStartY = bounds.ymin;
        this.sliceEndY = bounds.ymax + 1;
      } else {
        this.sliceStartY = null;
        this.sliceEndY = null;
      }
      const rangeColCount = bounds.xmax - bounds.xmin + 1;
      this.scopedCols = rangeColCount > 1 && rangeColCount < width
        ? Array.from({ length: rangeColCount }, (_, i) => bounds.xmin + i)
        : null;
    } else {
      this.sliceStartY = null;
      this.sliceEndY = null;
      const targetCols = resolveTargetCols(width, options?.cols);
      this.scopedCols = targetCols && targetCols.length > 1 && targetCols.length < width
        ? targetCols
        : null;
    }
  }

  private getSliceStats(col: number): ColumnLocaleStats | null {
    if (this.sliceStartY === null || this.sliceEndY === null) return null;
    let stats = this.sliceCache.get(col);
    if (!stats) {
      stats = scanColumnLocaleStats(
        this.dataframe,
        col,
        this.sliceStartY,
        this.sliceEndY,
        this.preserveEmpty,
        this.isCurrencyRule
      );
      this.sliceCache.set(col, stats);
    }
    return stats;
  }

  private getColStats(col: number): ColumnLocaleStats {
    let stats = this.colCache.get(col);
    if (!stats) {
      stats = scanColumnLocaleStats(
        this.dataframe,
        col,
        this.fullStartY,
        this.fullEndY,
        this.preserveEmpty,
        this.isCurrencyRule
      );
      this.colCache.set(col, stats);
    }
    return stats;
  }

  private scanColumnsEvidence(cols: readonly number[] | null, yStart: number, yEnd: number): LocaleEvidence {
    const ev = createLocaleEvidence();
    const rows = this.dataframe.data;
    const width = this.dataframe.width;
    for (let y = yStart; y < yEnd; y++) {
      const row = rows[y];
      if (!row) continue;
      if (cols) {
        for (let i = 0; i < cols.length; i++) {
          const x = cols[i];
          const raw = row[x];
          if (!raw || (this.preserveEmpty && raw === QUOTED_EMPTY_CELL)) continue;
          const str = String(raw);
          if (str.indexOf(',') === -1 && str.indexOf('.') === -1) continue;
          const info = classifyCellEvidence(str, true);
          if (info) recordEvidenceKind(ev, info.kind);
          if (isMixedEvidence(ev)) return ev;
        }
      } else {
        const rowLen = Math.min(width, row.length);
        for (let x = 0; x < rowLen; x++) {
          const raw = row[x];
          if (!raw || (this.preserveEmpty && raw === QUOTED_EMPTY_CELL)) continue;
          const str = String(raw);
          if (str.indexOf(',') === -1 && str.indexOf('.') === -1) continue;
          const info = classifyCellEvidence(str, true);
          if (info) recordEvidenceKind(ev, info.kind);
          if (isMixedEvidence(ev)) return ev;
        }
      }
    }
    return ev;
  }

  private getScopedEvidence(): LocaleEvidence | null {
    if (!this.scopedCols) return null;
    if (!this.scopedEvidence) {
      const yStart = this.sliceStartY ?? this.fullStartY;
      const yEnd = this.sliceEndY ?? this.fullEndY;
      this.scopedEvidence = this.scanColumnsEvidence(this.scopedCols, yStart, yEnd);
    }
    return this.scopedEvidence;
  }

  private getSheetEvidence(): LocaleEvidence {
    if (!this.sheetEvidence) {
      this.sheetEvidence = this.scanColumnsEvidence(null, this.fullStartY, this.fullEndY);
    }
    return this.sheetEvidence;
  }

  private resolveCrossColumnEvidence(ev: LocaleEvidence): boolean | null {
    // Strict cross-column rule: plain dot_decimal alone (e.g. already-formatted 19.99) does not override ';' delimiter
    if (ev.commaDecimal > 0 && ev.commaThousands === 0 && ev.dotDecimal === 0) return true;
    if (ev.commaThousands > 0 && ev.commaDecimal === 0) return false;
    return null;
  }

  resolveCommaDecimal(col: number, iso3: string | null = null): boolean {
    // Tier 0: Explicit programmatic override
    if (this.explicitCommaDecimal !== undefined) return this.explicitCommaDecimal;

    const sliceStats = this.getSliceStats(col);

    // Tier 1 (currency rules): per-currency evidence in selection slice, then full column
    if (this.isCurrencyRule && iso3 !== null) {
      if (sliceStats) {
        const sliceCurrEv = sliceStats.byCurrency.get(iso3);
        if (sliceCurrEv) {
          if (isMixedEvidence(sliceCurrEv)) return false;
          const res = resolveEvidence(sliceCurrEv);
          if (res !== null) return res;
        }
      }
      const colStats = this.getColStats(col);
      const colCurrEv = colStats.byCurrency.get(iso3);
      if (colCurrEv) {
        if (isMixedEvidence(colCurrEv)) return false;
        const res = resolveEvidence(colCurrEv);
        if (res !== null) return res;
      }

      // Zero-decimal currencies (JPY, KRW, VND, CLP) with no explicit comma-decimal evidence stay thousands
      if (ZERO_DECIMAL_CURRENCIES.has(iso3)) return false;

      // Multi-currency column: avoid bleeding another currency's locale into iso3
      const isMultiCurrency = colStats.distinctCurrencies.size > 1 || (sliceStats ? sliceStats.distinctCurrencies.size > 1 : false);
      if (isMultiCurrency) {
        if (isMixedEvidence(colStats.total)) return false;
        return this.delimiter === ';';
      }
    }

    // Tier 2a: Selection slice evidence for column x (isolates clean sub-ranges inside mixed columns)
    if (sliceStats) {
      if (isMixedEvidence(sliceStats.total)) return false;
      const sliceRes = resolveEvidence(sliceStats.total);
      if (sliceRes !== null) return sliceRes;
    }

    // Tier 2b: Full column x evidence (lazily computed only if selection slice didn't resolve)
    const colStats = this.getColStats(col);
    if (isMixedEvidence(colStats.total)) return false;
    const colRes = resolveEvidence(colStats.total);
    if (colRes !== null) return colRes;

    // Tier 3a: Multi-column selection sibling evidence (when user selected a subset of columns)
    const scopedEv = this.getScopedEvidence();
    if (scopedEv) {
      const scopedRes = this.resolveCrossColumnEvidence(scopedEv);
      if (scopedRes !== null) return scopedRes;
    }

    // Tier 3b: Sheet-wide evidence (includes currency columns so e.g. '19,99 €' informs sibling '1,085')
    const sheetRes = this.resolveCrossColumnEvidence(this.getSheetEvidence());
    if (sheetRes !== null) return sheetRes;

    // Tier 4: CSV source delimiter signal
    if (this.delimiter === ';') return true;

    // Tier 5: Default (US/UK thousands separator)
    return false;
  }
}

class PrecisionLossAbort extends Error {
  readonly summary: PrecisionLossSummary;
  constructor(summary: PrecisionLossSummary) {
    super('Precision loss confirmation required');
    this.summary = summary;
  }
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

function resolveRangeBounds(
  width: number,
  height: number,
  range?: CellRange
): { xmin: number; xmax: number; ymin: number; ymax: number } | null {
  if (!range) return null;
  return {
    xmin: Math.max(0, Math.min(range.xmin, range.xmax)),
    xmax: Math.min(width - 1, Math.max(range.xmin, range.xmax)),
    ymin: Math.max(0, Math.min(range.ymin, range.ymax)),
    ymax: Math.min(height - 1, Math.max(range.ymin, range.ymax)),
  };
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
  'null', 'n/a', '#n/a', '#na', 'nan', '-nan', 'nat', 'none', 'nil',
  'undefined', '<na>', 'n.a.', 'not available',
  '#value!', '#ref!', '#div/0!', '#name?', '#num!', '#null!'
]);

function normalizeNullLiteral(val: string): string {
  if (!val) return val;
  const trimmed = val.trim();
  if (!trimmed) return val;
  return (trimmed === '\\N' || NULL_TOKENS.has(trimmed.toLowerCase())) ? '' : val;
}

export const NON_VISUAL_ONLY_RE = /^[\s\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]+$/;

function cleanEmptyCell(val: string, preserveEmpty = false): string {
  if (preserveEmpty && val === QUOTED_EMPTY_CELL) return val;
  return val && NON_VISUAL_ONLY_RE.test(val) ? '' : val;
}

const TITLE_WORD_START_RE = /(?:^|[\s\-_/("]|(?<!\p{L})')\p{L}/gu;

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
const ALPHA_BOOL_TOKENS = new Set([
  ...WORD_BOOL_TOKENS,
  'y', 'n', 't', 'f', 'on', 'off',
]);

function parseDateCandidate(rawVal: unknown): { p1: number; p2: number; year: number; raw: string } | null {
  if (rawVal == null) return null;
  const raw = String(rawVal);
  const m = raw.trim().match(/^(\d{1,2})[^0-9a-zA-Z]+(\d{1,2})[^0-9a-zA-Z]+(\d{4})$/);
  if (!m) return null;

  const p1 = parseInt(m[1], 10), p2 = parseInt(m[2], 10), year = parseInt(m[3], 10);
  if (p1 < 1 || p1 > 31 || p2 < 1 || p2 > 31 || year < 1 || (p1 > 12 && p2 > 12)) return null;
  if ((p1 > 12 && !isValidCalendarDate(year, p2, p1)) || (p2 > 12 && !isValidCalendarDate(year, p1, p2))) return null;
  return { p1, p2, year, raw };
}

function parseYearFirstDate(rawVal: unknown): { year: number; month: number; day: number; raw: string } | null {
  if (rawVal == null) return null;
  const raw = String(rawVal);
  const m = raw.trim().match(/^(\d{4})[^0-9a-zA-Z]+(\d{1,2})[^0-9a-zA-Z]+(\d{1,2})$/);
  if (!m) return null;

  const year = parseInt(m[1], 10), month = parseInt(m[2], 10), day = parseInt(m[3], 10);
  return isValidCalendarDate(year, month, day) ? { year, month, day, raw } : null;
}

export class DataValidator {
  private static forEachCell(
    dataframe: Dataframe,
    fn: (val: string, x: number, y: number) => void,
    preserveEmpty = false,
    cols?: readonly number[],
    range?: CellRange
  ): void {
    const rows = dataframe.data;
    const height = Math.min(dataframe.height, rows.length);
    const width = dataframe.width;
    const bounds = resolveRangeBounds(width, height, range);
    if (bounds) {
      for (let y = bounds.ymin; y <= bounds.ymax; y++) {
        const row = rows[y];
        if (!row) continue;
        const rowMax = Math.min(bounds.xmax, row.length - 1);
        for (let x = bounds.xmin; x <= rowMax; x++) {
          const raw = row[x];
          if (raw && (!preserveEmpty || raw !== QUOTED_EMPTY_CELL)) fn(String(raw), x, y);
        }
      }
      return;
    }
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
    if (ruleId === 'numbers') return { proposals: this.validateNumbers(dataframe, options) };
    if (ruleId === 'integers') return { proposals: this.validateIntegers(dataframe, options) };
    if (ruleId === 'currency_split') return { proposals: this.validateCurrencySplit(dataframe, options) };
    if (ruleId === 'currency_inline') return { proposals: this.validateCurrencyInline(dataframe, options) };
    if (ruleId === 'booleans') return { proposals: this.validateBooleans(dataframe, options) };
    if (ruleId === 'duplicate_rows') return { proposals: this.validateDuplicateRows(dataframe, options) };
    if (ruleId === 'empty_rows_cols') return { proposals: this.validateEmptyRowsCols(dataframe, options) };
    if (ruleId === 'comment_rows_hash') return { proposals: this.validateCommentRows(dataframe, '#') };
    if (ruleId === 'comment_rows_slash') return { proposals: this.validateCommentRows(dataframe, '//') };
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
    } else if (DELETION_RULE_IDS.has(ruleId)) {
      this.applyDeletionProposals(dataframe, itemsList, allItems);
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
    const preserveEmpty = Boolean(options?.preserveQuotedEmpty);
    const [trueVal, falseVal] = resolveBooleanPair(options?.booleanFormat);
    const proposals: ValidationProposal[] = [];
    const rows = dataframe.data;
    const height = Math.min(dataframe.height, rows.length);
    const width = dataframe.width;
    const bounds = resolveRangeBounds(width, height, options?.range);
    const startY = bounds ? bounds.ymin : (dataframe.hasHeader ? 1 : 0);
    const endY = bounds ? bounds.ymax + 1 : height;

    const targetCols = bounds
      ? (bounds.xmin <= bounds.xmax ? Array.from({ length: bounds.xmax - bounds.xmin + 1 }, (_, i) => bounds.xmin + i) : [])
      : resolveTargetCols(width, options?.cols);
    const colIndices = targetCols ?? Array.from({ length: width }, (_, i) => i);
    const isSingleCellRange = Boolean(bounds && bounds.xmin === bounds.xmax && bounds.ymin === bounds.ymax);

    for (const x of colIndices) {
      let nonEmpty = 0;
      let boolCount = 0;
      let alphaBoolCount = 0;

      for (let y = startY; y < endY; y++) {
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

      const isBoolCol = nonEmpty > 0 && boolCount === nonEmpty && (alphaBoolCount > 0 || nonEmpty >= 2 || isSingleCellRange);

      for (let y = startY; y < endY; y++) {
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
    const preserveEmpty = Boolean(options?.preserveQuotedEmpty);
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

  static validateEmptyRowsCols(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    const preserveEmpty = Boolean(options?.preserveQuotedEmpty);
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

  static applyDeletionProposals(
    dataframe: Dataframe,
    items: ValidationProposal[],
    allItems: ValidationProposal[] = []
  ): void {
    if (dataframe.lock || !items?.length) return;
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

    const savedCoords = allItems.map(it => ({
      item: it,
      oldX: it.x,
      oldY: it.y,
      oldDupOfY: it.dupOfY,
      newX: it.isColDeletion ? it.x - countLessThan(uniqueXs, it.x) : it.x,
      newY: it.isRowDeletion ? it.y - countLessThan(uniqueYs, it.y) : it.y,
      newDupOfY: it.dupOfY !== undefined ? it.dupOfY - countLessThan(uniqueYs, it.dupOfY) : undefined,
    }));

    dataframe.runTransaction('Delete Proposals', () => {
      dataframe.deleteIndices(uniqueYs, uniqueXs);
      if (savedCoords.length > 0) {
        dataframe.record(
          () => {
            for (const c of savedCoords) {
              c.item.x = c.newX;
              c.item.y = c.newY;
              if (c.newDupOfY !== undefined) c.item.dupOfY = c.newDupOfY;
            }
          },
          () => {
            for (const c of savedCoords) {
              c.item.x = c.oldX;
              c.item.y = c.oldY;
              if (c.oldDupOfY !== undefined) c.item.dupOfY = c.oldDupOfY;
            }
          }
        );
      }
    });
  }

  static validateCommentRows(dataframe: Dataframe, prefix: '#' | '//'): ValidationProposal[] {
    const rows = dataframe.data;
    const height = Math.min(dataframe.height, rows.length);
    const startY = dataframe.hasHeader ? 1 : 0;
    const label = `comment row (${prefix})`;
    const proposals: ValidationProposal[] = [];

    for (let y = startY; y < height; y++) {
      const first = rows[y]?.[0];
      if (first == null) continue;
      const trimmed = String(first).trim();
      if (!trimmed.startsWith(prefix)) continue;
      if (prefix === '#' && NULL_TOKENS.has(trimmed.toLowerCase())) continue;
      proposals.push({
        x: 0,
        y,
        oldValue: `Row ${y + 1}`,
        newValue: label,
        isRowDeletion: true,
        status: 'pending',
      });
    }

    return proposals.length >= height ? proposals.slice(1) : proposals;
  }

  private static validateNumericRule(
    dataframe: Dataframe,
    roundToInt: boolean,
    options?: ValidationOptions
  ): ValidationProposal[] {
    const preserveEmpty = Boolean(options?.preserveQuotedEmpty);
    const explicitCommaDecimal = options?.commaDecimal;
    const proposals: ValidationProposal[] = [];
    const deferred: { idx: number; x: number; y: number; raw: string }[] = [];

    const buildNewValue = (normalized: string): string =>
      roundToInt && normalized.includes('.') ? roundNumericString(normalized, 0) : normalized;

    this.forEachCell(dataframe, (raw, x, y) => {
      const parsed = parseNumberDetailed(raw, Boolean(explicitCommaDecimal));
      if (!parsed) return;
      if (parsed.kind === 'ambiguous_comma' && explicitCommaDecimal === undefined) {
        const idx = proposals.length;
        proposals.push({ x, y, oldValue: raw, newValue: '', status: 'pending' });
        deferred.push({ idx, x, y, raw });
        return;
      }
      const newValue = buildNewValue(parsed.normalized);
      if (newValue !== raw) {
        proposals.push({ x, y, oldValue: raw, newValue, status: 'pending' });
      }
    }, preserveEmpty, options?.cols, options?.range);

    if (deferred.length > 0) {
      const ctx = new NumericLocaleContext(dataframe, false, options);
      for (const item of deferred) {
        const commaDecimal = ctx.resolveCommaDecimal(item.x, null);
        const normalized = normalizeNumberString(item.raw, { commaDecimal });
        const newValue = normalized !== null ? buildNewValue(normalized) : item.raw;
        proposals[item.idx] = { x: item.x, y: item.y, oldValue: item.raw, newValue, status: 'pending' };
      }
      return proposals.filter(p => p.newValue !== p.oldValue);
    }

    return proposals;
  }

  static validateNumbers(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    return this.validateNumericRule(dataframe, false, options);
  }

  static validateIntegers(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    return this.validateNumericRule(dataframe, true, options);
  }

  private static validateCurrencyRule(
    dataframe: Dataframe,
    inline: boolean,
    options?: ValidationOptions
  ): ValidationProposal[] {
    const preserveEmpty = Boolean(options?.preserveQuotedEmpty);
    const explicitCommaDecimal = options?.commaDecimal;
    const proposals: ValidationProposal[] = [];
    const deferred: { idx: number; x: number; y: number; raw: string; remaining: string; iso3: string | null }[] = [];

    const buildProposal = (x: number, y: number, raw: string, iso3: string | null, normalized: string): ValidationProposal | null => {
      const formatted = roundNumericString(normalized, 2);
      const hasPrecisionLoss = hasExcessDecimals(normalized, 2);
      if (inline) {
        const newValue = iso3 ? `${formatted} ${iso3}` : formatted;
        if (newValue === raw) return null;
        return {
          x,
          y,
          oldValue: raw,
          newValue,
          ...(hasPrecisionLoss ? { hasPrecisionLoss: true } : {}),
          status: 'pending',
        };
      }
      if (formatted === raw && !iso3) return null;
      return {
        x,
        y,
        oldValue: raw,
        newValue: formatted,
        iso3: iso3 || undefined,
        ...(hasPrecisionLoss ? { hasPrecisionLoss: true } : {}),
        status: 'pending',
      };
    };

    this.forEachCell(dataframe, (raw, x, y) => {
      const ext = extractCurrencyDetailed(raw, Boolean(explicitCommaDecimal));
      let normalized: string;
      let kind: NumberEvidenceKind;
      if (ext.normalized !== undefined && ext.kind !== undefined) {
        normalized = ext.normalized;
        kind = ext.kind;
      } else {
        const parsed = parseNumberDetailed(ext.remaining, Boolean(explicitCommaDecimal));
        if (!parsed) return;
        normalized = parsed.normalized;
        kind = parsed.kind;
      }

      if (kind === 'ambiguous_comma' && explicitCommaDecimal === undefined) {
        const idx = proposals.length;
        proposals.push({ x, y, oldValue: raw, newValue: '', status: 'pending' });
        deferred.push({ idx, x, y, raw, remaining: ext.remaining, iso3: ext.iso3 });
        return;
      }

      const prop = buildProposal(x, y, raw, ext.iso3, normalized);
      if (prop) proposals.push(prop);
    }, preserveEmpty, options?.cols, options?.range);

    if (deferred.length > 0) {
      const ctx = new NumericLocaleContext(dataframe, true, options);
      let hasSkipped = false;
      for (const item of deferred) {
        const commaDecimal = ctx.resolveCommaDecimal(item.x, item.iso3);
        const normalized = normalizeNumberString(item.remaining, { commaDecimal });
        const prop = normalized !== null ? buildProposal(item.x, item.y, item.raw, item.iso3, normalized) : null;
        if (prop) {
          proposals[item.idx] = prop;
        } else {
          proposals[item.idx] = { x: item.x, y: item.y, oldValue: item.raw, newValue: item.raw, status: 'pending' };
          hasSkipped = true;
        }
      }
      if (hasSkipped) {
        return proposals.filter(p => p.newValue !== p.oldValue || Boolean(p.iso3));
      }
    }

    return proposals;
  }

  static validateCurrencySplit(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    return this.validateCurrencyRule(dataframe, false, options);
  }

  static validateCurrencyInline(dataframe: Dataframe, options?: ValidationOptions): ValidationProposal[] {
    return this.validateCurrencyRule(dataframe, true, options);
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

  static scanCells(
    dataframe: Dataframe,
    transform: (val: string, options?: ValidationOptions) => string,
    options?: ValidationOptions
  ): ValidationProposal[] {
    const preserveEmpty = Boolean(options?.preserveQuotedEmpty);
    const proposals: ValidationProposal[] = [];
    this.forEachCell(dataframe, (oldValue, x, y) => {
      const newValue = transform(oldValue, options);
      if (newValue !== oldValue) proposals.push({ x, y, oldValue, newValue, status: 'pending' });
    }, preserveEmpty, options?.cols, options?.range);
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
    const preserveEmpty = Boolean(options?.preserveQuotedEmpty);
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
    }, preserveEmpty, options?.cols, options?.range);

    if (yfList.length === 0 && ylList.length === 0) return { proposals: [], reason: 'no_dates' };

    const proposals: ValidationProposal[] = [];
    for (const c of yfList) {
      const newValue = formatYmd(c.year, c.month, c.day);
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
          const newValue = formatYmd(c.year, isDayFirst ? c.p2 : c.p1, isDayFirst ? c.p1 : c.p2);
          if (c.raw !== newValue) proposals.push({ x: c.x, y: c.y, oldValue: c.raw, newValue, status: 'pending' });
        }
      }
    }

    return { proposals, reason };
  }
}
