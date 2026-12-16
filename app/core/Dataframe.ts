/**
 * @file app/core/Dataframe.ts
 * Authoritative 2D tabular data store directly managing string[][] cell memory.
 * Incorporates cell/range utilities, transactional closure history, search/replace,
 * sort/filter, and undo/redo stacks with zero browser/DOM dependencies.
 */

import {
  parseCellNumber,
  isNumeric,
  isUrl,
  isIsoDate,
  daysInMonthUtc,
  formatYmd,
  parseIsoDateKey,
  escapeRegex,
  CURRENCY_SYMBOL_ALT,
  CURRENCY_ALPHA_ALT,
  WORD_BOOL_TOKENS,
  type NumberSortMode,
} from './catalog.ts';

export interface CellCoordinate {
  readonly x: number;
  readonly y: number;
}

export type CellValue = string | number;

export interface CellRange {
  readonly xmin: number;
  readonly xmax: number;
  readonly ymin: number;
  readonly ymax: number;
}

export interface SortOptions {
  ascending?: boolean;
  hasHeader?: boolean;
  numberSort?: NumberSortMode;
  numbersFirst?: boolean;
}

export const MAX_DISTINCT_CELLS = 500_000;
export const MAX_DISTINCT_VALUES = 100_000;
export const MAX_UNDO_STACK = 200;

export interface DistinctValuesOptions {
  numberSort?: NumberSortMode;
  numbersFirst?: boolean;
  rowIndices?: readonly number[] | null;
  maxCells?: number;
  maxDistinct?: number;
}

function resolveNumberSort(options?: { numberSort?: NumberSortMode; numbersFirst?: boolean }): NumberSortMode {
  if (options?.numberSort === 'before' || options?.numberSort === 'after' || options?.numberSort === 'as_text') {
    return options.numberSort;
  }
  return options?.numbersFirst ? 'before' : 'after';
}

export interface DistinctValuesResult {
  values: string[];
  scannedCells: number;
  exceeded?: 'cells' | 'distinct';
  limit?: number;
}

const LOCALE_COLLATOR = new Intl.Collator();

export interface UndoEntry {
  apply(): void;
  revert(): void;
  repeat?: () => void;
}

export interface CellChange {
  x: number;
  y: number;
  oldValue: string;
  newValue: string;
}

export interface SearchQuery {
  readonly term: string;
  readonly caseSensitive?: boolean;
  readonly useRegex?: boolean;
  readonly matchWholeCell?: boolean;
  readonly scopeRange?: CellRange;
  readonly rowIndices?: readonly number[] | null;
}

export interface SearchMatch {
  readonly x: number;
  readonly y: number;
  readonly value: string;
}

export const QUOTED_EMPTY_CELL = '\0';
export const PREVIEW_GAP_CELL = '···';

export function isPreviewGapRow(row: readonly CellValue[] | null | undefined): boolean {
  return Boolean(row && row.length > 0 && row.every(c => c === PREVIEW_GAP_CELL));
}

export function normalizeCellValue(val: unknown): string {
  return val === null || val === undefined ? '' : String(val);
}

export function displayCellValue(val: unknown): string {
  return val === null || val === undefined || val === QUOTED_EMPTY_CELL ? '' : String(val);
}

type DetectedCellKind = 'empty' | 'date' | 'special' | 'number' | 'bool' | 'text';

const HEADER_DATE_RE = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[T\s]\d{1,2}:\d{2}.*)?|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$/;
const HEADER_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/;
const HEADER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEADER_LOCALE_NUM_RE = new RegExp(
  `^(?:[+-]?\\s*(?:(?:${CURRENCY_SYMBOL_ALT})|(?:${CURRENCY_ALPHA_ALT}))\\s*[\\d.,'\\s]+(?:[.,][-–—]+)?|[+-]?[\\d.,'\\s]+(?:[.,][-–—]+)?\\s*(?:(?:${CURRENCY_SYMBOL_ALT})|%|(?:${CURRENCY_ALPHA_ALT}))|\\(\\s*(?:(?:${CURRENCY_SYMBOL_ALT})|(?:${CURRENCY_ALPHA_ALT}))?\\s*[\\d.,'\\s]+\\s*(?:(?:${CURRENCY_SYMBOL_ALT})|(?:${CURRENCY_ALPHA_ALT}))?\\s*\\)|[+-]?\\d[\\d\\s',.]*\\d(?:[.,][-–—]+)?)$`,
  'i'
);

function classifyHeaderSampleCell(raw: unknown): DetectedCellKind {
  const s = displayCellValue(raw).trim();
  if (!s) return 'empty';
  if (isIsoDate(s) || HEADER_DATE_RE.test(s)) return 'date';
  if (isUrl(s) || HEADER_EMAIL_RE.test(s) || HEADER_UUID_RE.test(s)) return 'special';
  if (isNumeric(s) || (/\d/.test(s) && HEADER_LOCALE_NUM_RE.test(s))) return 'number';
  if (WORD_BOOL_TOKENS.has(s.toLowerCase())) return 'bool';
  return 'text';
}

export function detectHasHeader(rows: readonly (readonly CellValue[])[]): boolean {
  if (!rows || rows.length < 2) return false;
  const row0 = rows[0];
  if (!row0 || row0.length === 0) return false;

  if (isPreviewGapRow(row0)) return false;

  let nonEmpty0 = 0;
  let num0 = 0;
  const kinds0: DetectedCellKind[] = new Array(row0.length);

  for (let c = 0; c < row0.length; c++) {
    const s = displayCellValue(row0[c]).trim();
    const k = classifyHeaderSampleCell(row0[c]);
    kinds0[c] = k;
    if (k === 'empty') continue;
    nonEmpty0++;
    if (k === 'date' || k === 'special') return false;
    if (k === 'number') {
      if (!/^\d+$/.test(s)) return false;
      num0++;
    }
    if (s.length > 128) return false;
  }

  if (nonEmpty0 === 0 || num0 === nonEmpty0) return false;

  const sampleRows: (readonly CellValue[])[] = [];
  for (let r = 1; r < rows.length && sampleRows.length < 25; r++) {
    const row = rows[r];
    if (!row || isPreviewGapRow(row)) continue;
    if (row.some(c => displayCellValue(c).trim() !== '')) {
      sampleRows.push(row);
    }
  }

  if (sampleRows.length === 0) return num0 === 0;

  const colCount = Math.max(row0.length, ...sampleRows.map(r => r.length));
  let typeContrastCols = 0;

  for (let c = 0; c < colCount; c++) {
    const k0 = c < kinds0.length ? kinds0[c] : 'empty';
    let dataNonEmpty = 0;
    let dataTyped = 0;
    let dataNum = 0;
    let dataBool = 0;

    for (let r = 0; r < sampleRows.length; r++) {
      const kd = classifyHeaderSampleCell(sampleRows[r][c]);
      if (kd === 'empty') continue;
      dataNonEmpty++;
      if (kd !== 'text') dataTyped++;
      if (kd === 'number') dataNum++;
      if (kd === 'bool') dataBool++;
    }

    if (k0 === 'number' && dataNum > 0) return false;
    if (k0 === 'bool' && dataNonEmpty > 0 && dataBool === dataNonEmpty) return false;
    if (k0 === 'text' && dataNonEmpty > 0 && dataTyped * 2 >= dataNonEmpty) {
      typeContrastCols++;
    }
  }

  if (typeContrastCols > 0) return true;
  if (num0 > 0) return false;

  if (nonEmpty0 > 1) {
    const vals0 = row0.map(c => displayCellValue(c).trim()).filter(Boolean);
    if (vals0.length > 1 && new Set(vals0).size === 1) {
      const onlyVal = vals0[0];
      if (sampleRows.some(r => r.some(c => displayCellValue(c).trim() === onlyVal))) {
        return false;
      }
    }
  }

  return true;
}

export function roundNumericString(str: string, decimals = 2): string {
  if (typeof str !== 'string') return String(str ?? '');
  const trimmed = str.trim();
  if (!trimmed) return str;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return str;
  const factor = 10 ** decimals;
  const sign = num < 0 ? -1 : 1;
  const scaled = Math.abs(num) * factor;
  if (!Number.isFinite(scaled)) return str;
  const rounded = (sign * Math.round(scaled + Number.EPSILON * scaled)) / factor;
  return (rounded || 0).toFixed(decimals);
}

export function orderRange(r: CellRange): CellRange {
  return {
    xmin: Math.min(r.xmin, r.xmax),
    xmax: Math.max(r.xmin, r.xmax),
    ymin: Math.min(r.ymin, r.ymax),
    ymax: Math.max(r.ymin, r.ymax)
  };
}

function padRow(row: string[], width: number): void {
  const curLen = row.length;
  if (curLen < width) {
    row.length = width;
    row.fill('', curLen);
  }
}

const MS_PER_DAY = 86_400_000;

interface ParsedIsoDate {
  y: number;
  m: number;
  d: number;
  epochDays: number;
}

function parseIsoDate(val: string): ParsedIsoDate | null {
  const key = parseIsoDateKey(val);
  if (key === null) return null;
  const y = Math.floor(key / 10000);
  const rem = key - y * 10000;
  const m = Math.floor(rem / 100);
  const d = rem - m * 100;
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  return { y, m, d, epochDays: Math.round(dt.getTime() / MS_PER_DAY) };
}

function formatIsoDateDays(days: number): string {
  const dt = new Date(days * MS_PER_DAY);
  return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function addMonthsClamped(y0: number, m0: number, stepMonths: number, anchorDay: number): string {
  const totalMonths = y0 * 12 + (m0 - 1) + stepMonths;
  const y = Math.floor(totalMonths / 12);
  const m = ((totalMonths % 12) + 12) % 12 + 1;
  return formatYmd(y, m, Math.min(anchorDay, daysInMonthUtc(y, m)));
}

function expandSeries(v0: string, v1: string, count: number, hasV1: boolean): string[] {
  if (isNumeric(v0)) {
    const num0 = Number(v0);
    const isNum1 = hasV1 && isNumeric(v1);
    const step = isNum1 ? Number(v1) - num0 : 1;
    const dec0 = (v0.split('.')[1] || '').length;
    const decimals = isNum1 ? Math.max(dec0, (v1.split('.')[1] || '').length) : dec0;
    return Array.from({ length: count }, (_, k) => {
      const val = num0 + step * k;
      return decimals > 0 ? String(Number(val.toFixed(decimals))) : String(val);
    });
  }
  const d0 = parseIsoDate(v0);
  if (d0 !== null) {
    const d1 = hasV1 ? parseIsoDate(v1) : null;
    if (d1 !== null) {
      const deltaMonths = (d1.y - d0.y) * 12 + (d1.m - d0.m);
      if (deltaMonths !== 0) {
        const max0 = daysInMonthUtc(d0.y, d0.m);
        const max1 = daysInMonthUtc(d1.y, d1.m);
        const bothEom = d0.d === max0 && d1.d === max1;
        const d1Clamped = d0.d > max1 && d1.d === max1;
        const d0Clamped = d1.d > max0 && d0.d === max0;
        if (bothEom || d0.d === d1.d || d1Clamped || d0Clamped) {
          const anchorDay = bothEom ? 31 : Math.max(d0.d, d1.d);
          return Array.from({ length: count }, (_, k) => addMonthsClamped(d0.y, d0.m, deltaMonths * k, anchorDay));
        }
      }
      const stepDays = d1.epochDays - d0.epochDays;
      return Array.from({ length: count }, (_, k) => formatIsoDateDays(d0.epochDays + stepDays * k));
    }
    return Array.from({ length: count }, (_, k) => formatIsoDateDays(d0.epochDays + k));
  }
  return new Array<string>(count).fill(v0);
}

function buildSearchRegex(query: SearchQuery): RegExp | null {
  if (!query.term) return null;
  let pattern = query.useRegex ? query.term : escapeRegex(query.term);
  if (query.matchWholeCell) pattern = `^(?:${pattern})$`;
  const flags = query.caseSensitive ? 'g' : 'gi';
  try {
    if (query.useRegex) new RegExp(query.term, flags);
    return new RegExp(pattern, flags);
  } catch {
    const safe = escapeRegex(query.term);
    return new RegExp(query.matchWholeCell ? `^(?:${safe})$` : safe, flags);
  }
}

export class Dataframe {
  protected _data: string[][];
  protected _isSaved = true;
  protected _isLocked = false;
  public hasHeader = false;

  public undoStack: UndoEntry[] = [];
  public redoStack: UndoEntry[] = [];
  public maxUndoStack = MAX_UNDO_STACK;
  private _tx: UndoEntry[] | null = null;
  private _savedEntry: UndoEntry | null | undefined = null;
  private _historyVersion = 0;

  constructor(initialData?: CellValue[][], options?: { hasHeader?: boolean }) {
    if (initialData && initialData.length > 0) {
      this._data = initialData.map(row => row.map(normalizeCellValue));
      this.square();
    } else if (Array.isArray(initialData) && initialData.length === 0) {
      this._data = [];
    } else {
      this._data = [['']];
    }
    this.hasHeader = options?.hasHeader ?? (initialData && initialData.length > 1 ? detectHasHeader(this._data) : false);
  }

  get width(): number { return this._data.length > 0 ? this._data[0].length : 0; }
  get height(): number { return this._data.length; }
  get historyVersion(): number { return this._historyVersion; }
  get isSaved(): boolean { return this._isSaved; }
  set isSaved(val: boolean) {
    this._isSaved = Boolean(val);
    if (this._isSaved) {
      this._savedEntry = this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1] : null;
    } else {
      this._savedEntry = undefined;
    }
  }
  get lock(): boolean { return this._isLocked; }
  set lock(val: boolean) { this._isLocked = val; }
  get data(): string[][] { return this._data; }

  get(x: number, y: number): string {
    if (y < 0 || x < 0 || y >= this.height || x >= this.width) return '';
    return normalizeCellValue(this._data[y]?.[x]);
  }

  private _syncSavedState(): void {
    const top = this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1] : null;
    this._isSaved = this._savedEntry !== undefined && top === this._savedEntry;
  }

  private _pushUndo(entry: UndoEntry): void {
    this.undoStack.push(entry);
    this._historyVersion++;
    this.redoStack = [];
    while (this.maxUndoStack > 0 && this.undoStack.length > this.maxUndoStack) {
      const evicted = this.undoStack.shift();
      if (this._savedEntry === null || this._savedEntry === evicted) {
        this._savedEntry = undefined;
      }
    }
    this._syncSavedState();
  }

  clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
    this._savedEntry = this._isSaved ? null : undefined;
  }

  record(apply: () => void, revert: () => void, repeat?: () => void): void {
    if (this.lock) return;
    apply();
    const entry: UndoEntry = { apply, revert, repeat };
    if (this._tx) {
      this._isSaved = false;
      this._tx.push(entry);
    } else {
      this._pushUndo(entry);
    }
  }

  setLastRepeat(repeat: () => void, prevVersion?: number): void {
    if (this.undoStack.length > 0 && (prevVersion === undefined || this._historyVersion > prevVersion)) {
      this.undoStack[this.undoStack.length - 1].repeat = repeat;
    }
  }

  runTransaction<T>(description: string, fn: () => T): T {
    const prev = this._tx;
    const cmds: UndoEntry[] = [];
    this._tx = cmds;
    try {
      const res = fn();
      this._tx = prev;
      if (cmds.length > 0) {
        if (prev) prev.push(...cmds);
        else {
          this._pushUndo({
            apply: () => { for (let i = 0; i < cmds.length; i++) cmds[i].apply(); },
            revert: () => { for (let i = cmds.length - 1; i >= 0; i--) cmds[i].revert(); }
          });
        }
      }
      return res;
    } catch (err) {
      this._tx = prev;
      for (let i = cmds.length - 1; i >= 0; i--) cmds[i].revert();
      if (!prev) this._syncSavedState();
      throw err;
    }
  }

  undo(): boolean {
    if (this.lock) return false;
    const entry = this.undoStack.pop();
    if (!entry) return false;
    entry.revert();
    this.redoStack.push(entry);
    this._syncSavedState();
    return true;
  }

  redo(): boolean {
    if (this.lock) return false;
    const entry = this.redoStack.pop();
    if (entry) {
      entry.apply();
      this.undoStack.push(entry);
      this._syncSavedState();
      return true;
    }
    const last = this.undoStack[this.undoStack.length - 1];
    if (last?.repeat) {
      last.repeat();
      return true;
    }
    return false;
  }

  applyChanges(changes: CellChange[]): void {
    if (this.lock || changes.length === 0) return;
    const prevWidth = this.width;
    const prevHeight = this.height;
    this.record(
      () => {
        for (let i = 0; i < changes.length; i++) {
          const c = changes[i];
          this.ensureCapacity(c.x, c.y);
          this._data[c.y][c.x] = normalizeCellValue(c.newValue);
        }
      },
      () => {
        for (let i = changes.length - 1; i >= 0; i--) {
          const c = changes[i];
          if (c.y < prevHeight && c.x < prevWidth && this._data[c.y]) {
            this._data[c.y][c.x] = normalizeCellValue(c.oldValue);
          }
        }
        if (this._data.length > prevHeight) {
          this._data.length = prevHeight;
        }
        for (let r = 0; r < this._data.length; r++) {
          if (this._data[r].length > prevWidth) {
            this._data[r].length = prevWidth;
          }
        }
      }
    );
  }

  mutateRange(range: CellRange, fn: (val: string, x: number, y: number) => CellValue): void {
    if (this.lock) return;
    const { xmin, xmax, ymin, ymax } = orderRange(range);
    const changes: CellChange[] = [];
    for (let y = ymin; y <= ymax; y++) {
      for (let x = xmin; x <= xmax; x++) {
        const oldValue = this.get(x, y);
        const newValue = normalizeCellValue(fn(oldValue, x, y));
        if (oldValue !== newValue) changes.push({ x, y, oldValue, newValue });
      }
    }
    this.applyChanges(changes);
  }

  editRange(range: CellRange, value: CellValue): void {
    this.mutateRange(range, () => value);
  }

  pasteMatrix(startX: number, startY: number, matrix: CellValue[][]): void {
    if (this.lock || !matrix || matrix.length === 0) return;
    const changes: CellChange[] = [];
    for (let r = 0; r < matrix.length; r++) {
      const row = matrix[r];
      const y = startY + r;
      for (let c = 0; c < row.length; c++) {
        const x = startX + c;
        const newValue = normalizeCellValue(row[c]);
        const oldValue = this.get(x, y);
        if (oldValue !== newValue) changes.push({ x, y, oldValue, newValue });
      }
    }
    this.applyChanges(changes);
  }

  fillSeries(range: CellRange): void {
    if (this.lock) return;
    const { xmin, xmax, ymin, ymax } = orderRange(range);
    if (ymin === ymax) {
      const vals = expandSeries(this.get(xmin, ymin), this.get(xmin + 1, ymin), xmax - xmin + 1, xmin < xmax);
      this.mutateRange(range, (_, x) => vals[x - xmin]);
    } else {
      const cols = Array.from({ length: xmax - xmin + 1 }, (_, i) =>
        expandSeries(this.get(xmin + i, ymin), this.get(xmin + i, ymin + 1), ymax - ymin + 1, ymin < ymax)
      );
      this.mutateRange(range, (_, x, y) => cols[x - xmin][y - ymin]);
    }
  }

  roundRange(range: CellRange, integer = true): void {
    this.mutateRange(range, (val) =>
      isNumeric(val) ? roundNumericString(val, integer ? 0 : 2) : val
    );
  }

  insertRow(index: number, rowData?: CellValue[]): void {
    if (this.lock || index < 0 || index > this.height) return;
    const w = Math.max(1, this.width);
    const row = Array.from({ length: w }, (_, i) => (rowData && i < rowData.length) ? normalizeCellValue(rowData[i]) : '');
    this.record(
      () => { this._data.splice(index, 0, [...row]); },
      () => { if (this.height > 1 && index < this.height) this._data.splice(index, 1); },
      () => this.insertRow(index, rowData)
    );
  }

  insertCol(index: number, colData?: CellValue[]): void {
    if (this.lock || index < 0 || index > this.width) return;
    const col = colData?.map(normalizeCellValue);
    this.record(
      () => {
        for (let y = 0; y < this.height; y++) this._data[y].splice(index, 0, col?.[y] ?? '');
      },
      () => {
        if (this.width > 1 && index < this.width) {
          for (let y = 0; y < this.height; y++) this._data[y].splice(index, 1);
        }
      },
      () => this.insertCol(index, colData)
    );
  }

  duplicateRows(startIndex: number, count = 1): void {
    if (this.lock || startIndex < 0 || startIndex >= this.height || count <= 0) return;
    const actualCount = Math.min(count, this.height - startIndex);
    const insertAt = startIndex + actualCount;
    const rowsData = this._data.slice(startIndex, insertAt).map(r => [...r]);
    this.record(
      () => { this._data.splice(insertAt, 0, ...rowsData.map(r => [...r])); },
      () => { this._data.splice(insertAt, rowsData.length); },
      () => this.duplicateRows(startIndex, actualCount)
    );
  }

  duplicateCols(startIndex: number, count = 1): void {
    if (this.lock || startIndex < 0 || startIndex >= this.width || count <= 0) return;
    const actualCount = Math.min(count, this.width - startIndex);
    const insertAt = startIndex + actualCount;
    const colsData = Array.from({ length: actualCount }, (_, c) => this._data.map(row => row[startIndex + c] ?? ''));
    this.record(
      () => {
        for (let y = 0; y < this.height; y++) {
          this._data[y].splice(insertAt, 0, ...colsData.map(col => col[y] ?? ''));
        }
      },
      () => {
        for (let y = 0; y < this.height; y++) {
          this._data[y].splice(insertAt, actualCount);
        }
      },
      () => this.duplicateCols(startIndex, actualCount)
    );
  }

  mergeCols(startIndex: number, count = 1): boolean {
    if (this.lock || startIndex < 0 || startIndex >= this.width || count < 2) return false;
    const actualCount = Math.min(count, this.width - startIndex);
    if (actualCount < 2) return false;
    const colsData = Array.from({ length: actualCount }, (_, c) => this._data.map(row => row[startIndex + c] ?? ''));
    const mergedCol = this._data.map((_, y) => {
      const parts = colsData.map(col => col[y] ?? '');
      const joined = parts.map(displayCellValue).join('');
      return joined === '' && parts.every(v => v === QUOTED_EMPTY_CELL) ? QUOTED_EMPTY_CELL : joined;
    });
    this.record(
      () => {
        for (let y = 0; y < this.height; y++) {
          this._data[y].splice(startIndex, actualCount, mergedCol[y] ?? '');
        }
      },
      () => {
        for (let y = 0; y < this.height; y++) {
          this._data[y].splice(startIndex, 1, ...colsData.map(col => col[y] ?? ''));
        }
      },
      () => { this.mergeCols(startIndex, actualCount); }
    );
    return true;
  }

  deleteRows(startIndex: number, count = 1): string[][] {
    if (this.lock || startIndex < 0 || startIndex >= this.height || count <= 0) return [];
    const actualCount = Math.min(count, this.height - startIndex);
    if (this.height - actualCount < 1) return [];
    const rowsData = this._data.slice(startIndex, startIndex + actualCount).map(r => [...r]);
    this.record(
      () => { this._data.splice(startIndex, rowsData.length); },
      () => { this._data.splice(startIndex, 0, ...rowsData.map(r => [...r])); },
      () => this.deleteRows(startIndex, count)
    );
    return rowsData;
  }

  deleteIndices(
    rowIndices: readonly number[],
    colIndices: readonly number[] = []
  ): { deletedRows: number; deletedCols: number } {
    if (this.lock) return { deletedRows: 0, deletedCols: 0 };
    const height = this.height;
    const width = this.width;
    const uniqueYs = Array.from(new Set(rowIndices))
      .filter(y => Number.isInteger(y) && y >= 0 && y < height)
      .sort((a, b) => a - b);
    const uniqueXs = Array.from(new Set(colIndices))
      .filter(x => Number.isInteger(x) && x >= 0 && x < width)
      .sort((a, b) => a - b);

    if (uniqueYs.length >= height || uniqueXs.length >= width) {
      return { deletedRows: 0, deletedCols: 0 };
    }
    if (uniqueYs.length === 0 && uniqueXs.length === 0) {
      return { deletedRows: 0, deletedCols: 0 };
    }

    const deletedRowSet = new Set(uniqueYs);
    const deletedColSet = new Set(uniqueXs);
    const rowSnapshots = uniqueYs.map(y => ({ y, row: [...(this._data[y] || [])] }));
    const colSnapshots = uniqueXs.length > 0
      ? (() => {
          const survivingYs: number[] = [];
          for (let y = 0; y < height; y++) {
            if (!deletedRowSet.has(y)) survivingYs.push(y);
          }
          return uniqueXs.map(x => ({ x, values: survivingYs.map(y => this._data[y]?.[x] ?? '') }));
        })()
      : [];

    const doFn = () => {
      if (deletedRowSet.size > 0) {
        let writeY = 0;
        for (let readY = 0; readY < this._data.length; readY++) {
          if (!deletedRowSet.has(readY)) this._data[writeY++] = this._data[readY];
        }
        this._data.length = writeY;
      }
      if (deletedColSet.size > 0) {
        for (let r = 0; r < this._data.length; r++) {
          const row = this._data[r];
          let writeX = 0;
          for (let readX = 0; readX < row.length; readX++) {
            if (!deletedColSet.has(readX)) row[writeX++] = row[readX];
          }
          row.length = writeX;
        }
      }
    };

    const undoFn = () => {
      if (colSnapshots.length > 0) {
        for (let r = 0; r < this._data.length; r++) {
          const row = this._data[r];
          let readX = row.length - 1;
          let snapIdx = colSnapshots.length - 1;
          row.length += colSnapshots.length;
          for (let writeX = row.length - 1; writeX >= 0; writeX--) {
            if (snapIdx >= 0 && colSnapshots[snapIdx].x === writeX) {
              row[writeX] = colSnapshots[snapIdx--].values[r] ?? '';
            } else {
              row[writeX] = row[readX--];
            }
          }
        }
      }
      if (rowSnapshots.length > 0) {
        let readY = this._data.length - 1;
        let snapIdx = rowSnapshots.length - 1;
        this._data.length += rowSnapshots.length;
        for (let writeY = this._data.length - 1; writeY >= 0; writeY--) {
          if (snapIdx >= 0 && rowSnapshots[snapIdx].y === writeY) {
            this._data[writeY] = [...rowSnapshots[snapIdx--].row];
          } else {
            this._data[writeY] = this._data[readY--];
          }
        }
      }
    };

    this.record(doFn, undoFn);
    return { deletedRows: uniqueYs.length, deletedCols: uniqueXs.length };
  }

  deleteRowIndices(indices: readonly number[]): number {
    return this.deleteIndices(indices).deletedRows;
  }

  keepRowIndices(indices: readonly number[], includeHeader = this.hasHeader): number {
    if (this.lock || this.height <= 1) return 0;
    const keepSet = new Set<number>();
    if (includeHeader && this.height > 0) keepSet.add(0);
    for (let i = 0; i < indices.length; i++) {
      const y = indices[i];
      if (Number.isInteger(y) && y >= 0 && y < this.height) keepSet.add(y);
    }
    if (keepSet.size === 0 || keepSet.size >= this.height) return 0;
    const toDelete: number[] = [];
    for (let y = 0; y < this.height; y++) {
      if (!keepSet.has(y)) toDelete.push(y);
    }
    return this.deleteRowIndices(toDelete);
  }

  deleteCols(startIndex: number, count = 1): string[][] {
    if (this.lock || startIndex < 0 || startIndex >= this.width || count <= 0) return [];
    const actualCount = Math.min(count, this.width - startIndex);
    if (this.width - actualCount < 1) return [];
    const colsData = Array.from({ length: actualCount }, (_, c) => this._data.map(row => row[startIndex + c]));
    this.record(
      () => { for (let y = 0; y < this.height; y++) this._data[y].splice(startIndex, actualCount); },
      () => {
        for (let y = 0; y < this.height; y++) {
          this._data[y].splice(startIndex, 0, ...colsData.map(col => col[y] ?? ''));
        }
      },
      () => this.deleteCols(startIndex, count)
    );
    return colsData;
  }

  private _resolveShift(start: number, count: number, limit: number, backward: boolean, onAppend: () => void): [number, number] | boolean {
    if (this.lock || count <= 0 || start < 0 || start + count > limit) return false;
    if (backward) return start > 0 ? [start - 1, start + count - 1] : false;
    if (start + count === limit) {
      if (count === 1) { onAppend(); return true; }
      return false;
    }
    return [start + count, start];
  }

  shiftRows(startIndex: number, count = 1, direction: 'up' | 'down' = 'down'): boolean {
    const res = this._resolveShift(startIndex, count, this.height, direction === 'up', () => this.insertRow(startIndex));
    if (typeof res === 'boolean') return res;
    const [from, to] = res;
    const nextStart = direction === 'up' ? startIndex - 1 : startIndex + 1;
    const move = (src: number, dst: number) => {
      const [row] = this._data.splice(src, 1);
      if (row) this._data.splice(dst, 0, row);
    };
    this.record(() => move(from, to), () => move(to, from), () => this.shiftRows(nextStart, count, direction));
    return true;
  }

  shiftCols(startIndex: number, count = 1, direction: 'left' | 'right' = 'right'): boolean {
    const res = this._resolveShift(startIndex, count, this.width, direction === 'left', () => this.insertCol(startIndex));
    if (typeof res === 'boolean') return res;
    const [from, to] = res;
    const nextStart = direction === 'left' ? startIndex - 1 : startIndex + 1;
    const move = (src: number, dst: number) => {
      for (let y = 0; y < this.height; y++) {
        const [col] = this._data[y].splice(src, 1);
        this._data[y].splice(dst, 0, col ?? '');
      }
    };
    this.record(() => move(from, to), () => move(to, from), () => this.shiftCols(nextStart, count, direction));
    return true;
  }

  sort(n: number, options?: SortOptions): number[] {
    if (this.lock || n < 0 || n >= this.width) return [];
    const hasHeader = options?.hasHeader ?? this.hasHeader;
    const dir = (options?.ascending ?? true) ? 1 : -1;
    const numberSort = resolveNumberSort(options);
    const numbersFirst = numberSort === 'before';

    const numbers: { val: number; idx: number }[] = [];
    const strings: { val: string; idx: number }[] = [];
    const empty: number[] = [];

    for (let idx = hasHeader ? 1 : 0; idx < this.height; idx++) {
      const val = this._data[idx][n];
      if (!val || val === QUOTED_EMPTY_CELL) {
        empty.push(idx);
      } else {
        const num = numberSort === 'as_text' ? null : parseCellNumber(val);
        if (num !== null) numbers.push({ val: num, idx });
        else strings.push({ val, idx });
      }
    }

    numbers.sort((a, b) => (a.val - b.val) * dir);
    strings.sort((a, b) => LOCALE_COLLATOR.compare(a.val, b.val) * dir);

    const first = numbersFirst ? numbers : strings;
    const second = numbersFirst ? strings : numbers;
    const newOrder: number[] = hasHeader ? [0] : [];
    for (let i = 0; i < first.length; i++) newOrder.push(first[i].idx);
    for (let i = 0; i < second.length; i++) newOrder.push(second[i].idx);
    for (let i = 0; i < empty.length; i++) newOrder.push(empty[i]);

    const oldOrder = new Array<number>(newOrder.length);
    for (let i = 0; i < newOrder.length; i++) oldOrder[newOrder[i]] = i;

    const reorder = (order: number[]) => {
      if (order.length !== this.height) return;
      const next = order.map(idx => this._data[idx]);
      for (let i = 0; i < next.length; i++) this._data[i] = next[i];
    };
    this.record(() => reorder(newOrder), () => reorder(oldOrder));
    return newOrder;
  }

  getDistinctValues(range: CellRange, options: DistinctValuesOptions = {}): DistinctValuesResult {
    const r = orderRange(range);
    const maxCells = options.maxCells ?? MAX_DISTINCT_CELLS;
    const maxDistinct = options.maxDistinct ?? MAX_DISTINCT_VALUES;
    const rowIndices = options.rowIndices ?? null;
    const viewRowCount = rowIndices ? rowIndices.length : this.height;

    const xMin = Math.max(0, r.xmin);
    const yMin = Math.max(0, r.ymin);
    const xLimit = Math.min(r.xmax, this.width - 1);
    const yLimit = Math.min(r.ymax, viewRowCount - 1);
    const hasOutOfBounds = r.xmax >= this.width || r.ymax >= viewRowCount;

    const scannedCells = (xLimit >= xMin && yLimit >= yMin)
      ? (xLimit - xMin + 1) * (yLimit - yMin + 1)
      : 0;

    if (scannedCells > maxCells) {
      return { values: [], scannedCells, exceeded: 'cells', limit: maxCells };
    }

    const seen = new Set<string>();
    if (hasOutOfBounds) {
      if (maxDistinct < 1) return { values: [], scannedCells, exceeded: 'distinct', limit: maxDistinct };
      seen.add('');
    }

    for (let vy = yMin; vy <= yLimit; vy++) {
      const actualY = rowIndices ? rowIndices[vy] : vy;
      if (actualY < 0 || actualY >= this.height) {
        if (!seen.has('')) {
          if (seen.size >= maxDistinct) {
            return { values: [], scannedCells, exceeded: 'distinct', limit: maxDistinct };
          }
          seen.add('');
        }
        continue;
      }
      const row = this._data[actualY];
      for (let x = xMin; x <= xLimit; x++) {
        const val = displayCellValue(row?.[x]);
        if (!seen.has(val)) {
          if (seen.size >= maxDistinct) {
            return { values: [], scannedCells, exceeded: 'distinct', limit: maxDistinct };
          }
          seen.add(val);
        }
      }
    }

    const numberSort = resolveNumberSort(options);
    const numbers: { num: number; raw: string }[] = [];
    const strings: string[] = [];
    let hasEmpty = false;

    for (const val of seen) {
      if (val === '') {
        hasEmpty = true;
      } else {
        const num = numberSort === 'as_text' ? null : parseCellNumber(val);
        if (num !== null) numbers.push({ num, raw: val });
        else strings.push(val);
      }
    }

    numbers.sort((a, b) => (a.num - b.num) || LOCALE_COLLATOR.compare(a.raw, b.raw));
    strings.sort(LOCALE_COLLATOR.compare);

    const numValues = numbers.map(item => item.raw);
    const values = numberSort === 'before'
      ? [...numValues, ...strings]
      : [...strings, ...numValues];
    if (hasEmpty) values.push('');

    return { values, scannedCells };
  }

  static transpose2D<U>(grid: U[][]): U[][] {
    if (!grid || grid.length === 0 || grid[0].length === 0) return [[]];
    const height = grid.length, width = grid[0].length;
    return Array.from({ length: width }, (_, x) => Array.from({ length: height }, (_, y) => grid[y][x]));
  }

  transpose(range?: CellRange): void {
    if (this.lock) return;
    if (!range) {
      const toggle = () => { this._data = Dataframe.transpose2D(this._data); this.square(); };
      this.record(toggle, toggle);
      return;
    }
    const r = orderRange(range);
    const slice = Dataframe.transpose2D(this.slice(r));
    const span = Math.max(r.xmax - r.xmin, r.ymax - r.ymin);
    this.mutateRange(
      { xmin: r.xmin, xmax: r.xmin + span, ymin: r.ymin, ymax: r.ymin + span },
      (oldVal, x, y) => {
        const ry = y - r.ymin, rx = x - r.xmin;
        if (ry < slice.length && rx < slice[ry].length) return slice[ry][rx];
        return (x <= r.xmax && y <= r.ymax) ? '' : oldVal;
      }
    );
  }

  trimAll(): void {
    if (this.lock) return;
    const height = this.height;
    const width = this.width;
    const colHasContent = new Uint8Array(width);
    const emptyRows: number[] = [];
    for (let y = 0; y < height; y++) {
      const row = this._data[y];
      let rowHasContent = false;
      for (let x = 0; x < width; x++) {
        if (row?.[x]?.trim()) {
          rowHasContent = true;
          colHasContent[x] = 1;
        }
      }
      if (!rowHasContent) emptyRows.push(y);
    }
    const emptyCols: number[] = [];
    for (let x = 0; x < width; x++) {
      if (!colHasContent[x]) emptyCols.push(x);
    }
    if (emptyRows.length >= height) emptyRows.shift();
    if (emptyCols.length >= width) emptyCols.shift();
    if (emptyRows.length > 0 || emptyCols.length > 0) {
      this.deleteIndices(emptyRows, emptyCols);
    }
  }

  appendRows(rows: CellValue[][], bypassLock = false): void {
    if ((this.lock && !bypassLock) || !rows || rows.length === 0) return;
    let targetWidth = this.width;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].length > targetWidth) targetWidth = rows[i].length;
    }
    if (targetWidth > this.width) {
      for (let i = 0; i < this._data.length; i++) padRow(this._data[i], targetWidth);
    }
    for (let i = 0; i < rows.length; i++) {
      const copy = rows[i].slice(0, targetWidth).map(normalizeCellValue);
      padRow(copy, targetWidth);
      this._data.push(copy);
    }
    if (!this.lock) this.markDirty();
  }

  slice(range: CellRange): string[][] {
    const { xmin, xmax, ymin, ymax } = orderRange(range);
    const result: string[][] = [];
    for (let y = ymin; y <= ymax; y++) {
      const row: string[] = [];
      for (let x = xmin; x <= xmax; x++) row.push(this.get(x, y));
      result.push(row);
    }
    return result;
  }

  square(): void {
    if (this.lock || this._data.length === 0) return;
    let maxWidth = 1;
    for (let i = 0; i < this._data.length; i++) {
      if (this._data[i].length > maxWidth) maxWidth = this._data[i].length;
    }
    for (let i = 0; i < this._data.length; i++) padRow(this._data[i], maxWidth);
  }

  ensureCapacity(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return;
    if (x >= this.width) {
      const newWidth = x + 1;
      for (let r = 0; r < this._data.length; r++) padRow(this._data[r], newWidth);
    }
    if (y >= this.height) {
      const curWidth = Math.max(1, this.width);
      const count = y + 1 - this.height;
      for (let i = 0; i < count; i++) this._data.push(new Array(curWidth).fill(''));
    }
  }

  private _scanQuery(query: SearchQuery, onCell: (x: number, y: number, value: string, regex: RegExp) => void): void {
    const regex = buildSearchRegex(query);
    if (!regex || this.height === 0 || this.width === 0) return;

    const r = query.scopeRange ? orderRange(query.scopeRange) : null;
    const xStart = r ? Math.max(0, r.xmin) : 0;
    const xEnd = r ? Math.min(this.width - 1, r.xmax) : this.width - 1;
    if (xStart > xEnd) return;

    const scanRow = (y: number) => {
      const row = this._data[y];
      for (let x = xStart; x <= xEnd; x++) {
        const value = displayCellValue(row?.[x]);
        regex.lastIndex = 0;
        onCell(x, y, value, regex);
      }
    };

    const rowIndices = query.rowIndices;
    if (rowIndices) {
      for (let i = 0; i < rowIndices.length; i++) {
        const y = rowIndices[i];
        if (y < 0 || y >= this.height) continue;
        if (r && (y < r.ymin || y > r.ymax)) continue;
        scanRow(y);
      }
      return;
    }

    const yStart = r ? Math.max(0, r.ymin) : 0;
    const yEnd = r ? Math.min(this.height - 1, r.ymax) : this.height - 1;
    for (let y = yStart; y <= yEnd; y++) scanRow(y);
  }

  find(query: SearchQuery): SearchMatch[] {
    const matches: SearchMatch[] = [];
    this._scanQuery(query, (x, y, value, regex) => {
      if (regex.test(value)) matches.push({ x, y, value });
    });
    return matches;
  }

  goToMatching(
    currentCoord: CellCoordinate,
    step: 1 | -1 = 1,
    rowIndices?: readonly number[] | null
  ): CellCoordinate | null {
    const width = this.width;
    const viewHeight = rowIndices ? rowIndices.length : this.height;
    const total = width * viewHeight;
    if (
      total <= 1 ||
      currentCoord.x < 0 ||
      currentCoord.x >= width ||
      currentCoord.y < 0 ||
      currentCoord.y >= viewHeight
    ) {
      return null;
    }

    const actualCurrentY = rowIndices ? rowIndices[currentCoord.y] : currentCoord.y;
    const targetVal = this.get(currentCoord.x, actualCurrentY);

    let idx = currentCoord.y * width + currentCoord.x;
    for (let i = 1; i < total; i++) {
      idx = (idx + step + total) % total;
      const x = idx % width;
      const vy = (idx - x) / width;
      const actualY = rowIndices ? rowIndices[vy] : vy;
      if ((this._data[actualY]?.[x] ?? '') === targetVal) return { x, y: vy };
    }
    return null;
  }

  replaceAll(query: SearchQuery, replacement: string): number {
    const changes: CellChange[] = [];
    this._scanQuery(query, (x, y, value, regex) => {
      if (regex.test(value)) {
        regex.lastIndex = 0;
        const newValue = query.useRegex
          ? value.replace(regex, replacement)
          : value.replace(regex, () => replacement);
        const oldValue = this.get(x, y);
        if (newValue !== oldValue) changes.push({ x, y, oldValue, newValue });
      }
    });
    this.applyChanges(changes);
    return changes.length;
  }

  markDirty(): void {
    this._isSaved = false;
    this._savedEntry = undefined;
  }
}
