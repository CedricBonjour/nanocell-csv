/**
 * @file app/core/IndexedDataframe.ts
 * Read-only Dataframe-compatible adapter backed by on-demand disk blocks and a
 * bounded LRU block cache so multi-gigabyte local CSV files stream smoothly
 * without loading the entire file into RAM.
 * ZERO browser/DOM imports.
 */

import { type CellRange, type CellValue, normalizeCellValue, orderRange } from './Dataframe.ts';

export interface IndexedDataframeOptions {
  readonly stride?: number;
  readonly maxCachedBlocks?: number;
  readonly totalRows?: number;
  readonly colCount?: number;
  readonly indexedBlocks?: number;
  readonly hasHeader?: boolean;
  readonly firstBlockRows?: readonly (readonly CellValue[])[];
  readonly onRequestBlock?: (blockIndex: number) => void;
}

export class IndexedDataframe {
  public readonly isIndexed = true;
  public lock = true;
  public isSaved = true;
  public hasHeader = false;
  public historyVersion = 0;
  public readonly undoStack: readonly unknown[] = [];
  public readonly redoStack: readonly unknown[] = [];

  public readonly stride: number;
  private readonly _maxCachedBlocks: number;
  private readonly _blockCache = new Map<number, string[][]>();
  private readonly _pendingBlocks = new Set<number>();
  private readonly _onRequestBlock: ((blockIndex: number) => void) | null;

  private _totalRows: number;
  private _colCount: number;
  private _indexedBlocks: number;
  private _isIndexingComplete = false;
  private _headerRow: string[] | null = null;

  constructor(options: IndexedDataframeOptions = {}) {
    this.stride = Math.max(1, Math.floor(Number(options.stride) || 64));
    this._maxCachedBlocks = Math.max(4, Math.floor(Number(options.maxCachedBlocks) || 48));
    this._totalRows = Math.max(0, Math.floor(Number(options.totalRows) || 0));
    this._colCount = Math.max(1, Math.floor(Number(options.colCount) || 1));
    this._indexedBlocks = Math.max(0, Math.floor(Number(options.indexedBlocks) || 0));
    this.hasHeader = Boolean(options.hasHeader);
    this._onRequestBlock = typeof options.onRequestBlock === 'function' ? options.onRequestBlock : null;

    if (options.firstBlockRows && options.firstBlockRows.length > 0) {
      const normalized = options.firstBlockRows.map((row) => row.map(normalizeCellValue));
      this._headerRow = normalized[0] ? [...normalized[0]] : [''];
      this._blockCache.set(0, normalized);
      if (this._totalRows < normalized.length) this._totalRows = normalized.length;
      if (this._indexedBlocks < 1) this._indexedBlocks = 1;
      for (let i = 0; i < normalized.length; i++) {
        if (normalized[i].length > this._colCount) this._colCount = normalized[i].length;
      }
    }
  }

  get width(): number {
    return this._colCount;
  }

  get height(): number {
    return this._totalRows;
  }

  get indexedBlockCount(): number {
    return this._indexedBlocks;
  }

  get isIndexingComplete(): boolean {
    return this._isIndexingComplete;
  }

  get cachedBlockCount(): number {
    return this._blockCache.size;
  }

  /**
   * Returns only the pinned/cached first block so legacy callers inspecting `.data`
   * (such as detectHasHeader) never materialize the entire file in memory.
   */
  get data(): string[][] {
    const block0 = this._blockCache.get(0);
    if (block0) return block0;
    return this._headerRow ? [this._headerRow] : [['']];
  }

  updateIndexProgress({
    totalRows,
    colCount,
    indexedBlocks,
    isComplete = false,
  }: {
    totalRows?: number;
    colCount?: number;
    indexedBlocks?: number;
    isComplete?: boolean;
  }): void {
    let changed = false;
    if (totalRows !== undefined && totalRows >= 0 && totalRows !== this._totalRows) {
      this._totalRows = Math.floor(totalRows);
      changed = true;
    }
    if (colCount !== undefined && colCount > this._colCount) {
      this._colCount = Math.floor(colCount);
      changed = true;
    }
    if (indexedBlocks !== undefined && indexedBlocks > this._indexedBlocks) {
      this._indexedBlocks = Math.floor(indexedBlocks);
      changed = true;
    }
    if (isComplete && !this._isIndexingComplete) {
      this._isIndexingComplete = true;
      changed = true;
    }
    if (changed) this.historyVersion++;
  }

  setBlock(blockIndex: number, rows: readonly (readonly CellValue[])[]): void {
    if (!Number.isInteger(blockIndex) || blockIndex < 0) return;
    this._pendingBlocks.delete(blockIndex);
    const normalized = rows.map((row) => row.map(normalizeCellValue));
    if (blockIndex === 0 && normalized.length > 0 && !this._headerRow) {
      this._headerRow = [...normalized[0]];
    }
    for (let i = 0; i < normalized.length; i++) {
      if (normalized[i].length > this._colCount) this._colCount = normalized[i].length;
    }
    if (this._blockCache.has(blockIndex)) {
      this._blockCache.delete(blockIndex);
    }
    this._blockCache.set(blockIndex, normalized);
    while (this._blockCache.size > this._maxCachedBlocks) {
      const oldestKey = this._blockCache.keys().next().value;
      if (oldestKey === undefined) break;
      this._blockCache.delete(oldestKey);
    }
    this.historyVersion++;
  }

  isRowLoaded(y: number): boolean {
    if (y < 0 || y >= this._totalRows) return false;
    if (y === 0 && this._headerRow !== null) return true;
    const blockIndex = Math.floor(y / this.stride);
    return this._blockCache.has(blockIndex);
  }

  hasCachedRange(ymin: number, ymax: number): boolean {
    const start = Math.max(0, ymin);
    const end = Math.min(this._totalRows - 1, ymax);
    if (end < start) return true;
    const startBlock = Math.floor(start / this.stride);
    const endBlock = Math.floor(end / this.stride);
    for (let b = startBlock; b <= endBlock; b++) {
      if (b === 0 && start === 0 && end === 0 && this._headerRow !== null) continue;
      if (!this._blockCache.has(b)) return false;
    }
    return true;
  }

  private _requestBlock(blockIndex: number): void {
    if (blockIndex < 0) return;
    if (!this._isIndexingComplete && blockIndex >= this._indexedBlocks) return;
    const maxBlock = Math.max(0, Math.ceil(this._totalRows / this.stride) - 1);
    if (blockIndex > maxBlock) return;
    if (this._blockCache.has(blockIndex) || this._pendingBlocks.has(blockIndex)) return;
    this._pendingBlocks.add(blockIndex);
    this._onRequestBlock?.(blockIndex);
  }

  prefetchRows(startRow: number, endRow: number): void {
    if (this._totalRows <= 0) return;
    const clampedStart = Math.max(0, Math.min(this._totalRows - 1, Math.floor(startRow)));
    const clampedEnd = Math.max(clampedStart, Math.min(this._totalRows - 1, Math.floor(endRow)));
    const firstBlock = Math.floor(clampedStart / this.stride);
    const lastBlock = Math.floor(clampedEnd / this.stride);
    for (let b = firstBlock; b <= lastBlock; b++) {
      this._requestBlock(b);
    }
    // Prefetch 1 adjacent block ahead for smooth continuous scrolling
    this._requestBlock(lastBlock + 1);
  }

  /**
   * Reads a cell strictly from cached blocks without triggering a disk fetch.
   */
  peek(x: number, y: number): string {
    if (x < 0 || y < 0 || y >= this._totalRows) return '';
    if (y === 0 && this._headerRow !== null) {
      return this._headerRow[x] ?? '';
    }
    const blockIndex = Math.floor(y / this.stride);
    const block = this._blockCache.get(blockIndex);
    if (!block) return '';
    const row = block[y - blockIndex * this.stride];
    return row ? (row[x] ?? '') : '';
  }

  get(x: number, y: number): string {
    if (x < 0 || y < 0 || y >= this._totalRows) return '';
    if (y === 0 && this._headerRow !== null) {
      return this._headerRow[x] ?? '';
    }
    const blockIndex = Math.floor(y / this.stride);
    const block = this._blockCache.get(blockIndex);
    if (block) {
      // Touch LRU recency
      this._blockCache.delete(blockIndex);
      this._blockCache.set(blockIndex, block);
      const row = block[y - blockIndex * this.stride];
      return row ? (row[x] ?? '') : '';
    }
    this._requestBlock(blockIndex);
    return '';
  }

  slice(range: CellRange): string[][] {
    const { xmin, xmax, ymin, ymax } = orderRange(range);
    const result: string[][] = [];
    for (let y = ymin; y <= ymax; y++) {
      const row: string[] = [];
      for (let x = xmin; x <= xmax; x++) {
        row.push(this.peek(x, y));
      }
      result.push(row);
    }
    return result;
  }

  getDistinctValues() {
    return { values: [], scannedCells: 0 };
  }

  find() {
    return [];
  }

  goToMatching() {
    return null;
  }

  trimAll(): void {}
  clearHistory(): void {}
  undo(): boolean { return false; }
  redo(): boolean { return false; }
}
