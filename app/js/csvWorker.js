import { CsvParser, SeparatorDetector, TextCodec, LineTerminatorDetector, normalizeDelimiter } from '../core/Csv.js';
import { PREVIEW_GAP_CELL } from '../core/Dataframe.js';
import { deriveRemoteFileName, parseContentDispositionFilename, parseContentRange } from './utils.js';

const CHUNK_SIZE = 500 * 1000;
const INDEX_SLICE_BYTES = 2 * 1024 * 1024;
const DEFAULT_INDEX_STRIDE = 64;
const REMOTE_MIN_RANGE_BYTES = 64 * 1024;
const REMOTE_RANGE_CONCURRENCY = 4;
const FIRST_CHUNK_TARGET = 100;
const STREAM_BATCH_ROWS = 2000;
let activeRunToken = 0;
let activeAbortController = null;
let activeIndexSession = null;

function abortCsvRead() {
  activeRunToken++;
  activeIndexSession = null;
  const ctrl = activeAbortController;
  activeAbortController = null;
  try { ctrl?.abort(); } catch {}
}

function postWorkerMessage(message, transfer) {
  const scope = typeof self !== 'undefined' ? self : globalThis;
  if (transfer?.length) scope.postMessage?.(message, transfer);
  else scope.postMessage?.(message);
}

function parseHeaderLastModified(header) {
  if (!header) return null;
  const parsed = Date.parse(header);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseContentLength(header) {
  if (!header) return null;
  const trimmed = String(header).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function looksLikeHtml(bytes, contentType = '') {
  if (!String(contentType || '').toLowerCase().includes('text/html')) return false;
  if (!bytes || bytes.byteLength === 0) return false;
  const sample = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.byteLength, 512)))
    .replace(/^\uFEFF/, '')
    .trimStart();
  return /^<(?:!doctype\s+html|html\b|head\b|body\b|script\b|meta\b)/i.test(sample);
}

function skipUtf8ContinuationBytes(bytes) {
  let skip = 0;
  while (skip < bytes.length && skip < 3 && (bytes[skip] & 0xC0) === 0x80) skip++;
  return skip > 0 ? bytes.subarray(skip) : bytes;
}

function trimLeadingPartialLine(text) {
  const lfIdx = text.indexOf('\n');
  const crIdx = text.indexOf('\r');
  let cutIdx = -1;
  if (lfIdx !== -1 && crIdx !== -1) {
    cutIdx = crIdx + 1 === lfIdx ? lfIdx : Math.min(lfIdx, crIdx);
  } else {
    cutIdx = lfIdx !== -1 ? lfIdx : crIdx;
  }
  return (cutIdx !== -1 && cutIdx < text.length - 1) ? text.slice(cutIdx + 1) : text;
}

function computeExpectedColCount(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return 1;
  const counts = new Map();
  let bestCols = rows[0]?.length || 1;
  let bestFreq = 0;
  const limit = Math.min(rows.length, 64);
  for (let i = 0; i < limit; i++) {
    const len = rows[i]?.length || 0;
    if (len <= 0) continue;
    const freq = (counts.get(len) || 0) + 1;
    counts.set(len, freq);
    if (freq > bestFreq) {
      bestFreq = freq;
      bestCols = len;
    }
  }
  return bestCols;
}

function endsInQuotes(text, startInQuotes = false, escapeChar = '"') {
  const isBackslashEscape = escapeChar === '\\';
  let inQuotes = startInQuotes;
  for (let i = 0, len = text.length; i < len; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (isBackslashEscape && ch === '\\') {
        i++;
      } else if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') i++;
        else inQuotes = false;
      }
    } else if (isBackslashEscape && ch === '\\') {
      i++;
    } else if (ch === '"') {
      inQuotes = true;
    }
  }
  return inQuotes;
}

function scorePreviewCandidate(rows, expectedCols, isEndOfFile) {
  const evalRows = isEndOfFile
    ? rows.slice(1)
    : (rows.length > 2 ? rows.slice(1, -1) : rows.slice(1));
  const sample = evalRows.length > 0 ? evalRows : rows;
  let exactMatches = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i].length === expectedCols) exactMatches++;
  }
  return {
    evalCount: sample.length,
    exactMatches,
    matchRatio: sample.length > 0 ? exactMatches / sample.length : 0,
  };
}

function parseJumpedPreviewSlice(text, parserOpts, expectedCols, isEndOfFile, rowsPerChunk) {
  const baseText = trimLeadingPartialLine(text);
  if (!baseText) return [];
  const parse = (src) => new CsvParser(parserOpts).parseChunk(src, true);
  const rowsA = parse(baseText);
  if (!baseText.includes('"')) return rowsA;

  const esc = parserOpts.escapeChar ?? '"';
  const scoreA = scorePreviewCandidate(rowsA, expectedCols, isEndOfFile);
  const unbalancedA = isEndOfFile ? endsInQuotes(baseText, false, esc) : false;

  if (
    !unbalancedA
    && expectedCols > 1
    && scoreA.evalCount >= Math.min(rowsPerChunk, 3)
    && scoreA.matchRatio >= 0.9
  ) {
    return rowsA;
  }

  const rowsB = parse('"' + baseText);
  if (rowsB.length <= 1) return rowsA;

  const scoreB = scorePreviewCandidate(rowsB, expectedCols, isEndOfFile);
  const unbalancedB = isEndOfFile ? endsInQuotes(baseText, true, esc) : false;

  const preferB =
    (isEndOfFile && unbalancedA && !unbalancedB && scoreB.matchRatio >= scoreA.matchRatio)
    || (scoreB.matchRatio > scoreA.matchRatio + 0.15)
    || (scoreB.matchRatio >= scoreA.matchRatio && scoreB.exactMatches > scoreA.exactMatches * 1.5 && scoreB.exactMatches >= 2);

  if (!preferB) return rowsA;
  return isEndOfFile ? rowsB.slice(1) : rowsB;
}

function concatUint8Arrays(chunks, totalBytes) {
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return out;
}

function isZipMagic(bytes) {
  return Boolean(bytes && bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04);
}

function isGzipMagic(bytes) {
  return Boolean(bytes && bytes.byteLength >= 2 && bytes[0] === 0x1F && bytes[1] === 0x8B);
}

function parseZip64Extra(extra, needUncomp, needComp) {
  let pos = 0;
  let uncomp = null;
  let comp = null;
  const dv = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  while (pos + 4 <= extra.byteLength) {
    const tag = dv.getUint16(pos, true);
    const size = dv.getUint16(pos + 2, true);
    pos += 4;
    if (pos + size > extra.byteLength) break;
    if (tag === 0x0001) {
      let off = pos;
      if (needUncomp && off + 8 <= pos + size) {
        uncomp = Number(dv.getBigUint64(off, true));
        off += 8;
      }
      if (needComp && off + 8 <= pos + size) {
        comp = Number(dv.getBigUint64(off, true));
      }
      break;
    }
    pos += size;
  }
  return { uncomp, comp };
}

function createBufferedReader(initialChunk, rawReader) {
  let buf = initialChunk || new Uint8Array(0);
  let pos = 0;
  let eof = false;

  const ensure = async (n) => {
    while (buf.byteLength - pos < n && !eof) {
      const { value, done } = await rawReader.read();
      if (done) {
        eof = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      const rem = buf.byteLength - pos;
      const next = new Uint8Array(rem + value.byteLength);
      if (rem > 0) next.set(buf.subarray(pos), 0);
      next.set(value, rem);
      buf = next;
      pos = 0;
    }
    return buf.byteLength - pos >= n;
  };

  return {
    async readExact(n) {
      if (n === 0) return new Uint8Array(0);
      if (!(await ensure(n))) return null;
      const out = buf.subarray(pos, pos + n);
      pos += n;
      return out;
    },
    async peekExact(n) {
      if (n === 0) return new Uint8Array(0);
      if (!(await ensure(n))) return null;
      return buf.subarray(pos, pos + n);
    },
    async skipExact(n) {
      let left = n;
      while (left > 0) {
        const avail = buf.byteLength - pos;
        if (avail > 0) {
          const take = Math.min(avail, left);
          pos += take;
          left -= take;
        } else {
          if (eof) return false;
          const { value, done } = await rawReader.read();
          if (done) {
            eof = true;
            return false;
          }
          if (!value || value.byteLength === 0) continue;
          buf = value;
          pos = 0;
        }
      }
      return true;
    },
    async readNext() {
      if (pos < buf.byteLength) {
        const chunk = buf.subarray(pos);
        buf = new Uint8Array(0);
        pos = 0;
        return { value: chunk, done: false };
      }
      if (eof) return { value: undefined, done: true };
      const res = await rawReader.read();
      if (res.done) eof = true;
      return res;
    },
    async cancel() {
      buf = new Uint8Array(0);
      pos = 0;
      eof = true;
      try { await rawReader.cancel(); } catch {}
    },
  };
}

async function unwrapRemoteArchiveStream(firstChunk, rawReader, currentFileName) {
  if (isGzipMagic(firstChunk)) {
    if (typeof DecompressionStream !== 'function') {
      return { error: 'This browser does not support streaming GZIP decompression.' };
    }
    const bufReader = createBufferedReader(firstChunk, rawReader);
    const sourceStream = new ReadableStream({
      async pull(ctrl) {
        const { value, done } = await bufReader.readNext();
        if (done) ctrl.close();
        else if (value?.byteLength) ctrl.enqueue(value);
      },
      async cancel() { await bufReader.cancel(); },
    });
    const outName = currentFileName.replace(/\.gz$/i, '') || 'remote.csv';
    return {
      reader: sourceStream.pipeThrough(new DecompressionStream('gzip')).getReader(),
      fileName: outName,
      uncompSize: null,
      archiveType: 'gzip',
      archiveUnbounded: false,
    };
  }

  if (!isZipMagic(firstChunk)) return null;

  const bufReader = createBufferedReader(firstChunk, rawReader);
  while (true) {
    const hdr = await bufReader.readExact(30);
    if (!hdr) return { error: 'ZIP archive ended before a CSV or TSV entry was found.' };
    const dv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
    if (dv.getUint32(0, true) !== 0x04034b50) {
      return { error: 'No CSV or TSV file was found inside this ZIP archive.' };
    }
    const flags = dv.getUint16(6, true);
    const method = dv.getUint16(8, true);
    const origComp32 = dv.getUint32(18, true);
    const origUncomp32 = dv.getUint32(22, true);
    let compSize = origComp32;
    let uncompSize = origUncomp32;
    const nameLen = dv.getUint16(26, true);
    const extraLen = dv.getUint16(28, true);

    const nameBytes = await bufReader.readExact(nameLen);
    const extraBytes = await bufReader.readExact(extraLen);
    if (!nameBytes || !extraBytes) {
      return { error: 'ZIP archive header is truncated.' };
    }
    const entryName = new TextDecoder('utf-8', { fatal: false }).decode(nameBytes);
    const usedZip64 = origComp32 === 0xFFFFFFFF || origUncomp32 === 0xFFFFFFFF;
    if (usedZip64) {
      const z64 = parseZip64Extra(extraBytes, origUncomp32 === 0xFFFFFFFF, origComp32 === 0xFFFFFFFF);
      if (z64.uncomp !== null) uncompSize = z64.uncomp;
      if (z64.comp !== null) compSize = z64.comp;
    }

    const hasDataDescriptor = Boolean(flags & 0x08);
    const isTargetCsv = !entryName.endsWith('/') &&
      !entryName.startsWith('__MACOSX/') &&
      /\.(csv|tsv|tab)$/i.test(entryName);

    if (!isTargetCsv) {
      if (hasDataDescriptor && compSize === 0) {
        return { error: 'Could not locate CSV entry inside streamed ZIP archive.' };
      }
      if (!(await bufReader.skipExact(compSize))) {
        return { error: 'No CSV or TSV file was found inside this ZIP archive.' };
      }
      if (hasDataDescriptor) {
        const ddSize = usedZip64 ? 20 : 12;
        const sigBytes = await bufReader.peekExact(4);
        if (sigBytes && sigBytes.byteLength === 4) {
          const nextSig = new DataView(sigBytes.buffer, sigBytes.byteOffset, 4).getUint32(0, true);
          if (nextSig === 0x08074b50) {
            if (!(await bufReader.skipExact(4 + ddSize))) {
              return { error: 'No CSV or TSV file was found inside this ZIP archive.' };
            }
          } else if (nextSig !== 0x04034b50 && nextSig !== 0x02014b50) {
            if (!(await bufReader.skipExact(ddSize))) {
              return { error: 'No CSV or TSV file was found inside this ZIP archive.' };
            }
          }
        }
      }
      continue;
    }

    if (method !== 0 && method !== 8) {
      return { error: `Unsupported ZIP compression method (${method}).` };
    }
    if (method === 8 && typeof DecompressionStream !== 'function') {
      return { error: 'This browser does not support streaming ZIP decompression.' };
    }
    if (method === 0 && hasDataDescriptor && compSize === 0) {
      return { error: 'Stored ZIP entry is missing its compressed size.' };
    }

    const leafName = entryName.split('/').pop()?.trim() || currentFileName;
    const boundedBytes = (!hasDataDescriptor || compSize > 0) ? compSize : null;
    const archiveUnbounded = method === 8 && boundedBytes === null;
    let remaining = boundedBytes;

    const entryStream = new ReadableStream({
      async pull(ctrl) {
        if (remaining !== null && remaining <= 0) {
          ctrl.close();
          await bufReader.cancel();
          return;
        }
        const { value, done } = await bufReader.readNext();
        if (done) {
          ctrl.close();
          return;
        }
        if (!value || value.byteLength === 0) return;
        if (remaining !== null && value.byteLength > remaining) {
          ctrl.enqueue(value.subarray(0, remaining));
          remaining = 0;
          ctrl.close();
          await bufReader.cancel();
          return;
        }
        if (remaining !== null) remaining -= value.byteLength;
        ctrl.enqueue(value);
      },
      async cancel() { await bufReader.cancel(); },
    });

    const outStream = method === 8
      ? entryStream.pipeThrough(new DecompressionStream('deflate-raw'))
      : entryStream;

    return {
      reader: outStream.getReader(),
      fileName: leafName,
      uncompSize: (uncompSize > 0 && uncompSize !== 0xFFFFFFFF) ? uncompSize : null,
      archiveType: 'zip',
      archiveUnbounded,
    };
  }
}

async function readSliceBytes(slice) {
  if (typeof slice?.arrayBuffer === 'function') {
    return new Uint8Array(await slice.arrayBuffer());
  }
  if (typeof slice?.text === 'function') {
    return new TextEncoder().encode(await slice.text());
  }
  return new Uint8Array(0);
}

async function loadCsv(data, postFn = postWorkerMessage) {
  if (data.viewOnly) return loadCsvViewOnly(data, postFn);
  abortCsvRead();
  const runToken = activeRunToken;
  const {
    file, readId, trimUnquoted, preserveQuotedEmpty = false, commentChar = '', escapeChar = '"',
    encodingOverride = null, delimiterOverride = null
  } = data;
  const fileSize = file?.size || 0;
  const hasExplicitDelimiter = Boolean(delimiterOverride);
  const decoder = TextCodec.createDecoder({ encoding: encodingOverride });
  let sep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : ',';

  if (!file || fileSize === 0) {
    postFn({
      cmd: 'chunk_loaded', readId, status: 1.0, chunk: [[]], chunkId: 1,
      isFirstChunk: true, isComplete: true, viewOnly: false,
      sep, encoding: decoder.encoding, hasBom: false, eol: null, rowCount: 0
    });
    return;
  }

  let offset = 0, iteration = 0, sepDetected = hasExplicitDelimiter;
  let eol = null, eolDetected = false;
  let totalRowsEmitted = 0, firstChunkEmitted = false, completionEmitted = false;
  let pendingRows = [], pendingOffset = 0, parser = null;

  const createParser = () => new CsvParser({
    delimiter: sep,
    trimUnquotedWhitespace: Boolean(trimUnquoted),
    preserveQuotedEmpty: Boolean(preserveQuotedEmpty),
    commentChar,
    escapeChar,
    encoding: decoder.encoding,
  });

  const emitChunk = (rows, isFirst, isComplete, currentStatus) => {
    iteration++;
    totalRowsEmitted += rows.length;
    if (isComplete) completionEmitted = true;
    postFn({
      cmd: 'chunk_loaded', readId, status: isComplete ? 1.0 : currentStatus,
      chunk: rows, chunkId: iteration, isFirstChunk: isFirst,
      isComplete, viewOnly: false, sep, encoding: decoder.encoding, hasBom: decoder.hasBom, eol, rowCount: totalRowsEmitted
    });
  };

  while (offset < fileSize && runToken === activeRunToken) {
    const nextSize = Math.min(CHUNK_SIZE, fileSize - offset);
    const slice = file.slice(offset, offset + nextSize);
    offset += nextSize;
    const isFileReadComplete = offset >= fileSize;

    const bytes = await readSliceBytes(slice);
    if (runToken !== activeRunToken) return;
    const rawText = decoder.decode(bytes, isFileReadComplete);

    if (rawText.length > 0) {
      if (!sepDetected) {
        sep = SeparatorDetector.detect(rawText);
        sepDetected = true;
        if (parser) parser = createParser();
      }
      if (!eolDetected) {
        const detectedEol = LineTerminatorDetector.detect(rawText);
        if (detectedEol) {
          eol = detectedEol;
          eolDetected = true;
        }
      }
    }
    parser ||= createParser();

    const parsedRows = parser.parseChunk(rawText, isFileReadComplete);
    for (let r = 0; r < parsedRows.length; r++) pendingRows.push(parsedRows[r]);

    const currentStatus = Math.min(1.0, offset / fileSize);

    if (!firstChunkEmitted) {
      const available = pendingRows.length - pendingOffset;
      if (available >= FIRST_CHUNK_TARGET || isFileReadComplete) {
        const chunkSize = (!isFileReadComplete && available > FIRST_CHUNK_TARGET) ? FIRST_CHUNK_TARGET : available;
        const firstChunkRows = pendingRows.slice(pendingOffset, pendingOffset + chunkSize);
        pendingOffset += chunkSize;
        firstChunkEmitted = true;
        const outRows = (firstChunkRows.length === 0 && isFileReadComplete) ? [[]] : firstChunkRows;
        emitChunk(outRows, true, isFileReadComplete && pendingOffset >= pendingRows.length, currentStatus);
      }
    }

    while (firstChunkEmitted && (pendingRows.length - pendingOffset >= STREAM_BATCH_ROWS || (isFileReadComplete && pendingRows.length > pendingOffset))) {
      const remaining = pendingRows.length - pendingOffset;
      const chunkSize = isFileReadComplete ? remaining : STREAM_BATCH_ROWS;
      const chunkRows = pendingRows.slice(pendingOffset, pendingOffset + chunkSize);
      pendingOffset += chunkSize;
      emitChunk(chunkRows, false, isFileReadComplete && pendingOffset >= pendingRows.length, currentStatus);
    }

    if (isFileReadComplete && !completionEmitted) {
      emitChunk([], !firstChunkEmitted, true, 1.0);
      firstChunkEmitted = true;
    }

    if (pendingOffset >= pendingRows.length) {
      pendingRows = [];
      pendingOffset = 0;
    } else if (pendingOffset > 10000) {
      pendingRows = pendingRows.slice(pendingOffset);
      pendingOffset = 0;
    }
  }
}

async function loadCsvViewOnly(data, postFn = postWorkerMessage) {
  abortCsvRead();
  const runToken = activeRunToken;
  const {
    file, readId, previewChunks = 1, previewRows = 100, trimUnquoted, preserveQuotedEmpty = false, commentChar = '', escapeChar = '"',
    encodingOverride = null, delimiterOverride = null
  } = data;
  const fileSize = file?.size || 0;
  const hasExplicitDelimiter = Boolean(delimiterOverride);
  const decoder = TextCodec.createDecoder({ encoding: encodingOverride });
  let sep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : ',';
  let eol = null;

  if (!file || fileSize === 0) {
    postFn({
      cmd: 'chunk_loaded', readId, status: 1.0, chunk: [[]], chunkId: 1,
      isFirstChunk: true, isComplete: true, viewOnly: true, sep, encoding: decoder.encoding, hasBom: false, eol, rowCount: 0,
      sampledChunks: 0, totalChunks: 0, dividerCount: 0, bytesLoaded: 0,
    });
    return;
  }

  const totalChunks = Math.max(1, Math.floor(Number(previewChunks) || 1));
  const rowsPerChunk = Math.max(1, Math.floor(Number(previewRows) || 100));
  let bytesLoaded = 0;
  let expectedCols = 1;

  for (let iteration = 1; iteration <= totalChunks && runToken === activeRunToken; iteration++) {
    let startOffset = iteration === 1
      ? 0
      : (iteration === totalChunks
        ? Math.max(0, fileSize - CHUNK_SIZE)
        : Math.floor((iteration - 1) * (fileSize / totalChunks)));

    if (iteration > 1 && (decoder.encoding === 'utf-16le' || decoder.encoding === 'utf-16be')) {
      startOffset -= startOffset % 2;
    }

    const endOffset = iteration === totalChunks ? fileSize : Math.min(fileSize, startOffset + CHUNK_SIZE);
    const slice = file.slice(startOffset, endOffset);
    const bytes = await readSliceBytes(slice);
    if (runToken !== activeRunToken) return;
    bytesLoaded += bytes.byteLength;

    let sliceBytes = bytes;
    if (iteration > 1 && startOffset > 0 && decoder.encoding === 'utf-8') {
      sliceBytes = skipUtf8ContinuationBytes(sliceBytes);
    }
    const isEndOfFile = endOffset >= fileSize;
    const result = decoder.decodeSlice(sliceBytes, isEndOfFile);

    if (iteration === 1) {
      sep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : SeparatorDetector.detect(result);
      eol = LineTerminatorDetector.detect(result);
    }

    const parserOpts = {
      delimiter: sep,
      trimUnquotedWhitespace: Boolean(trimUnquoted),
      preserveQuotedEmpty: Boolean(preserveQuotedEmpty),
      commentChar,
      escapeChar,
      encoding: decoder.encoding,
    };

    let matrix;
    if (!result) {
      matrix = [];
    } else if (iteration > 1 && startOffset > 0) {
      matrix = parseJumpedPreviewSlice(result, parserOpts, expectedCols, isEndOfFile, rowsPerChunk);
    } else {
      matrix = new CsvParser(parserOpts).parseChunk(result, true);
    }

    if (iteration === 1) {
      expectedCols = computeExpectedColCount(matrix);
    }
    matrix = iteration === 1
      ? matrix.slice(0, rowsPerChunk)
      : (iteration === totalChunks ? matrix.slice(-rowsPerChunk) : matrix.slice(1, rowsPerChunk + 1));

    const dividerCount = iteration !== 1 ? 1 : 0;
    if (iteration === 1 && matrix.length === 0) {
      matrix = [[]];
    } else if (iteration !== 1) {
      matrix.unshift(new Array(matrix[0]?.length || 1).fill(PREVIEW_GAP_CELL));
    }

    postFn({
      cmd: 'chunk_loaded', readId, status: iteration / totalChunks,
      chunk: matrix, chunkId: iteration, isFirstChunk: iteration === 1,
      isComplete: iteration === totalChunks, viewOnly: true, sep, encoding: decoder.encoding, hasBom: decoder.hasBom, eol, rowCount: 0,
      sampledChunks: iteration, totalChunks, dividerCount, bytesLoaded,
    });
  }
}

async function fetchRemoteRange(fetchFn, primaryUrl, fallbackUrl, start, endExclusive, expectedTotal, signal) {
  const endInclusive = Math.max(start, endExclusive - 1);
  const expectedLen = endInclusive - start + 1;
  const headers = { Range: `bytes=${start}-${endInclusive}` };

  const attempt = async (targetUrl) => {
    // Bypass browser HTTP cache so Chromium neither serializes concurrent Range
    // requests behind a sparse cache lock nor injects If-Range (which causes
    // Azure Blob/CDN unquoted-ETag origins to respond 200 instead of 206).
    const res = await fetchFn(targetUrl, { method: 'GET', headers, cache: 'no-store', signal });
    if (res.status !== 206) {
      try { await res.body?.cancel?.(); } catch {}
      return { ok: false, reason: 'not_206', status: res.status };
    }
    const contentEncoding = (res.headers?.get?.('content-encoding') || '').toLowerCase();
    if (contentEncoding && contentEncoding !== 'identity') {
      try { await res.body?.cancel?.(); } catch {}
      return { ok: false, reason: 'compressed' };
    }
    const contentRange = parseContentRange(res.headers?.get?.('content-range'));
    if (contentRange && (contentRange.start !== start || (expectedTotal !== null && contentRange.total !== null && contentRange.total !== expectedTotal))) {
      try { await res.body?.cancel?.(); } catch {}
      return { ok: false, reason: 'range_mismatch' };
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    // Empirical proof against hidden gzip/br decompression on 206 responses
    if (bytes.byteLength !== expectedLen) {
      return { ok: false, reason: 'length_mismatch' };
    }
    return {
      ok: true,
      bytes,
      contentType: res.headers?.get?.('content-type') || '',
      contentDisposition: res.headers?.get?.('content-disposition') || '',
    };
  };

  try {
    const first = await attempt(primaryUrl);
    if (first.ok || primaryUrl === fallbackUrl || signal.aborted) return first;
  } catch (err) {
    if (signal.aborted || primaryUrl === fallbackUrl) {
      return { ok: false, reason: 'fetch_error', error: err };
    }
  }

  try {
    return await attempt(fallbackUrl);
  } catch (err) {
    return { ok: false, reason: 'fetch_error', error: err };
  }
}

async function loadRemoteCsvRange(data, headMeta, runToken, controller, postFn, fetchFn) {
  const {
    url, readId, previewChunks = 8, previewRows = 8, trimUnquoted, preserveQuotedEmpty = false,
    commentChar = '', escapeChar = '"', encodingOverride = null, delimiterOverride = null
  } = data;
  const fileSize = headMeta.size;
  const rangeUrl = headMeta.resolvedUrl || url;
  const totalChunks = Math.max(1, Math.floor(Number(previewChunks) || 1));
  const rowsPerChunk = Math.max(1, Math.floor(Number(previewRows) || 100));
  const hasExplicitDelimiter = Boolean(delimiterOverride);
  let remoteChunkBytes = Math.min(CHUNK_SIZE, Math.max(REMOTE_MIN_RANGE_BYTES, rowsPerChunk * 4096));
  let bytesTransferred = 0;
  let fileName = headMeta.fileName;

  postFn({
    cmd: 'read_progress',
    readId,
    phase: 'sampling',
    status: 0,
    bytesLoaded: 0,
    totalSize: fileSize,
    fileName,
    lastModified: headMeta.lastModified,
    remoteMode: 'range',
  });

  // Chunk 1: validate Range capability + instant first paint + detect dialect
  let firstEnd = Math.min(fileSize, remoteChunkBytes);
  let firstFetch = (headMeta.prefetchedFirst && headMeta.prefetchedFirst.bytes?.byteLength === firstEnd)
    ? headMeta.prefetchedFirst
    : await fetchRemoteRange(fetchFn, rangeUrl, url, 0, firstEnd, fileSize, controller.signal);
  if (runToken !== activeRunToken || controller.signal.aborted) return { handled: true };
  if (!firstFetch.ok) return { fallbackToStream: true };

  bytesTransferred += firstFetch.bytes.byteLength;
  const dispName = parseContentDispositionFilename(firstFetch.contentDisposition);
  if (dispName) fileName = dispName;

  if (looksLikeHtml(firstFetch.bytes, firstFetch.contentType)) {
    postFn({ cmd: 'read_error', readId, code: 'html_response', url, contentType: firstFetch.contentType });
    return { handled: true };
  }

  const parseFirst = (bytes, isEndOfFile) => {
    const dec = TextCodec.createDecoder({ encoding: encodingOverride });
    const text = dec.decodeSlice(bytes, isEndOfFile);
    const sep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : SeparatorDetector.detect(text);
    const eol = LineTerminatorDetector.detect(text);
    const matrix = text
      ? new CsvParser({
        delimiter: sep,
        trimUnquotedWhitespace: Boolean(trimUnquoted),
        preserveQuotedEmpty: Boolean(preserveQuotedEmpty),
        commentChar,
        escapeChar,
        encoding: dec.encoding,
      }).parseChunk(text, true)
      : [];
    return { dec, sep, eol, matrix };
  };

  let firstParsed = parseFirst(firstFetch.bytes, firstEnd >= fileSize);
  // Adaptive widen for wide-row CSVs when 64 KB yielded fewer than rowsPerChunk + 1 rows
  if (firstParsed.matrix.length < rowsPerChunk + 1 && firstEnd < fileSize && remoteChunkBytes < CHUNK_SIZE) {
    remoteChunkBytes = CHUNK_SIZE;
    firstEnd = Math.min(fileSize, remoteChunkBytes);
    const widened = await fetchRemoteRange(fetchFn, rangeUrl, url, 0, firstEnd, fileSize, controller.signal);
    if (runToken !== activeRunToken || controller.signal.aborted) return { handled: true };
    if (widened.ok) {
      bytesTransferred += widened.bytes.byteLength;
      firstParsed = parseFirst(widened.bytes, firstEnd >= fileSize);
    }
  }

  const { dec: firstDecoder, sep, eol } = firstParsed;
  const detectedEncoding = firstDecoder.encoding;
  const hasBom = firstDecoder.hasBom;
  let firstRows = firstParsed.matrix.slice(0, rowsPerChunk);
  if (firstRows.length === 0) firstRows = [[]];
  const headerColCount = firstRows[0]?.length || 1;
  const expectedCols = computeExpectedColCount(firstParsed.matrix);

  postFn({
    cmd: 'chunk_loaded',
    readId,
    status: 1 / totalChunks,
    chunk: firstRows,
    chunkId: 1,
    isFirstChunk: true,
    isComplete: totalChunks === 1,
    viewOnly: true,
    sep,
    encoding: detectedEncoding,
    hasBom,
    eol,
    rowCount: firstRows.length,
    fileName,
    totalSize: fileSize,
    lastModified: headMeta.lastModified,
    remoteMode: 'range',
    truncated: false,
    bytesTransferred,
    sampledChunks: 1,
    totalChunks,
    dividerCount: 0,
  });

  if (totalChunks === 1 || runToken !== activeRunToken) return { handled: true };

  const fetchAndParseIteration = async (iteration) => {
    const computeOffsets = (windowSize) => {
      let startOffset = iteration === totalChunks
        ? Math.max(0, fileSize - windowSize)
        : Math.floor((iteration - 1) * (fileSize / totalChunks));
      if (detectedEncoding === 'utf-16le' || detectedEncoding === 'utf-16be') {
        startOffset -= startOffset % 2;
      }
      const endOffset = iteration === totalChunks ? fileSize : Math.min(fileSize, startOffset + windowSize);
      return { startOffset, endOffset };
    };

    const parseSlice = (bytes, startOffset, endOffset) => {
      let sliceBytes = bytes;
      if (startOffset > 0 && detectedEncoding === 'utf-8') {
        sliceBytes = skipUtf8ContinuationBytes(sliceBytes);
      }
      const chunkDec = TextCodec.createDecoder({ encoding: detectedEncoding });
      const isEndOfFile = endOffset >= fileSize;
      const text = chunkDec.decodeSlice(sliceBytes, isEndOfFile);
      if (!text) return [];
      const parserOpts = {
        delimiter: sep,
        trimUnquotedWhitespace: Boolean(trimUnquoted),
        preserveQuotedEmpty: Boolean(preserveQuotedEmpty),
        commentChar,
        escapeChar,
        encoding: detectedEncoding,
      };
      return startOffset > 0
        ? parseJumpedPreviewSlice(text, parserOpts, expectedCols, isEndOfFile, rowsPerChunk)
        : new CsvParser(parserOpts).parseChunk(text, true);
    };

    let { startOffset, endOffset } = computeOffsets(remoteChunkBytes);
    let res = await fetchRemoteRange(fetchFn, rangeUrl, url, startOffset, endOffset, fileSize, controller.signal);
    if (!res.ok) throw res.error || new Error(`Range request failed (${res.reason || 'unknown'})`);
    let transferred = res.bytes.byteLength;
    let parsed = parseSlice(res.bytes, startOffset, endOffset);

    const minNeeded = iteration === totalChunks ? rowsPerChunk + 1 : rowsPerChunk + 2;
    const canWiden = remoteChunkBytes < CHUNK_SIZE && (iteration === totalChunks ? startOffset > 0 : endOffset < fileSize);
    if (parsed.length < minNeeded && canWiden) {
      ({ startOffset, endOffset } = computeOffsets(CHUNK_SIZE));
      const wideRes = await fetchRemoteRange(fetchFn, rangeUrl, url, startOffset, endOffset, fileSize, controller.signal);
      if (wideRes.ok) {
        transferred += wideRes.bytes.byteLength;
        parsed = parseSlice(wideRes.bytes, startOffset, endOffset);
      }
    }

    let rows = iteration === totalChunks
      ? parsed.slice(-rowsPerChunk)
      : (parsed.length > 1 ? parsed.slice(1, rowsPerChunk + 1) : parsed.slice(0, rowsPerChunk));
    rows.unshift(new Array(rows[0]?.length || headerColCount || 1).fill(PREVIEW_GAP_CELL));
    return { iteration, rows, transferred };
  };

  // Bounded parallel fetch of chunks 2..totalChunks, emitted strictly in order
  const pendingQueue = [];
  for (let i = 2; i <= totalChunks; i++) pendingQueue.push(i);
  const completed = new Map();
  let nextToEmit = 2;
  let totalRowsEmitted = firstRows.length;
  let failedErr = null;

  const flushReady = () => {
    while (completed.has(nextToEmit) && runToken === activeRunToken) {
      const item = completed.get(nextToEmit);
      completed.delete(nextToEmit);
      totalRowsEmitted += item.rows.length;
      const isLast = nextToEmit === totalChunks;
      postFn({
        cmd: 'chunk_loaded',
        readId,
        status: nextToEmit / totalChunks,
        chunk: item.rows,
        chunkId: nextToEmit,
        isFirstChunk: false,
        isComplete: isLast,
        viewOnly: true,
        sep,
        encoding: detectedEncoding,
        hasBom,
        eol,
        rowCount: totalRowsEmitted,
        fileName,
        totalSize: fileSize,
        lastModified: headMeta.lastModified,
        remoteMode: 'range',
        truncated: false,
        bytesTransferred,
        sampledChunks: nextToEmit,
        totalChunks,
        dividerCount: 1,
      });
      nextToEmit++;
    }
  };

  const workerLoop = async () => {
    while (pendingQueue.length > 0 && runToken === activeRunToken && !failedErr) {
      const iter = pendingQueue.shift();
      try {
        const res = await fetchAndParseIteration(iter);
        if (runToken !== activeRunToken || failedErr) return;
        bytesTransferred += res.transferred;
        completed.set(iter, res);
        flushReady();
      } catch (err) {
        if (runToken !== activeRunToken || controller.signal.aborted) return;
        failedErr = err;
        try { controller.abort(); } catch {}
        return;
      }
    }
  };

  const runners = Array.from({ length: Math.min(REMOTE_RANGE_CONCURRENCY, pendingQueue.length) }, () => workerLoop());
  await Promise.all(runners);

  if (failedErr && runToken === activeRunToken) {
    const isOffline = globalThis.navigator?.onLine === false;
    postFn({
      cmd: 'read_error',
      readId,
      code: isOffline ? 'offline' : 'cors_or_network',
      message: failedErr?.message || 'Failed while sampling remote byte ranges.',
      url,
    });
  }
  return { handled: true };
}

async function loadRemoteCsvStream(data, headMeta, runToken, controller, postFn, fetchFn) {
  const {
    url, readId, editMaxFileSize = 10, previewChunks = 8, previewRows = 8,
    trimUnquoted, preserveQuotedEmpty = false, commentChar = '', escapeChar = '"',
    encodingOverride = null, delimiterOverride = null
  } = data;

  const parsedCap = Number(editMaxFileSize);
  const maxEditableBytes = (Number.isFinite(parsedCap) && parsedCap > 0 ? parsedCap : 10) * 1_000_000;
  const hasExplicitDelimiter = Boolean(delimiterOverride);
  const decoder = TextCodec.createDecoder({ encoding: encodingOverride });
  let sep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : ',';
  let fileName = headMeta?.fileName || deriveRemoteFileName(url);
  let lastModified = headMeta?.lastModified ?? null;

  postFn({
    cmd: 'read_progress',
    readId,
    phase: 'streaming',
    status: -1,
    bytesLoaded: 0,
    totalSize: headMeta?.size ?? null,
    fileName,
    lastModified,
    remoteMode: 'stream',
  });

  let res;
  try {
    res = await fetchFn(url, { method: 'GET', signal: controller.signal });
  } catch (err) {
    if (runToken !== activeRunToken || err?.name === 'AbortError' || controller.signal.aborted) return;
    const isOffline = globalThis.navigator?.onLine === false;
    postFn({
      cmd: 'read_error',
      readId,
      code: isOffline ? 'offline' : 'cors_or_network',
      message: err?.message || 'Failed to fetch remote URL.',
      url,
    });
    return;
  }

  if (runToken !== activeRunToken) {
    try { await res.body?.cancel?.(); } catch {}
    return;
  }

  if (!res.ok) {
    try { await res.body?.cancel?.(); } catch {}
    postFn({
      cmd: 'read_error',
      readId,
      code: 'http_error',
      status: res.status,
      statusText: res.statusText || '',
      message: `Server responded with HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}.`,
      url,
    });
    return;
  }

  const dispName = parseContentDispositionFilename(res.headers?.get?.('content-disposition'));
  if (dispName) fileName = dispName;
  const getLastMod = parseHeaderLastModified(res.headers?.get?.('last-modified'));
  if (getLastMod !== null) lastModified = getLastMod;

  const contentType = res.headers?.get?.('content-type') || '';
  const contentEncoding = (res.headers?.get?.('content-encoding') || '').toLowerCase();
  const isCompressed = Boolean(contentEncoding && contentEncoding !== 'identity');
  const headerLen = parseContentLength(res.headers?.get?.('content-length'));
  let knownTotalSize = (!isCompressed && headerLen !== null)
    ? headerLen
    : ((!isCompressed && headMeta?.size != null) ? headMeta.size : null);
  let knownOversized = (headerLen !== null && headerLen > maxEditableBytes) ||
    (headMeta?.size != null && headMeta.size > maxEditableBytes);
  const targetPreviewRows = Math.max(1, Math.floor(Number(previewChunks) || 1)) * Math.max(1, Math.floor(Number(previewRows) || 100));

  let iteration = 0, sepDetected = hasExplicitDelimiter;
  let eol = null, eolDetected = false;
  let totalRowsEmitted = 0, totalRowsParsed = 0, headerColCount = 0;
  let firstChunkEmitted = false, completionEmitted = false;
  let pendingRows = [], pendingOffset = 0, parser = null;
  let bytesReceived = 0;
  let rawChunks = knownOversized ? null : [];
  let truncated = false;
  let lastProgressAt = 0;

  const createParser = () => new CsvParser({
    delimiter: sep,
    trimUnquotedWhitespace: Boolean(trimUnquoted),
    preserveQuotedEmpty: Boolean(preserveQuotedEmpty),
    commentChar,
    escapeChar,
    encoding: decoder.encoding,
  });

  const emitChunk = (rows, isFirst, isComplete, currentStatus, extra = null, transfer = null) => {
    iteration++;
    totalRowsEmitted += rows.length;
    if (isComplete) completionEmitted = true;
    postFn({
      cmd: 'chunk_loaded',
      readId,
      status: isComplete ? 1.0 : currentStatus,
      chunk: rows,
      chunkId: iteration,
      isFirstChunk: isFirst,
      isComplete,
      viewOnly: Boolean(extra?.viewOnly),
      sep,
      encoding: decoder.encoding,
      hasBom: decoder.hasBom,
      eol,
      rowCount: totalRowsEmitted,
      fileName,
      totalSize: extra?.totalSize !== undefined ? extra.totalSize : knownTotalSize,
      lastModified,
      remoteMode: extra?.remoteMode ?? 'stream',
      truncated: Boolean(extra?.truncated),
      knownOversized: Boolean(extra?.knownOversized),
      dividerCount: Number(extra?.dividerCount) || 0,
      bytesLoaded: bytesReceived,
      bytesTransferred: bytesReceived,
      ...(extra?.cachedBytes ? { cachedBytes: extra.cachedBytes } : {}),
    }, transfer);
  };

  const processBytes = (bytes, isFinal) => {
    const rawText = decoder.decode(bytes, isFinal);
    if (rawText.length > 0) {
      if (!sepDetected) {
        sep = SeparatorDetector.detect(rawText);
        sepDetected = true;
        if (parser) parser = createParser();
      }
      if (!eolDetected) {
        const detectedEol = LineTerminatorDetector.detect(rawText);
        if (detectedEol) {
          eol = detectedEol;
          eolDetected = true;
        }
      }
    }
    parser ||= createParser();
    const parsedRows = parser.parseChunk(rawText, isFinal);
    if (headerColCount === 0 && parsedRows.length > 0 && parsedRows[0]?.length > 0) {
      headerColCount = parsedRows[0].length;
    }
    for (let r = 0; r < parsedRows.length; r++) pendingRows.push(parsedRows[r]);
    totalRowsParsed += parsedRows.length;
  };

  const flushStreamingBatches = () => {
    const currentStatus = knownTotalSize && knownTotalSize > 0
      ? Math.min(0.99, bytesReceived / knownTotalSize)
      : -1;

    if (!firstChunkEmitted) {
      const available = pendingRows.length - pendingOffset;
      const firstTarget = knownOversized ? Math.min(FIRST_CHUNK_TARGET, targetPreviewRows) : FIRST_CHUNK_TARGET;
      if (available >= firstTarget) {
        const firstChunkRows = pendingRows.slice(pendingOffset, pendingOffset + firstTarget);
        pendingOffset += firstTarget;
        firstChunkEmitted = true;
        emitChunk(firstChunkRows, true, false, currentStatus, { viewOnly: knownOversized, knownOversized });
      }
    }

    while (firstChunkEmitted && pendingRows.length - pendingOffset >= STREAM_BATCH_ROWS) {
      const chunkRows = pendingRows.slice(pendingOffset, pendingOffset + STREAM_BATCH_ROWS);
      pendingOffset += STREAM_BATCH_ROWS;
      emitChunk(chunkRows, false, false, currentStatus, { viewOnly: knownOversized, knownOversized });
    }

    if (pendingOffset >= pendingRows.length) {
      pendingRows = [];
      pendingOffset = 0;
    } else if (pendingOffset > 10000) {
      pendingRows = pendingRows.slice(pendingOffset);
      pendingOffset = 0;
    }
  };

  const hasReader = Boolean(res.body && typeof res.body.getReader === 'function');
  let reader = hasReader ? res.body.getReader() : null;
  if (!reader && typeof res.arrayBuffer === 'function') {
    let bufferedDone = false;
    reader = {
      async read() {
        if (bufferedDone) return { value: undefined, done: true };
        bufferedDone = true;
        return { value: new Uint8Array(await res.arrayBuffer()), done: false };
      },
      async cancel() {
        bufferedDone = true;
      },
    };
  }
  let queuedFirstChunk = null;
  let activeArchiveType = null;
  let activeArchiveUnbounded = false;

  try {
    if (reader) {
      // Peek first non-empty chunk to detect HTML pages or ZIP/GZIP archives before parsing CSV
      while (runToken === activeRunToken) {
        const { value, done } = await reader.read();
        if (runToken !== activeRunToken) {
          try { await reader.cancel(); } catch {}
          return;
        }
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        if (looksLikeHtml(value, contentType)) {
          try { controller.abort(); } catch {}
          try { await reader.cancel(); } catch {}
          postFn({ cmd: 'read_error', readId, code: 'html_response', url, contentType });
          return;
        }

        if (isZipMagic(value) || isGzipMagic(value)) {
          const unwrapped = await unwrapRemoteArchiveStream(value, reader, fileName);
          if (runToken !== activeRunToken) {
            try { await unwrapped?.reader?.cancel?.(); } catch {}
            return;
          }
          if (unwrapped?.error) {
            try { controller.abort(); } catch {}
            try { await reader.cancel(); } catch {}
            postFn({ cmd: 'read_error', readId, code: 'unsupported_archive', message: unwrapped.error, url });
            return;
          }
          if (unwrapped) {
            reader = unwrapped.reader;
            fileName = unwrapped.fileName || fileName;
            activeArchiveType = unwrapped.archiveType || null;
            activeArchiveUnbounded = Boolean(unwrapped.archiveUnbounded);
            knownTotalSize = unwrapped.uncompSize ?? null;
            knownOversized = knownTotalSize !== null && knownTotalSize > maxEditableBytes;
            rawChunks = knownOversized ? null : [];
            postFn({
              cmd: 'read_progress',
              readId,
              phase: 'streaming',
              status: -1,
              bytesLoaded: 0,
              totalSize: knownTotalSize,
              fileName,
              lastModified,
              remoteMode: 'stream',
            });
          }
        } else {
          queuedFirstChunk = value;
        }
        break;
      }

      while (runToken === activeRunToken) {
        let value, done;
        if (queuedFirstChunk) {
          value = queuedFirstChunk;
          queuedFirstChunk = null;
          done = false;
        } else {
          ({ value, done } = await reader.read());
        }
        if (runToken !== activeRunToken) {
          try { await reader.cancel(); } catch {}
          return;
        }
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        const prevBytes = bytesReceived;
        bytesReceived += value.byteLength;
        if (knownTotalSize !== null && bytesReceived > knownTotalSize) {
          // Content-Length is CORS-safelisted while Content-Encoding is not;
          // decompressed stream exceeding Content-Length proves hidden wire compression.
          knownTotalSize = null;
        }

        if (!knownOversized && bytesReceived > maxEditableBytes) {
          rawChunks = null;
          truncated = true;
          if (totalRowsParsed === 0) {
            const allowed = Math.max(1, maxEditableBytes - prevBytes);
            processBytes(value.subarray(0, Math.min(value.byteLength, allowed)), false);
            if (totalRowsParsed === 0 && parser) {
              const forced = parser.parseChunk('', true);
              for (let r = 0; r < forced.length; r++) pendingRows.push(forced[r]);
              totalRowsParsed += forced.length;
            }
          }
          try { controller.abort(); } catch {}
          try { await reader.cancel(); } catch {}
          break;
        }

        if (rawChunks !== null) rawChunks.push(value);
        processBytes(value, false);

        if (knownOversized && totalRowsParsed >= targetPreviewRows) {
          const allowedPending = Math.max(0, targetPreviewRows - totalRowsEmitted);
          const available = pendingRows.length - pendingOffset;
          if (available > allowedPending) {
            pendingRows = pendingRows.slice(pendingOffset, pendingOffset + allowedPending);
            pendingOffset = 0;
          }
          truncated = true;
          try { controller.abort(); } catch {}
          try { await reader.cancel(); } catch {}
          break;
        }

        flushStreamingBatches();

        if (!firstChunkEmitted) {
          const now = Date.now();
          if (now - lastProgressAt >= 120) {
            lastProgressAt = now;
            postFn({
              cmd: 'read_progress',
              readId,
              phase: 'streaming',
              status: knownTotalSize ? Math.min(0.99, bytesReceived / knownTotalSize) : -1,
              bytesLoaded: bytesReceived,
              totalSize: knownTotalSize,
              fileName,
              lastModified,
              remoteMode: 'stream',
            });
          }
        }
      }
    }
  } catch (err) {
    const errMsg = String(err?.message || '');
    const isUnboundedZipTail = activeArchiveType === 'zip' && activeArchiveUnbounded && bytesReceived > 0
      && (err instanceof TypeError || /trailing|junk|extra|unexpected|zlib|deflate|decompress/i.test(errMsg))
      && !/network|fetch|connection|socket|abort|offline/i.test(errMsg);
    if (isUnboundedZipTail) {
      try { controller.abort(); } catch {}
      try { await reader?.cancel?.(); } catch {}
    } else if (runToken !== activeRunToken || truncated || err?.name === 'AbortError' || controller.signal.aborted) {
      if (!truncated) return;
    } else {
      const isOffline = globalThis.navigator?.onLine === false;
      const isArchiveError = Boolean(activeArchiveType) && !isOffline && !/network|fetch|connection|socket|abort|offline/i.test(errMsg);
      postFn({
        cmd: 'read_error',
        readId,
        code: isOffline ? 'offline' : (isArchiveError ? 'unsupported_archive' : 'cors_or_network'),
        message: err?.message || 'Network error while reading remote CSV stream.',
        url,
      });
      return;
    }
  }

  if (runToken !== activeRunToken) return;

  if (truncated) {
    if (knownTotalSize !== null && (knownTotalSize < bytesReceived || (!knownOversized && knownTotalSize <= maxEditableBytes))) {
      knownTotalSize = null;
    }
    const remaining = pendingOffset > 0 ? pendingRows.slice(pendingOffset) : pendingRows;
    const colCount = headerColCount || remaining[0]?.length || 1;
    remaining.push(new Array(colCount).fill(PREVIEW_GAP_CELL));

    emitChunk(remaining, !firstChunkEmitted, true, 1.0, {
      viewOnly: true,
      truncated: true,
      knownOversized: Boolean(knownOversized),
      dividerCount: 1,
      remoteMode: 'stream-truncated',
      totalSize: knownTotalSize,
    });
    return;
  }

  // Complete editable load (<= maxEditableBytes)
  processBytes(new Uint8Array(0), true);
  const remaining = pendingOffset > 0 ? pendingRows.slice(pendingOffset) : pendingRows;
  const cachedBytes = rawChunks ? concatUint8Arrays(rawChunks, bytesReceived) : null;
  const transfer = cachedBytes ? [cachedBytes.buffer] : null;
  const outRows = (!firstChunkEmitted && remaining.length === 0) ? [[]] : remaining;

  emitChunk(outRows, !firstChunkEmitted, true, 1.0, {
    viewOnly: false,
    truncated: false,
    remoteMode: 'stream',
    totalSize: bytesReceived,
    cachedBytes,
  }, transfer);
}

function shouldProbeViaRange(url = '') {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.toLowerCase();
    // Dataverse endpoints redirect to S3 presigned GET URLs (HEAD returns 403, GET Range returns 206 + Content-Range)
    if (path.includes('/api/access/datafile/')) return true;
  } catch {}
  return false;
}

function shouldSkipHeadProbe(url = '') {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (/\.(?:zip|gz)$/.test(path)) return true;
    // Kaggle download API returns 404 on HEAD (without CORS) and redirects GET to GCS ZIP/CSV
    if ((host === 'kaggle.com' || host === 'www.kaggle.com') && path.startsWith('/api/v1/datasets/download/')) return true;
    // NASA POWER REST API returns 404 without CORS on HEAD while GET returns CORS-enabled CSV
    if (host === 'power.larc.nasa.gov') return true;
    // World Data Foundation download API serves ZIP archives (cannot Tier A range-sample)
    if (host === 'api.worlddatafoundation.org' && /\/datasets\/[^/]+\/download\/?$/.test(path)) return true;
    if (shouldProbeViaRange(url)) return true;
  } catch {}
  return false;
}

function parseS3KeyMetadata(xml, expectedKey) {
  const blocks = xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/gi);
  for (const [, block] of blocks) {
    const keyMatch = block.match(/<Key>([^<]+)<\/Key>/i);
    if (!keyMatch) continue;
    const rawKey = keyMatch[1]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"');
    if (rawKey !== expectedKey) continue;
    const sizeMatch = block.match(/<Size>(\d+)<\/Size>/i);
    const modMatch = block.match(/<LastModified>([^<]+)<\/LastModified>/i);
    const size = sizeMatch ? Number(sizeMatch[1]) : null;
    if (Number.isFinite(size) && size > 0) {
      return {
        size,
        lastModified: modMatch ? parseHeaderLastModified(modMatch[1]) : null,
      };
    }
  }
  return null;
}

async function probeKnownOriginMetadata(url, fetchFn, signal) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();

  // Zenodo file content API omits Content-Length & Content-Range from Access-Control-Expose-Headers,
  // but its public record JSON API exposes exact file size with CORS * while Range GET returns 206.
  if (host === 'zenodo.org') {
    const m = parsed.pathname.match(/^\/api\/records\/(\d+)\/files\/(.+)\/content$/);
    if (!m) return null;
    const [, recordId, encodedKey] = m;
    const targetKey = decodeURIComponent(encodedKey);
    const res = await fetchFn(`https://zenodo.org/api/records/${recordId}`, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!res.ok) return null;
    const record = await res.json();
    const match = Array.isArray(record?.files) ? record.files.find((f) => f?.key === targetKey) : null;
    if (!match || !Number.isFinite(match.size) || match.size <= 0) return null;
    return {
      size: match.size,
      fileName: match.key,
      lastModified: parseHeaderLastModified(record?.updated || record?.created || ''),
    };
  }

  // Public AWS S3 buckets that omit Content-Length / Content-Range from Access-Control-Expose-Headers
  // still expose exact object <Size> via ListObjectsV2 XML when public listing is enabled.
  if (/\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(host)) {
    const key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    if (!key) return null;
    const listUrl = `${parsed.origin}/?list-type=2&prefix=${encodeURIComponent(key)}&max-keys=1`;
    const res = await fetchFn(listUrl, { signal });
    if (!res.ok) return null;
    const xml = await res.text();
    const meta = parseS3KeyMetadata(xml, key);
    if (!meta) return null;
    return {
      size: meta.size,
      fileName: deriveRemoteFileName(url),
      lastModified: meta.lastModified,
    };
  }

  // France's static.data.gouv.fr supports HTTP 206 Range + CORS *, but omits
  // Content-Length / Content-Range from Access-Control-Expose-Headers.
  if (host === 'static.data.gouv.fr') {
    const m = parsed.pathname.match(/^\/resources\/([^/]+)\//);
    if (!m) return null;
    const slug = m[1];
    const res = await fetchFn(`https://www.data.gouv.fr/api/1/datasets/${encodeURIComponent(slug)}/`, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!res.ok) return null;
    const dataset = await res.json();
    const resources = Array.isArray(dataset?.resources) ? dataset.resources : [];
    const match = resources.find((r) => r?.url === url || (typeof r?.url === 'string' && r.url.endsWith(parsed.pathname)));
    if (!match || !Number.isFinite(match.filesize) || match.filesize <= 0) return null;
    return {
      size: match.filesize,
      fileName: deriveRemoteFileName(url),
      lastModified: parseHeaderLastModified(match.last_modified || match.created_at || ''),
    };
  }

  return null;
}

function deriveFileNameFromResolvedUrl(resolvedUrl, contentDisposition, originalUrl) {
  const fromHeader = parseContentDispositionFilename(contentDisposition);
  if (fromHeader) return fromHeader;
  try {
    const rcd = new URL(resolvedUrl).searchParams.get('response-content-disposition');
    const fromQuery = parseContentDispositionFilename(rcd || '');
    if (fromQuery) return fromQuery;
  } catch {}
  return deriveRemoteFileName(originalUrl, contentDisposition);
}

async function loadRemoteCsv(data, postFn = postWorkerMessage, fetchFn = globalThis.fetch) {
  abortCsvRead();
  const runToken = activeRunToken;
  const controller = new AbortController();
  activeAbortController = controller;

  const { url, readId, editMaxFileSize = 10, previewRows = 8 } = data || {};
  const parsedCap = Number(editMaxFileSize);
  const maxEditableBytes = (Number.isFinite(parsedCap) && parsedCap > 0 ? parsedCap : 10) * 1_000_000;
  let headMeta = {
    resolvedUrl: url,
    size: null,
    acceptRanges: false,
    isUncompressed: true,
    fileName: deriveRemoteFileName(url),
    lastModified: null,
    prefetchedFirst: null,
  };

  try {
    postFn({
      cmd: 'read_progress',
      readId,
      phase: 'probing',
      status: -1,
      bytesLoaded: 0,
      totalSize: null,
      fileName: headMeta.fileName,
      lastModified: null,
      remoteMode: null,
    });

    let headRejected = false;
    let explicitNoRanges = false;

    // Step 1: Lightweight HEAD probe (skip for known archive/GET-only endpoints; if HEAD fails/405/blocked, fall through)
    if (!shouldSkipHeadProbe(url)) {
      try {
        const headRes = await fetchFn(url, { method: 'HEAD', signal: controller.signal });
        if (runToken !== activeRunToken || controller.signal.aborted) return;
        if (headRes.ok) {
          const contentEncoding = (headRes.headers?.get?.('content-encoding') || '').toLowerCase();
          const headContentType = (headRes.headers?.get?.('content-type') || '').toLowerCase();
          const isUncompressed = !contentEncoding || contentEncoding === 'identity';
          const rawAcceptRanges = (headRes.headers?.get?.('accept-ranges') || '').toLowerCase();
          if (rawAcceptRanges === 'none') explicitNoRanges = true;
          // Accept-Ranges is not CORS-safelisted (AWS S3 & Azure Blob omit it from Expose-Headers);
          // treat omitted header as range-eligible unless server explicitly declares "none".
          const acceptRanges = !explicitNoRanges;
          const rawSize = parseContentLength(headRes.headers?.get?.('content-length'));
          const size = (rawSize !== null && rawSize > 0) ? rawSize : null;
          const resolvedUrl = headRes.url || url;
          const fileName = deriveFileNameFromResolvedUrl(resolvedUrl, headRes.headers?.get?.('content-disposition') || '', url);
          const lastModified = parseHeaderLastModified(headRes.headers?.get?.('last-modified'));
          const isArchive = /\b(?:zip|gzip|x-gzip)\b/.test(headContentType) || /\.(?:zip|gz)$/i.test(fileName);
          headMeta = {
            resolvedUrl,
            size,
            acceptRanges,
            isUncompressed: isUncompressed && !isArchive,
            fileName,
            lastModified,
            prefetchedFirst: null,
          };
        } else if (headRes.status === 403 || headRes.status === 405) {
          headRejected = true;
        }
      } catch {
        if (runToken !== activeRunToken || controller.signal.aborted) return;
      }
    }

    // Step 1b: GET Range probe for presigned-GET redirect hosts (e.g. Dataverse) where HEAD is unsupported/403
    if (headMeta.size === null && (shouldProbeViaRange(url) || headRejected)) {
      try {
        const rowsPerChunk = Math.max(1, Math.floor(Number(previewRows) || 100));
        const probeBytes = Math.min(CHUNK_SIZE, Math.max(REMOTE_MIN_RANGE_BYTES, rowsPerChunk * 4096));
        const probeRes = await fetchFn(url, {
          method: 'GET',
          headers: { Range: `bytes=0-${probeBytes - 1}` },
          cache: 'no-store',
          signal: controller.signal,
        });
        if (runToken !== activeRunToken || controller.signal.aborted) return;
        if (probeRes.status === 206) {
          const contentEncoding = (probeRes.headers?.get?.('content-encoding') || '').toLowerCase();
          const contentType = probeRes.headers?.get?.('content-type') || '';
          const contentDisposition = probeRes.headers?.get?.('content-disposition') || '';
          const cr = parseContentRange(probeRes.headers?.get?.('content-range'));
          const isUncompressed = !contentEncoding || contentEncoding === 'identity';
          const resolvedUrl = probeRes.url || url;
          const fileName = deriveFileNameFromResolvedUrl(resolvedUrl, contentDisposition, url);
          const isArchive = /\b(?:zip|gzip|x-gzip)\b/i.test(contentType) || /\.(?:zip|gz)$/i.test(fileName);
          if (cr && cr.start === 0 && cr.total !== null && cr.total > maxEditableBytes && isUncompressed && !isArchive) {
            const bytes = new Uint8Array(await probeRes.arrayBuffer());
            if (runToken !== activeRunToken || controller.signal.aborted) return;
            const expectedLen = cr.end - cr.start + 1;
            if (bytes.byteLength === expectedLen) {
              headMeta = {
                resolvedUrl,
                size: cr.total,
                acceptRanges: true,
                isUncompressed: true,
                fileName,
                lastModified: parseHeaderLastModified(probeRes.headers?.get?.('last-modified')),
                prefetchedFirst: { ok: true, bytes, contentType, contentDisposition },
              };
            }
          } else {
            try { await probeRes.body?.cancel?.(); } catch {}
          }
        } else {
          try { await probeRes.body?.cancel?.(); } catch {}
        }
      } catch {
        if (runToken !== activeRunToken || controller.signal.aborted) return;
      }
    }

    // Step 1c: Metadata API fallback for hosts (e.g. Zenodo, S3 buckets) whose CORS policy
    // omits Content-Length / Content-Range from Access-Control-Expose-Headers while supporting HTTP 206 Range.
    if (headMeta.size === null && headMeta.isUncompressed && !shouldSkipHeadProbe(url)) {
      try {
        const originMeta = await probeKnownOriginMetadata(url, fetchFn, controller.signal);
        if (runToken !== activeRunToken || controller.signal.aborted) return;
        if (originMeta && originMeta.size > 0) {
          const resolvedName = originMeta.fileName || headMeta.fileName;
          const isArchive = /\.(?:zip|gz)$/i.test(resolvedName);
          headMeta = {
            ...headMeta,
            size: originMeta.size,
            acceptRanges: !isArchive && !explicitNoRanges,
            isUncompressed: !isArchive,
            fileName: resolvedName,
            lastModified: originMeta.lastModified ?? headMeta.lastModified,
          };
        }
      } catch {
        if (runToken !== activeRunToken || controller.signal.aborted) return;
      }
    }

    // Step 2: Tier A (O(1) HTTP Byte-Range Sampling) when host serves large uncompressed raw bytes
    if (headMeta.size !== null && headMeta.size > maxEditableBytes && headMeta.acceptRanges && headMeta.isUncompressed) {
      const tierARes = await loadRemoteCsvRange(data, headMeta, runToken, controller, postFn, fetchFn);
      if (tierARes?.handled || runToken !== activeRunToken || controller.signal.aborted) return;
    }

    // Step 3: Tier B (Universal ReadableStream + AbortController cutoff)
    await loadRemoteCsvStream(data, headMeta, runToken, controller, postFn, fetchFn);
  } finally {
    if (activeAbortController === controller) activeAbortController = null;
  }
}

async function parseIndexedRangeBytes(bytes, session) {
  const dec = TextCodec.createDecoder({ encoding: session.encoding });
  const text = dec.decodeSlice(bytes, true);
  if (!text) return [];
  const parser = new CsvParser({
    delimiter: session.sep,
    trimUnquotedWhitespace: Boolean(session.trimUnquoted),
    preserveQuotedEmpty: Boolean(session.preserveQuotedEmpty),
    commentChar: session.commentChar,
    escapeChar: session.escapeChar,
    encoding: session.encoding,
  });
  return parser.parseChunk(text, true);
}

async function indexLocalCsv(data, postFn = postWorkerMessage) {
  abortCsvRead();
  const runToken = activeRunToken;
  const {
    file, readId, stride: rawStride = DEFAULT_INDEX_STRIDE,
    trimUnquoted, preserveQuotedEmpty = false, commentChar = '', escapeChar = '"',
    encodingOverride = null, delimiterOverride = null,
  } = data || {};
  const fileSize = file?.size || 0;
  const stride = Math.max(1, Math.floor(Number(rawStride) || DEFAULT_INDEX_STRIDE));
  const hasExplicitDelimiter = Boolean(delimiterOverride);
  let sep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : ',';

  if (!file || fileSize === 0) {
    const emptyRows = [['']];
    postFn({
      cmd: 'index_ready',
      readId,
      sep,
      encoding: encodingOverride ? String(encodingOverride).toLowerCase() : 'utf-8',
      hasBom: false,
      eol: null,
      stride,
      firstBlockRows: emptyRows,
      totalRows: 1,
      colCount: 1,
      indexedBlocks: 1,
      status: 1.0,
      isComplete: true,
    });
    postFn({
      cmd: 'index_complete',
      readId,
      totalRows: 1,
      colCount: 1,
      indexedBlocks: 1,
      sep,
      encoding: encodingOverride ? String(encodingOverride).toLowerCase() : 'utf-8',
      hasBom: false,
      eol: null,
    });
    return;
  }

  // Read slice 0 to detect encoding, BOM length, delimiter, and EOL
  const firstEnd = Math.min(fileSize, INDEX_SLICE_BYTES);
  const firstBytes = await readSliceBytes(file.slice(0, firstEnd));
  if (runToken !== activeRunToken) return;

  const sampleDecoder = TextCodec.createDecoder({ encoding: encodingOverride });
  const sampleLen = Math.min(firstBytes.byteLength, 65536);
  const sampleText = sampleDecoder.decodeSlice(firstBytes.subarray(0, sampleLen), firstEnd >= fileSize && sampleLen >= firstBytes.byteLength);
  const encoding = sampleDecoder.encoding;
  const hasBom = sampleDecoder.hasBom;
  sep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : SeparatorDetector.detect(sampleText);
  const eol = LineTerminatorDetector.detect(sampleText);
  const bomBytes = hasBom
    ? (encoding === 'utf-8' ? 3 : ((encoding === 'utf-16le' || encoding === 'utf-16be') ? 2 : 0))
    : 0;

  const isUtf16 = encoding === 'utf-16le' || encoding === 'utf-16be';
  const isLE = encoding === 'utf-16le';
  const isShiftJis = encoding === 'shift_jis';
  const isGb18030 = encoding === 'gb18030';
  const unitSize = isUtf16 ? 2 : 1;
  const quoteCode = 0x22;
  const sepCode = sep.charCodeAt(0);
  const isBackslashEscape = escapeChar === '\\';
  const escapeCode = 0x5C;

  let commentCodes = null;
  if (commentChar && commentChar.length > 0) {
    if (isUtf16) {
      commentCodes = new Uint16Array(commentChar.length);
      for (let k = 0; k < commentChar.length; k++) commentCodes[k] = commentChar.charCodeAt(k);
    } else {
      commentCodes = new TextEncoder().encode(commentChar);
    }
  }

  let cpCap = 1024;
  let checkpoints = new Float64Array(cpCap);
  let cpCount = 1;
  checkpoints[0] = bomBytes;

  const pushCheckpoint = (bytePos) => {
    if (cpCount >= cpCap) {
      cpCap *= 2;
      const grown = new Float64Array(cpCap);
      grown.set(checkpoints);
      checkpoints = grown;
    }
    checkpoints[cpCount++] = bytePos;
  };

  const session = {
    readId,
    runToken,
    file,
    fileSize,
    sep,
    encoding,
    hasBom,
    eol,
    bomBytes,
    trimUnquoted: Boolean(trimUnquoted),
    preserveQuotedEmpty: Boolean(preserveQuotedEmpty),
    commentChar,
    escapeChar,
    stride,
    isComplete: false,
    get checkpoints() { return checkpoints; },
    get cpCount() { return cpCount; },
  };
  activeIndexSession = session;

  let inQuotes = false;
  let escaped = false;
  let pendingCR = false;
  let hasContentOnRow = false;
  let atRowStart = true;
  let inComment = false;
  let commentMatched = 0;
  const commentStartPositions = commentCodes ? new Float64Array(commentCodes.length) : null;
  let colsInRow = 1;
  let maxCols = 1;
  let totalRows = 0;
  let hasCarryByte = false;
  let carryByte = 0;
  let mbState = 0;
  let mbLeadPos = 0;

  const scanSlice = (bytes, sliceStartOffset) => {
    let i = sliceStartOffset === 0 ? bomBytes : 0;
    const len = bytes.byteLength;

    if (isUtf16) {
      if (hasCarryByte && i < len) {
        const b0 = carryByte;
        const b1 = bytes[i];
        const absPos = sliceStartOffset - 1;
        hasCarryByte = false;
        i += 1;
        const code = isLE ? (b0 | (b1 << 8)) : ((b0 << 8) | b1);
        processUnit(code, absPos);
      }
      for (; i + 1 < len; i += 2) {
        const code = isLE ? (bytes[i] | (bytes[i + 1] << 8)) : ((bytes[i] << 8) | bytes[i + 1]);
        processUnit(code, sliceStartOffset + i);
      }
      if (i < len) {
        hasCarryByte = true;
        carryByte = bytes[i];
      }
      return;
    }

    if (isShiftJis) {
      for (; i < len; i++) {
        const b = bytes[i];
        if (mbState === 1) {
          mbState = 0;
          if ((b >= 0x40 && b <= 0x7E) || (b >= 0x80 && b <= 0xFC)) {
            processUnit(0xFFFD, mbLeadPos);
            continue;
          }
          processUnit(0xFFFD, mbLeadPos);
        }
        if ((b >= 0x81 && b <= 0x9F) || (b >= 0xE0 && b <= 0xFC)) {
          mbState = 1;
          mbLeadPos = sliceStartOffset + i;
          continue;
        }
        processUnit(b, sliceStartOffset + i);
      }
      return;
    }

    if (isGb18030) {
      for (; i < len; i++) {
        const b = bytes[i];
        if (mbState === 1) {
          if (b >= 0x40 && b <= 0xFE && b !== 0x7F) {
            mbState = 0;
            processUnit(0xFFFD, mbLeadPos);
            continue;
          }
          if (b >= 0x30 && b <= 0x39) {
            mbState = 2;
            continue;
          }
          mbState = 0;
          processUnit(0xFFFD, mbLeadPos);
        } else if (mbState === 2) {
          if (b >= 0x81 && b <= 0xFE) {
            mbState = 3;
            continue;
          }
          mbState = 0;
          processUnit(0xFFFD, mbLeadPos);
        } else if (mbState === 3) {
          mbState = 0;
          if (b >= 0x30 && b <= 0x39) {
            processUnit(0xFFFD, mbLeadPos);
            continue;
          }
          processUnit(0xFFFD, mbLeadPos);
        }
        if (b >= 0x81 && b <= 0xFE) {
          mbState = 1;
          mbLeadPos = sliceStartOffset + i;
          continue;
        }
        processUnit(b, sliceStartOffset + i);
      }
      return;
    }

    for (; i < len; i++) {
      processUnit(bytes[i], sliceStartOffset + i);
    }
  };

  function processNormalUnit(code, absPos) {
    if (inQuotes) {
      hasContentOnRow = true;
      if (escaped) {
        escaped = false;
      } else if (isBackslashEscape && code === escapeCode) {
        escaped = true;
      } else if (code === quoteCode) {
        inQuotes = false;
      }
      return;
    }

    if (escaped) {
      escaped = false;
      hasContentOnRow = true;
      if (
        code === sepCode || code === quoteCode || code === escapeCode
        || code === 0x6E || code === 0x72 || code === 0x74
      ) {
        return;
      }
    }

    if (isBackslashEscape && code === escapeCode) {
      escaped = true;
      hasContentOnRow = true;
    } else if (code === quoteCode) {
      inQuotes = true;
      hasContentOnRow = true;
    } else if (code === sepCode) {
      colsInRow++;
      hasContentOnRow = true;
    } else if (code === 0x0A || code === 0x0D) {
      totalRows++;
      if (colsInRow > maxCols) maxCols = colsInRow;
      colsInRow = 1;
      hasContentOnRow = false;
      atRowStart = true;
      commentMatched = 0;
      if (code === 0x0D) pendingCR = true;
      if (totalRows % stride === 0) {
        pushCheckpoint(absPos + unitSize);
      }
    } else {
      hasContentOnRow = true;
    }
  }

  function processUnit(code, absPos) {
    if (pendingCR) {
      pendingCR = false;
      if (code === 0x0A) {
        if (totalRows % stride === 0 && cpCount > 1 && checkpoints[cpCount - 1] === absPos) {
          checkpoints[cpCount - 1] = absPos + unitSize;
        }
        return;
      }
    }

    if (inComment) {
      if (code === 0x0A || code === 0x0D) {
        inComment = false;
        atRowStart = true;
        commentMatched = 0;
        hasContentOnRow = false;
        colsInRow = 1;
        if (code === 0x0D) pendingCR = true;
      }
      return;
    }

    if (commentCodes && !inQuotes && atRowStart) {
      if (commentMatched === 0 && code !== sepCode && (code === 0x20 || code === 0x09)) {
        hasContentOnRow = true;
        return;
      }
      if (code === commentCodes[commentMatched]) {
        commentStartPositions[commentMatched] = absPos;
        commentMatched++;
        if (commentMatched === commentCodes.length) {
          inComment = true;
          atRowStart = false;
          commentMatched = 0;
          hasContentOnRow = false;
        }
        return;
      }
      atRowStart = false;
      if (commentMatched > 0) {
        const matched = commentMatched;
        commentMatched = 0;
        for (let k = 0; k < matched; k++) {
          processNormalUnit(commentCodes[k], commentStartPositions[k]);
        }
      }
    } else {
      atRowStart = false;
    }

    processNormalUnit(code, absPos);
  }

  let offset = 0;
  let readyEmitted = false;
  let lastProgressAt = Date.now();

  while (offset < fileSize && runToken === activeRunToken) {
    const sliceStart = offset;
    let bytes;
    if (offset === 0) {
      bytes = firstBytes;
      offset = firstEnd;
    } else {
      const nextEnd = Math.min(fileSize, offset + INDEX_SLICE_BYTES);
      bytes = await readSliceBytes(file.slice(offset, nextEnd));
      if (runToken !== activeRunToken) return;
      offset = nextEnd;
    }

    scanSlice(bytes, sliceStart);
    const isEof = offset >= fileSize;

    if (isEof) {
      if (mbState !== 0) {
        mbState = 0;
        processUnit(0xFFFD, mbLeadPos);
      }
      if (commentMatched > 0 && commentCodes) {
        const matched = commentMatched;
        commentMatched = 0;
        atRowStart = false;
        for (let k = 0; k < matched; k++) {
          processNormalUnit(commentCodes[k], commentStartPositions[k]);
        }
      }
      if (hasContentOnRow) {
        totalRows++;
        if (colsInRow > maxCols) maxCols = colsInRow;
      }
      if (totalRows === 0) totalRows = 1;
      const expectedBlocks = Math.max(1, Math.ceil(totalRows / stride));
      while (cpCount > expectedBlocks || (cpCount > 1 && checkpoints[cpCount - 1] >= fileSize)) cpCount--;
      session.isComplete = true;
    }

    // Emit instant first paint as soon as block 0 boundary is finalized (or EOF reached)
    if (!readyEmitted && (cpCount > 1 || isEof)) {
      readyEmitted = true;
      const block0End = cpCount > 1 ? checkpoints[1] : fileSize;
      const block0Bytes = block0End <= firstBytes.byteLength
        ? firstBytes.subarray(checkpoints[0], block0End)
        : await readSliceBytes(file.slice(checkpoints[0], block0End));
      if (runToken !== activeRunToken) return;
      let firstBlockRows = await parseIndexedRangeBytes(block0Bytes, session);
      if (firstBlockRows.length === 0) firstBlockRows = [['']];
      for (let r = 0; r < firstBlockRows.length; r++) {
        if (firstBlockRows[r].length > maxCols) maxCols = firstBlockRows[r].length;
      }
      const finalizedBlocks = isEof ? cpCount : Math.max(1, cpCount - 1);
      postFn({
        cmd: 'index_ready',
        readId,
        sep,
        encoding,
        hasBom,
        eol,
        stride,
        firstBlockRows,
        totalRows: Math.max(totalRows, firstBlockRows.length),
        colCount: maxCols,
        indexedBlocks: finalizedBlocks,
        status: Math.min(1.0, offset / fileSize),
        isComplete: isEof,
      });
      lastProgressAt = Date.now();
    } else if (readyEmitted && !isEof) {
      const now = Date.now();
      if (now - lastProgressAt >= 120) {
        lastProgressAt = now;
        postFn({
          cmd: 'index_progress',
          readId,
          totalRows,
          colCount: maxCols,
          indexedBlocks: Math.max(1, cpCount - 1),
          status: Math.min(0.99, offset / fileSize),
        });
      }
    }
  }

  if (runToken !== activeRunToken) return;

  postFn({
    cmd: 'index_complete',
    readId,
    totalRows,
    colCount: maxCols,
    indexedBlocks: cpCount,
    sep,
    encoding,
    hasBom,
    eol,
  });
}

async function fetchIndexedBlock(data, postFn = postWorkerMessage) {
  const { readId, blockIndex } = data || {};
  const session = activeIndexSession;
  if (!session || session.readId !== readId) return;
  if (!Number.isInteger(blockIndex) || blockIndex < 0) return;

  const finalizedBlocks = session.isComplete ? session.cpCount : Math.max(1, session.cpCount - 1);
  if (blockIndex >= finalizedBlocks) return;

  const startByte = session.checkpoints[blockIndex];
  const endByte = (blockIndex + 1 < session.cpCount) ? session.checkpoints[blockIndex + 1] : session.fileSize;
  const runToken = session.runToken;

  const bytes = await readSliceBytes(session.file.slice(startByte, endByte));
  if (runToken !== activeRunToken || !activeIndexSession || activeIndexSession.readId !== readId) return;

  const rows = await parseIndexedRangeBytes(bytes, session);
  postFn({
    cmd: 'block_loaded',
    readId,
    blockIndex,
    startRow: blockIndex * session.stride,
    rows,
  });
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('message', (event) => {
    const cmd = event.data?.cmd;
    if (cmd === 'read') {
      loadCsv(event.data.data);
    } else if (cmd === 'read_url') {
      loadRemoteCsv(event.data.data);
    } else if (cmd === 'index_local') {
      indexLocalCsv(event.data.data);
    } else if (cmd === 'fetch_block') {
      fetchIndexedBlock(event.data.data);
    } else if (cmd === 'abort') {
      abortCsvRead();
    }
  });
}

export { loadCsv, loadCsvViewOnly, loadRemoteCsv, indexLocalCsv, fetchIndexedBlock, abortCsvRead };
