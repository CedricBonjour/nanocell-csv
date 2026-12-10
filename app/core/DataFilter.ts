/**
 * @file app/core/DataFilter.ts
 * Zero-DOM cumulative per-column filtering engine for verbatim CSV Dataframes.
 * Supports text (substring, exact, prefix/suffix, regex), strict JS numeric bounds,
 * strict calendar-validated yyyy-mm-dd date bounds, and empty/QA rules.
 */

import { Dataframe, displayCellValue } from './Dataframe.js';
import { parseCellNumber, parseIsoDateKey, formatYmd } from './catalog.js';

export type FilterKind = 'text' | 'number' | 'date' | 'blank';

export type TextFilterOp =
  | 'contains'
  | 'not_contains'
  | 'equals'
  | 'not_equals'
  | 'starts_with'
  | 'ends_with'
  | 'regex';

export type NumberFilterOp = 'range' | 'outside' | 'equals' | 'valid' | 'invalid';
export type DateFilterOp = 'range' | 'outside' | 'equals' | 'valid' | 'invalid';
export type BlankFilterOp = 'is_empty' | 'not_empty';

export type FilterOp = TextFilterOp | NumberFilterOp | DateFilterOp | BlankFilterOp;

export interface FilterRule {
  id: string;
  col: number;
  enabled: boolean;
  kind: FilterKind;
  op: FilterOp;
  value?: string;
  caseSensitive?: boolean;
  min?: string;
  max?: string;
  minInclusive?: boolean;
  maxInclusive?: boolean;
}

export interface FilterRuleDiagnostic {
  readonly ruleId: string;
  readonly active: boolean;
  readonly error?: string;
  readonly warning?: string;
}

export interface FilterEvaluationResult {
  readonly rowIndices: number[] | null;
  readonly activeRuleCount: number;
  readonly activeCols: number[];
  readonly totalDataRows: number;
  readonly diagnostics: Map<string, FilterRuleDiagnostic>;
}

export interface ColumnFilterProfile {
  readonly suggestedKind: 'text' | 'number' | 'date';
  readonly minHint?: string;
  readonly maxHint?: string;
}

export const FILTER_KIND_OPTIONS: readonly { readonly value: FilterKind; readonly label: string }[] = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'blank', label: 'Empty' },
];

export const FILTER_OP_OPTIONS: Readonly<Record<FilterKind, readonly { readonly value: FilterOp; readonly label: string }[]>> = {
  text: [
    { value: 'contains', label: 'Contains' },
    { value: 'not_contains', label: 'Does not contain' },
    { value: 'equals', label: 'Equals' },
    { value: 'not_equals', label: 'Not equals' },
    { value: 'starts_with', label: 'Starts with' },
    { value: 'ends_with', label: 'Ends with' },
    { value: 'regex', label: 'Regex' },
  ],
  number: [
    { value: 'range', label: 'Bounds' },
    { value: 'outside', label: 'Outside bounds' },
    { value: 'equals', label: 'Equals' },
    { value: 'valid', label: 'Is number' },
    { value: 'invalid', label: 'Not a number' },
  ],
  date: [
    { value: 'range', label: 'Date range' },
    { value: 'outside', label: 'Outside range' },
    { value: 'equals', label: 'On date' },
    { value: 'valid', label: 'Is date' },
    { value: 'invalid', label: 'Invalid date' },
  ],
  blank: [
    { value: 'is_empty', label: 'Is empty' },
    { value: 'not_empty', label: 'Is not empty' },
  ],
};

export function getDefaultOpForKind(kind: FilterKind): FilterOp {
  return FILTER_OP_OPTIONS[kind]?.[0]?.value ?? 'contains';
}

// --- Verbatim Strict Number Parsing ---

/**
 * Parses only untrimmed JS-recognized finite numbers (e.g. "42", "-3.14", "1e5", "0x10").
 * Padded strings, Infinity/NaN, locale-formatted strings, or currency strings return null.
 */
export function parseFilterNumber(raw: unknown): number | null {
  return parseCellNumber(displayCellValue(raw));
}

// --- Strict Calendar-Validated yyyy-mm-dd Date Parsing (Timezone-Immune YYYYMMDD Keys) ---

export function dateKeyToIso(key: number): string {
  const year = Math.floor(key / 10000);
  const rem = key - year * 10000;
  const month = Math.floor(rem / 100);
  const day = rem - month * 100;
  return formatYmd(year, month, day);
}

/**
 * Parses only strict untrimmed calendar-validated yyyy-mm-dd dates (e.g. "2026-03-04").
 * Non-ISO formats (DD/MM/YYYY, MM/DD/YYYY, timestamps, padded dates, etc.) return null.
 */
export function parseFilterDateKey(raw: unknown): number | null {
  return parseIsoDateKey(displayCellValue(raw));
}

// --- Column Profiling (Type Inference & Min/Max Hints) ---

const PROFILE_SAMPLE_LIMIT = 128;
const HINT_FULL_SCAN_LIMIT = 100_000;

export function inferColumnProfile(df: Dataframe, col: number): ColumnFilterProfile {
  if (col < 0 || col >= df.width) {
    return { suggestedKind: 'text' };
  }
  const rows = df.data;
  const startRow = df.hasHeader ? 1 : 0;
  const dataCount = Math.max(0, df.height - startRow);
  if (dataCount === 0) {
    return { suggestedKind: 'text' };
  }

  const step = dataCount > PROFILE_SAMPLE_LIMIT ? dataCount / PROFILE_SAMPLE_LIMIT : 1;
  const iterations = Math.min(dataCount, PROFILE_SAMPLE_LIMIT);

  let nonEmpty = 0;
  let numCount = 0;
  let dateCount = 0;

  for (let i = 0; i < iterations; i++) {
    const r = startRow + Math.floor(i * step);
    const s = displayCellValue(rows[r]?.[col]);
    if (!s) continue;
    nonEmpty++;
    if (parseFilterDateKey(s) !== null) {
      dateCount++;
    } else if (parseFilterNumber(s) !== null) {
      numCount++;
    }
  }

  if (nonEmpty === 0) {
    return { suggestedKind: 'text' };
  }

  if (dateCount * 5 >= nonEmpty * 3) {
    const { minHint, maxHint } = computeDateHints(df, col);
    return { suggestedKind: 'date', minHint, maxHint };
  }

  if (numCount * 5 >= nonEmpty * 3) {
    const { minHint, maxHint } = computeNumberHints(df, col);
    return { suggestedKind: 'number', minHint, maxHint };
  }

  return { suggestedKind: 'text' };
}

interface OrderedKindSpec {
  readonly parse: (raw: unknown) => number | null;
  readonly format: (val: number) => string;
  readonly invalidError: string;
  readonly invertedWarning: string;
}

const ORDERED_SPECS: Readonly<Record<'number' | 'date', OrderedKindSpec>> = {
  number: {
    parse: parseFilterNumber,
    format: String,
    invalidError: 'Enter a valid number',
    invertedWarning: 'Lower bound exceeds upper bound',
  },
  date: {
    parse: parseFilterDateKey,
    format: dateKeyToIso,
    invalidError: 'Enter a valid yyyy-mm-dd date',
    invertedWarning: 'Start date is after end date',
  },
};

function computeOrderedHints(
  df: Dataframe,
  col: number,
  spec: OrderedKindSpec
): { minHint?: string; maxHint?: string } {
  if (col < 0 || col >= df.width) return {};
  const rows = df.data;
  const startRow = df.hasHeader ? 1 : 0;
  const dataCount = Math.max(0, df.height - startRow);
  if (dataCount === 0) return {};

  const step = dataCount > HINT_FULL_SCAN_LIMIT ? dataCount / HINT_FULL_SCAN_LIMIT : 1;
  const limit = Math.min(dataCount, HINT_FULL_SCAN_LIMIT);
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let i = 0; i < limit; i++) {
    const r = startRow + Math.floor(i * step);
    const val = spec.parse(rows[r]?.[col]);
    if (val !== null) {
      if (val < minVal) minVal = val;
      if (val > maxVal) maxVal = val;
    }
  }

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return {};
  return { minHint: spec.format(minVal), maxHint: spec.format(maxVal) };
}

export function computeNumberHints(df: Dataframe, col: number): { minHint?: string; maxHint?: string } {
  return computeOrderedHints(df, col, ORDERED_SPECS.number);
}

export function computeDateHints(df: Dataframe, col: number): { minHint?: string; maxHint?: string } {
  return computeOrderedHints(df, col, ORDERED_SPECS.date);
}

// --- Rule Compilation & Single-Pass Cumulative Evaluation ---

type RowPredicate = (row: readonly string[]) => boolean;

interface CompiledRule {
  readonly col: number;
  readonly predicate: RowPredicate;
}

const TEXT_MATCHERS: Readonly<Record<string, (cell: string, needle: string) => boolean>> = {
  contains: (s, n) => s.includes(n),
  not_contains: (s, n) => !s.includes(n),
  equals: (s, n) => s === n,
  not_equals: (s, n) => s !== n,
  starts_with: (s, n) => s.startsWith(n),
  ends_with: (s, n) => s.endsWith(n),
};

function compileOrderedRule(
  rule: FilterRule,
  spec: OrderedKindSpec
): { compiled: CompiledRule | null; diagnostic: FilterRuleDiagnostic } {
  const { id, col, op } = rule;
  const { parse, invalidError, invertedWarning } = spec;

  if (op === 'valid') {
    return {
      compiled: { col, predicate: (row) => parse(row?.[col]) !== null },
      diagnostic: { ruleId: id, active: true },
    };
  }

  if (op === 'invalid') {
    return {
      compiled: {
        col,
        predicate: (row) => {
          const s = displayCellValue(row?.[col]);
          return s !== '' && parse(s) === null;
        },
      },
      diagnostic: { ruleId: id, active: true },
    };
  }

  if (op === 'equals') {
    const rawVal = (rule.value ?? '').trim();
    if (!rawVal) return { compiled: null, diagnostic: { ruleId: id, active: false } };
    const target = parse(rawVal);
    if (target === null) {
      return { compiled: null, diagnostic: { ruleId: id, active: false, error: invalidError } };
    }
    return {
      compiled: {
        col,
        predicate: (row) => {
          const val = parse(row?.[col]);
          return val !== null && val === target;
        },
      },
      diagnostic: { ruleId: id, active: true },
    };
  }

  // 'range' or 'outside'
  const rawMin = (rule.min ?? '').trim();
  const rawMax = (rule.max ?? '').trim();
  if (!rawMin && !rawMax) return { compiled: null, diagnostic: { ruleId: id, active: false } };

  const minVal = rawMin ? parse(rawMin) : null;
  const maxVal = rawMax ? parse(rawMax) : null;
  if ((rawMin && minVal === null) || (rawMax && maxVal === null)) {
    return { compiled: null, diagnostic: { ruleId: id, active: false, error: invalidError } };
  }

  const minInc = rule.kind === 'date' || rule.minInclusive !== false;
  const maxInc = rule.kind === 'date' || rule.maxInclusive !== false;
  const isOutside = op === 'outside';

  let warning: string | undefined;
  if (minVal !== null && maxVal !== null && (minVal > maxVal || (!isOutside && minVal === maxVal && (!minInc || !maxInc)))) {
    warning = invertedWarning;
  }

  const predicate: RowPredicate = isOutside
    ? (row) => {
        const val = parse(row?.[col]);
        if (val === null) return false;
        const belowMin = minVal !== null && (minInc ? val < minVal : val <= minVal);
        const aboveMax = maxVal !== null && (maxInc ? val > maxVal : val >= maxVal);
        return belowMin || aboveMax;
      }
    : (row) => {
        const val = parse(row?.[col]);
        if (val === null) return false;
        if (minVal !== null && (minInc ? val < minVal : val <= minVal)) return false;
        if (maxVal !== null && (maxInc ? val > maxVal : val >= maxVal)) return false;
        return true;
      };

  return {
    compiled: { col, predicate },
    diagnostic: { ruleId: id, active: true, ...(warning ? { warning } : {}) },
  };
}

function compileRule(
  rule: FilterRule,
  df: Dataframe
): { compiled: CompiledRule | null; diagnostic: FilterRuleDiagnostic } {
  const { id, col, enabled, kind, op } = rule;

  if (!enabled) {
    return { compiled: null, diagnostic: { ruleId: id, active: false } };
  }
  if (!Number.isInteger(col) || col < 0 || col >= df.width) {
    return { compiled: null, diagnostic: { ruleId: id, active: false, error: 'Column out of range' } };
  }

  if (kind === 'blank') {
    const wantEmpty = op !== 'not_empty';
    return {
      compiled: {
        col,
        predicate: (row) => {
          const val = displayCellValue(row?.[col]);
          return wantEmpty ? val === '' : val !== '';
        },
      },
      diagnostic: { ruleId: id, active: true },
    };
  }

  if (kind === 'text') {
    const rawQuery = rule.value ?? '';
    if (rawQuery === '') {
      return { compiled: null, diagnostic: { ruleId: id, active: false } };
    }
    const cs = Boolean(rule.caseSensitive);

    if (op === 'regex') {
      try {
        const re = new RegExp(rawQuery, cs ? '' : 'i');
        return {
          compiled: {
            col,
            predicate: (row) => re.test(displayCellValue(row?.[col])),
          },
          diagnostic: { ruleId: id, active: true },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Invalid regular expression';
        return { compiled: null, diagnostic: { ruleId: id, active: false, error: message } };
      }
    }

    const needle = cs ? rawQuery : rawQuery.toLowerCase();
    const match = TEXT_MATCHERS[op] ?? TEXT_MATCHERS.contains;
    const predicate: RowPredicate = (row) => {
      const s = displayCellValue(row?.[col]);
      return match(cs ? s : s.toLowerCase(), needle);
    };

    return { compiled: { col, predicate }, diagnostic: { ruleId: id, active: true } };
  }

  return compileOrderedRule(rule, ORDERED_SPECS[kind]);
}

export function evaluateFilters(
  df: Dataframe,
  rules: readonly FilterRule[],
  options?: { readonly skipHeader?: boolean }
): FilterEvaluationResult {
  const skipHeader = options?.skipHeader ?? df.hasHeader;
  const startRow = skipHeader ? 1 : 0;
  const totalDataRows = Math.max(0, df.height - startRow);
  const diagnostics = new Map<string, FilterRuleDiagnostic>();

  if (!rules || rules.length === 0) {
    return {
      rowIndices: null,
      activeRuleCount: 0,
      activeCols: [],
      totalDataRows,
      diagnostics,
    };
  }

  const compiledList: CompiledRule[] = [];
  const activeColSet = new Set<number>();

  for (let i = 0; i < rules.length; i++) {
    const { compiled, diagnostic } = compileRule(rules[i], df);
    diagnostics.set(diagnostic.ruleId, diagnostic);
    if (compiled) {
      compiledList.push(compiled);
      activeColSet.add(compiled.col);
    }
  }

  if (compiledList.length === 0) {
    return {
      rowIndices: null,
      activeRuleCount: 0,
      activeCols: [],
      totalDataRows,
      diagnostics,
    };
  }

  const rows = df.data;
  const matches: number[] = [];
  const ruleCount = compiledList.length;

  for (let r = startRow; r < df.height; r++) {
    const row = rows[r];
    if (!row) continue;
    let passed = true;
    for (let k = 0; k < ruleCount; k++) {
      if (!compiledList[k].predicate(row)) {
        passed = false;
        break;
      }
    }
    if (passed) matches.push(r);
  }

  return {
    rowIndices: matches,
    activeRuleCount: compiledList.length,
    activeCols: Array.from(activeColSet),
    totalDataRows,
    diagnostics,
  };
}
