import {
  CsvParser,
  CsvChunkWriter,
  SeparatorDetector,
  TextCodec,
  LineTerminatorDetector,
  normalizeDelimiter,
  normalizeQuoteChar,
  normalizeEscapeMode,
  normalizeNullToken,
  normalizeCommentChar,
  normalizePreserveQuotedEmptyMode,
  parseSepDirectiveLine,
  detectMetadataHeaderPrefix,
  detectQuotedEmptyStrings,
} from '../core/Csv.ts';
import { PREVIEW_GAP_CELL } from '../core/Dataframe.ts';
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

function abortCsvRead({ keepIndexSession = false } = {}) {
  activeRunToken++;
  if (!keepIndexSession || !activeIndexSession?.isComplete) {
    activeIndexSession = null;
  }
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
  const quote = parserOpts.quoteChar !== undefined ? normalizeQuoteChar(parserOpts.quoteChar) : '"';
  const runParse = (src) => {
    const parser = new CsvParser(parserOpts);
    return { rows: parser.parseChunk(src, true), unbalanced: parser.endedInQuotes };
  };
  const resA = runParse(baseText);
  if (!quote || !baseText.includes(quote)) return resA.rows;

  const scoreA = scorePreviewCandidate(resA.rows, expectedCols, isEndOfFile);
  const unbalancedA = isEndOfFile ? resA.unbalanced : false;
  const brokenLeadRow = isEndOfFile
    && expectedCols > 1
    && resA.rows.length > 1
    && resA.rows[0].length !== expectedCols
    && resA.rows[0].some((cell) => cell.includes(quote));

  if (
    !unbalancedA
    && !brokenLeadRow
    && expectedCols > 1
    && scoreA.evalCount >= Math.min(rowsPerChunk, 3)
    && scoreA.matchRatio >= 0.9
  ) {
    return resA.rows;
  }

  const resB = runParse(quote + baseText);
  if (resB.rows.length <= 1) return resA.rows;

  const scoreB = scorePreviewCandidate(resB.rows, expectedCols, isEndOfFile);
  const unbalancedB = isEndOfFile ? resB.unbalanced : false;

  const preferB =
    (isEndOfFile && (unbalancedA || brokenLeadRow) && !unbalancedB && scoreB.matchRatio >= scoreA.matchRatio)
    || (scoreB.matchRatio > scoreA.matchRatio + 0.15)
    || (scoreB.matchRatio >= scoreA.matchRatio && scoreB.exactMatches > scoreA.exactMatches * 1.5 && scoreB.exactMatches >= 2);

  if (!preferB) return resA.rows;
  return isEndOfFile ? resB.rows.slice(1) : resB.rows;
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

function buildParserOpts(sep, encoding, opts = {}) {
  return {
    delimiter: sep,
    quoteChar: opts.quoteChar !== undefined ? normalizeQuoteChar(opts.quoteChar) : '"',
    trimUnquotedWhitespace: Boolean(opts.trimUnquoted),
    preserveQuotedEmpty: Boolean(opts.preserveQuotedEmpty),
    commentChar: normalizeCommentChar(opts.commentChar),
    nullToken: normalizeNullToken(opts.nullToken),
    escapeMode: normalizeEscapeMode(opts.escapeMode),
    encoding,
  };
}

function parseMaxEditableBytes(editMaxFileSize = 10) {
  const parsedCap = Number(editMaxFileSize);
  return (Number.isFinite(parsedCap) && parsedCap > 0 ? parsedCap : 10) * 1_000_000;
}

function isArchiveResponse(contentType, fileName) {
  return /\b(?:zip|gzip|x-gzip)\b/i.test(contentType || '') || /\.(?:zip|gz)$/i.test(fileName || '');
}

function emitProgress(postFn, readId, phase, status, bytesLoaded, totalSize, fileName, lastModified, remoteMode) {
  postFn({ cmd: 'read_progress', readId, phase, status, bytesLoaded, totalSize, fileName, lastModified, remoteMode });
}

function emitNetworkError(postFn, readId, url, err, fallbackMsg, activeArchiveType = null) {
  const isOffline = globalThis.navigator?.onLine === false;
  const errMsg = String(err?.message || '');
  const isArchiveError = Boolean(activeArchiveType) && !isOffline && !/network|fetch|connection|socket|abort|offline/i.test(errMsg);
  postFn({
    cmd: 'read_error',
    readId,
    code: isOffline ? 'offline' : (isArchiveError ? 'unsupported_archive' : 'cors_or_network'),
    message: err?.message || fallbackMsg,
    url,
  });
}

function createStreamAssembler(data, postFn) {
  const { readId, encodingOverride = null, delimiterOverride = null } = data;
  const hasExplicitDelimiter = Boolean(delimiterOverride);
  const quoteChar = data.quoteChar !== undefined ? normalizeQuoteChar(data.quoteChar) : '"';
  const escapeMode = normalizeEscapeMode(data.escapeMode);
  const commentChar = normalizeCommentChar(data.commentChar);
  const parseSepDirective = Boolean(data.parseSepDirective);
  const skipMetadataHeaders = Boolean(data.skipMetadataHeaders);
  const preserveMode = normalizePreserveQuotedEmptyMode(data.preserveQuotedEmptyMode ?? data.preserveQuotedEmpty);
  const decoder = TextCodec.createDecoder({ encoding: encodingOverride });
  let sep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : ',';
  let sepDetected = hasExplicitDelimiter;
  let preserveQuotedEmpty = preserveMode === 'on';
  let preserveResolved = preserveMode !== 'auto';
  let firstTextChecked = false;
  let preambleBuf = '';
  let preambleLines = 0;
  let metadataRowsSkipped = 0;
  let eol = null;
  let eolDetected = false;
  let parser = null;
  let pendingRows = [];
  let pendingOffset = 0;
  let iteration = 0;
  let totalRowsEmitted = 0;
  let totalRowsParsed = 0;
  let headerColCount = 0;
  let firstChunkEmitted = false;
  let completionEmitted = false;

  const createParser = () => new CsvParser(buildParserOpts(sep, decoder.encoding, { ...data, quoteChar, commentChar, preserveQuotedEmpty }));

  const compact = () => {
    if (pendingOffset >= pendingRows.length) {
      pendingRows = [];
      pendingOffset = 0;
    } else if (pendingOffset > 10000) {
      pendingRows = pendingRows.slice(pendingOffset);
      pendingOffset = 0;
    }
  };

  const emit = (rows, isFirst, isComplete, currentStatus, extra = null, transfer = null) => {
    if (isFirst) activeIndexSession = null;
    iteration++;
    totalRowsEmitted += rows.length;
    if (isComplete) completionEmitted = true;
    const msg = {
      cmd: 'chunk_loaded',
      readId,
      status: isComplete ? 1.0 : currentStatus,
      chunk: rows,
      chunkId: iteration,
      isFirstChunk: isFirst,
      isComplete,
      viewOnly: false,
      sep,
      encoding: decoder.encoding,
      hasBom: decoder.hasBom,
      eol,
      preserveQuotedEmpty,
      ...(isFirst && metadataRowsSkipped > 0 ? { metadataRowsSkipped } : null),
      rowCount: totalRowsEmitted,
      ...(extra || {}),
    };
    if (transfer) postFn(msg, transfer);
    else postFn(msg);
  };

  const feed = (bytes, isFinal) => {
    let rawText = decoder.decode(bytes, isFinal);
    if (!firstTextChecked) {
      if (skipMetadataHeaders) {
        if (rawText.length > 0) {
          preambleBuf += rawText;
          for (let k = 0; k < rawText.length; k++) {
            const c = rawText.charCodeAt(k);
            if (c === 10 || (c === 13 && rawText.charCodeAt(k + 1) !== 10)) preambleLines++;
          }
        }
        if (!isFinal && preambleBuf.length < 16384 && preambleLines < 20) {
          return;
        }
        rawText = preambleBuf;
        preambleBuf = '';
      }
      if (rawText.length > 0 || isFinal) {
        firstTextChecked = true;
        if (parseSepDirective && rawText.length > 0) {
          const dir = parseSepDirectiveLine(rawText);
          if (dir) {
            if (!hasExplicitDelimiter) {
              sep = dir.delimiter;
              sepDetected = true;
            }
            rawText = rawText.slice(dir.bodyStart);
          }
        }
        if (skipMetadataHeaders && rawText.length > 0) {
          const meta = detectMetadataHeaderPrefix(rawText, {
            delimiter: sepDetected ? sep : null,
            quoteChar,
            escapeMode,
            commentChar,
          });
          if (meta.skippedRows > 0) {
            metadataRowsSkipped = meta.skippedRows;
            rawText = rawText.slice(meta.bodyStart);
          }
          if (!sepDetected && meta.detectedDelimiter) {
            sep = meta.detectedDelimiter;
            sepDetected = true;
          }
        }
      }
    }
    if (rawText.length > 0) {
      if (!sepDetected) {
        sep = SeparatorDetector.detect(rawText, undefined, quoteChar, commentChar);
        sepDetected = true;
        if (parser) parser = createParser();
      }
      if (!preserveResolved) {
        preserveQuotedEmpty = detectQuotedEmptyStrings(rawText, sep, quoteChar);
        preserveResolved = true;
        if (parser) parser = createParser();
      }
      if (!eolDetected) {
        const detectedEol = LineTerminatorDetector.detect(rawText, quoteChar, sep, commentChar);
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

  const flush = (currentStatus, { isFinal = false, firstTarget = FIRST_CHUNK_TARGET, extra = null } = {}) => {
    if (!firstChunkEmitted) {
      const available = pendingRows.length - pendingOffset;
      if (available >= firstTarget || isFinal) {
        const chunkSize = (!isFinal && available > firstTarget) ? firstTarget : available;
        const firstChunkRows = pendingRows.slice(pendingOffset, pendingOffset + chunkSize);
        pendingOffset += chunkSize;
        firstChunkEmitted = true;
        const outRows = (firstChunkRows.length === 0 && isFinal) ? [[]] : firstChunkRows;
        emit(outRows, true, isFinal && pendingOffset >= pendingRows.length, currentStatus, extra);
      }
    }

    while (firstChunkEmitted && (pendingRows.length - pendingOffset >= STREAM_BATCH_ROWS || (isFinal && pendingRows.length > pendingOffset))) {
      const remaining = pendingRows.length - pendingOffset;
      const chunkSize = isFinal ? remaining : STREAM_BATCH_ROWS;
      const chunkRows = pendingRows.slice(pendingOffset, pendingOffset + chunkSize);
      pendingOffset += chunkSize;
      emit(chunkRows, false, isFinal && pendingOffset >= pendingRows.length, currentStatus, extra);
    }

    if (isFinal && !completionEmitted) {
      emit([], !firstChunkEmitted, true, 1.0, extra);
      firstChunkEmitted = true;
    }

    compact();
  };

  return {
    get sep() { return sep; },
    get encoding() { return decoder.encoding; },
    get totalRowsParsed() { return totalRowsParsed; },
    get headerColCount() { return headerColCount; },
    get firstChunkEmitted() { return firstChunkEmitted; },
    feed,
    forceFlushParser() {
      if (!firstTextChecked && preambleBuf.length > 0) {
        feed(new Uint8Array(0), true);
        return;
      }
      if (!parser) return;
      const forced = parser.parseChunk('', true);
      for (let r = 0; r < forced.length; r++) pendingRows.push(forced[r]);
      totalRowsParsed += forced.length;
    },
    capPending(maxTotalRows) {
      const allowedPending = Math.max(0, maxTotalRows - totalRowsEmitted);
      if (pendingRows.length - pendingOffset > allowedPending) {
        pendingRows = pendingRows.slice(pendingOffset, pendingOffset + allowedPending);
        pendingOffset = 0;
      }
    },
    drainRemaining() {
      const remaining = pendingOffset > 0 ? pendingRows.slice(pendingOffset) : pendingRows;
      pendingRows = [];
      pendingOffset = 0;
      return remaining;
    },
    flush,
    emit,
  };
}

function computeSampleWindow(iteration, totalChunks, fileSize, windowSize, encoding) {
  let startOffset = iteration === 1
    ? 0
    : (iteration === totalChunks
      ? Math.max(0, fileSize - windowSize)
      : Math.floor((iteration - 1) * (fileSize / totalChunks)));
  if (iteration > 1 && (encoding === 'utf-16le' || encoding === 'utf-16be')) {
    startOffset -= startOffset % 2;
  }
  const endOffset = (iteration === totalChunks && totalChunks > 1)
    ? fileSize
    : Math.min(fileSize, startOffset + windowSize);
  return { startOffset, endOffset };
}

function decodeSampleSlice(bytes, startOffset, endOffset, fileSize, decoder, sep, expectedCols, rowsPerChunk, parserData) {
  const sliceBytes = (startOffset > 0 && decoder.encoding === 'utf-8') ? skipUtf8ContinuationBytes(bytes) : bytes;
  const isEndOfFile = endOffset >= fileSize;
  let text = decoder.decodeSlice(sliceBytes, isEndOfFile);
  const quoteChar = parserData.quoteChar !== undefined ? normalizeQuoteChar(parserData.quoteChar) : '"';
  const commentChar = normalizeCommentChar(parserData.commentChar);
  let resolvedSep = sep;
  let metadataRowsSkipped = 0;
  if (startOffset === 0 && parserData.parseSepDirective && text) {
    const dir = parseSepDirectiveLine(text);
    if (dir) {
      if (resolvedSep === null || resolvedSep === undefined) resolvedSep = dir.delimiter;
      text = text.slice(dir.bodyStart);
    }
  }
  if (startOffset === 0 && parserData.skipMetadataHeaders && text) {
    const meta = detectMetadataHeaderPrefix(text, {
      delimiter: resolvedSep,
      quoteChar,
      escapeMode: normalizeEscapeMode(parserData.escapeMode),
      commentChar,
    });
    if (meta.skippedRows > 0) {
      metadataRowsSkipped = meta.skippedRows;
      text = text.slice(meta.bodyStart);
    }
    if ((resolvedSep === null || resolvedSep === undefined) && meta.detectedDelimiter) {
      resolvedSep = meta.detectedDelimiter;
    }
  }
  resolvedSep = resolvedSep ?? (text ? SeparatorDetector.detect(text, undefined, quoteChar, commentChar) : ',');
  const preserveMode = normalizePreserveQuotedEmptyMode(parserData.preserveQuotedEmptyMode ?? parserData.preserveQuotedEmpty);
  const preserveQuotedEmpty = (startOffset === 0 && preserveMode === 'auto')
    ? detectQuotedEmptyStrings(text, resolvedSep, quoteChar)
    : (preserveMode === 'on');
  const eol = text ? LineTerminatorDetector.detect(text, quoteChar, resolvedSep, commentChar) : null;
  if (!text) return { sep: resolvedSep, eol, preserveQuotedEmpty, metadataRowsSkipped, matrix: [] };
  const parserOpts = buildParserOpts(resolvedSep, decoder.encoding, { ...parserData, quoteChar, commentChar, preserveQuotedEmpty });
  const matrix = startOffset > 0
    ? parseJumpedPreviewSlice(text, parserOpts, expectedCols, isEndOfFile, rowsPerChunk)
    : new CsvParser(parserOpts).parseChunk(text, true);
  return { sep: resolvedSep, eol, preserveQuotedEmpty, metadataRowsSkipped, matrix };
}

function trimSampleChunk(matrix, iteration, totalChunks, rowsPerChunk, fallbackCols = 1) {
  let rows = iteration === 1
    ? matrix.slice(0, rowsPerChunk)
    : (iteration === totalChunks
      ? matrix.slice(-rowsPerChunk)
      : (matrix.length > 1 ? matrix.slice(1, rowsPerChunk + 1) : matrix.slice(0, rowsPerChunk)));
  if (iteration === 1 && rows.length === 0) rows = [[]];
  else if (iteration !== 1) rows.unshift(new Array(rows[0]?.length || fallbackCols || 1).fill(PREVIEW_GAP_CELL));
  return rows;
}

function emitEmptyLocalChunk(postFn, readId, viewOnly, sep, encoding, extra = null) {
  postFn({
    cmd: 'chunk_loaded', readId, status: 1.0, chunk: [[]], chunkId: 1,
    isFirstChunk: true, isComplete: true, viewOnly, sep, encoding, hasBom: false, eol: null, rowCount: 0,
    ...extra,
  });
}

async function loadCsv(data, postFn = postWorkerMessage) {
  if (data.viewOnly) return loadCsvViewOnly(data, postFn);
  abortCsvRead();
  const runToken = activeRunToken;
  const { file, readId } = data;
  const fileSize = file?.size || 0;
  const assembler = createStreamAssembler(data, postFn);

  if (!file || fileSize === 0) {
    emitEmptyLocalChunk(postFn, readId, false, assembler.sep, assembler.encoding);
    return;
  }

  let offset = 0;
  while (offset < fileSize && runToken === activeRunToken) {
    const nextSize = Math.min(CHUNK_SIZE, fileSize - offset);
    const slice = file.slice(offset, offset + nextSize);
    offset += nextSize;
    const isFileReadComplete = offset >= fileSize;
    const bytes = await readSliceBytes(slice);
    if (runToken !== activeRunToken) return;
    assembler.feed(bytes, isFileReadComplete);
    assembler.flush(Math.min(1.0, offset / fileSize), { isFinal: isFileReadComplete });
  }
}

async function runSampledPreview(opts) {
  const { data, fileSize, runToken, postFn, defaultChunks = 1, defaultRows = 100, concurrency = 1, trackRowCount = false, readWindow, buildExtra, onError } = opts;
  const { readId, previewChunks = defaultChunks, previewRows = defaultRows, encodingOverride = null, delimiterOverride = null } = data;
  const totalChunks = Math.max(1, Math.floor(Number(previewChunks) || 1));
  const rowsPerChunk = Math.max(1, Math.floor(Number(previewRows) || 100));
  const explicitSep = delimiterOverride ? normalizeDelimiter(delimiterOverride) : null;
  const decoder = TextCodec.createDecoder({ encoding: encodingOverride });
  let encoding = decoder.encoding;
  let encodingConfirmed = decoder.isConfirmed;
  let sep = explicitSep ?? ',';
  let eol = null;
  let resolvedPreserveEmpty = normalizePreserveQuotedEmptyMode(data.preserveQuotedEmptyMode ?? data.preserveQuotedEmpty) === 'on';
  let metadataRowsSkipped = 0;
  let expectedCols = 1;
  let totalRowsEmitted = 0;

  const parse = (isFirst) => (bytes, s, e) => {
    const sliceDecoder = isFirst
      ? decoder
      : TextCodec.createDecoder({ encoding, fatalExplicit: !encodingConfirmed });
    const sliceData = isFirst
      ? data
      : { ...data, preserveQuotedEmpty: resolvedPreserveEmpty, preserveQuotedEmptyMode: resolvedPreserveEmpty ? 'on' : 'off' };
    const parsed = decodeSampleSlice(bytes, s, e, fileSize, sliceDecoder, isFirst ? explicitSep : sep, expectedCols, rowsPerChunk, sliceData);
    if (isFirst || (!encodingConfirmed && sliceDecoder.isConfirmed)) {
      encoding = sliceDecoder.encoding;
      encodingConfirmed = sliceDecoder.isConfirmed;
    }
    return parsed;
  };

  const emitChunk = (chunkId, rows) => {
    const isFirst = chunkId === 1;
    if (isFirst) activeIndexSession = null;
    totalRowsEmitted += rows.length;
    postFn({
      cmd: 'chunk_loaded', readId, status: chunkId / totalChunks, chunk: rows, chunkId,
      isFirstChunk: isFirst, isComplete: chunkId === totalChunks, viewOnly: true,
      sep, encoding, hasBom: encoding === 'utf-8' ? decoder.hasBom : false, eol,
      preserveQuotedEmpty: resolvedPreserveEmpty,
      ...(isFirst && metadataRowsSkipped > 0 ? { metadataRowsSkipped } : null),
      rowCount: trackRowCount ? totalRowsEmitted : 0,
      sampledChunks: chunkId, totalChunks, dividerCount: isFirst ? 0 : 1,
      ...(buildExtra ? buildExtra() : null),
    });
  };

  const first = await readWindow(1, totalChunks, rowsPerChunk, encoding, parse(true));
  if (!first || first.stop || runToken !== activeRunToken) return first?.result ?? { handled: true };

  ({ sep, eol } = first.parsed);
  resolvedPreserveEmpty = Boolean(first.parsed.preserveQuotedEmpty);
  metadataRowsSkipped = Number(first.parsed.metadataRowsSkipped) || 0;
  expectedCols = computeExpectedColCount(first.parsed.matrix);
  const firstRows = trimSampleChunk(first.parsed.matrix, 1, totalChunks, rowsPerChunk);
  const headerColCount = firstRows[0]?.length || 1;
  emitChunk(1, firstRows);
  if (totalChunks === 1 || runToken !== activeRunToken) return { handled: true };

  const pendingQueue = Array.from({ length: totalChunks - 1 }, (_, idx) => idx + 2);
  const completed = new Map();
  let nextToEmit = 2;
  let failedErr = null;

  const workerLoop = async () => {
    while (pendingQueue.length > 0 && runToken === activeRunToken && !failedErr) {
      const iter = pendingQueue.shift();
      try {
        const res = await readWindow(iter, totalChunks, rowsPerChunk, encoding, parse(false));
        if (!res || res.stop || runToken !== activeRunToken || failedErr) return;
        completed.set(iter, trimSampleChunk(res.parsed.matrix, iter, totalChunks, rowsPerChunk, headerColCount));
        while (completed.has(nextToEmit) && runToken === activeRunToken) {
          const rows = completed.get(nextToEmit);
          completed.delete(nextToEmit);
          emitChunk(nextToEmit++, rows);
        }
      } catch (err) {
        if (!failedErr) {
          failedErr = err;
          onError?.(err);
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, pendingQueue.length) }, workerLoop));
  return { handled: true, error: failedErr };
}

async function loadCsvViewOnly(data, postFn = postWorkerMessage) {
  abortCsvRead();
  const runToken = activeRunToken;
  const { file, readId, encodingOverride = null, delimiterOverride = null } = data;
  const fileSize = file?.size || 0;

  if (!file || fileSize === 0) {
    const sep = delimiterOverride ? normalizeDelimiter(delimiterOverride) : ',';
    const encoding = TextCodec.createDecoder({ encoding: encodingOverride }).encoding;
    emitEmptyLocalChunk(postFn, readId, true, sep, encoding, { sampledChunks: 0, totalChunks: 0, dividerCount: 0, bytesLoaded: 0 });
    return;
  }

  let bytesLoaded = 0;
  await runSampledPreview({
    data, fileSize, runToken, postFn, concurrency: 1,
    readWindow: async (iter, totalChunks, _rowsPerChunk, encoding, parseBytes) => {
      const { startOffset, endOffset } = computeSampleWindow(iter, totalChunks, fileSize, CHUNK_SIZE, encoding);
      const bytes = await readSliceBytes(file.slice(startOffset, endOffset));
      if (runToken !== activeRunToken) return { stop: true };
      bytesLoaded += bytes.byteLength;
      return { parsed: parseBytes(bytes, startOffset, endOffset) };
    },
    buildExtra: () => ({ bytesLoaded }),
  });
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
  const { url, readId, previewRows = 8 } = data;
  const fileSize = headMeta.size;
  const rangeUrl = headMeta.resolvedUrl || url;
  const rowsPerChunkHint = Math.max(1, Math.floor(Number(previewRows) || 100));
  let remoteChunkBytes = Math.min(CHUNK_SIZE, Math.max(REMOTE_MIN_RANGE_BYTES, rowsPerChunkHint * 4096));
  let bytesTransferred = 0;
  let fileName = headMeta.fileName;

  emitProgress(postFn, readId, 'sampling', 0, 0, fileSize, fileName, headMeta.lastModified, 'range');

  const outcome = await runSampledPreview({
    data,
    fileSize,
    runToken,
    postFn,
    defaultChunks: 8,
    defaultRows: 8,
    concurrency: REMOTE_RANGE_CONCURRENCY,
    trackRowCount: true,
    readWindow: async (iter, totalChunks, rowsPerChunk, encoding, parseBytes) => {
      let { startOffset, endOffset } = computeSampleWindow(iter, totalChunks, fileSize, remoteChunkBytes, encoding);
      const res = (iter === 1 && headMeta.prefetchedFirst?.bytes?.byteLength === endOffset)
        ? headMeta.prefetchedFirst
        : await fetchRemoteRange(fetchFn, rangeUrl, url, startOffset, endOffset, fileSize, controller.signal);
      if (runToken !== activeRunToken || controller.signal.aborted) return { stop: true, result: { handled: true } };
      if (!res.ok) {
        if (iter === 1) return { stop: true, result: { fallbackToStream: true } };
        throw res.error || new Error(`Range request failed (${res.reason || 'unknown'})`);
      }

      bytesTransferred += res.bytes.byteLength;
      if (iter === 1) {
        const dispName = parseContentDispositionFilename(res.contentDisposition);
        if (dispName) fileName = dispName;
        if (looksLikeHtml(res.bytes, res.contentType)) {
          postFn({ cmd: 'read_error', readId, code: 'html_response', url, contentType: res.contentType });
          return { stop: true, result: { handled: true } };
        }
      }

      let parsed = parseBytes(res.bytes, startOffset, endOffset);
      const minNeeded = (iter === 1 || iter === totalChunks) ? rowsPerChunk + 1 : rowsPerChunk + 2;
      const canWiden = remoteChunkBytes < CHUNK_SIZE && (iter === totalChunks && iter > 1 ? startOffset > 0 : endOffset < fileSize);
      if (parsed.matrix.length < minNeeded && canWiden) {
        if (iter === 1) remoteChunkBytes = CHUNK_SIZE;
        ({ startOffset, endOffset } = computeSampleWindow(iter, totalChunks, fileSize, CHUNK_SIZE, encoding));
        const wide = await fetchRemoteRange(fetchFn, rangeUrl, url, startOffset, endOffset, fileSize, controller.signal);
        if (runToken !== activeRunToken || controller.signal.aborted) return { stop: true, result: { handled: true } };
        if (wide.ok) {
          bytesTransferred += wide.bytes.byteLength;
          parsed = parseBytes(wide.bytes, startOffset, endOffset);
        }
      }
      return { parsed };
    },
    buildExtra: () => ({
      fileName,
      totalSize: fileSize,
      lastModified: headMeta.lastModified,
      remoteMode: 'range',
      truncated: false,
      bytesTransferred,
    }),
    onError: () => {
      if (runToken === activeRunToken && !controller.signal.aborted) {
        try { controller.abort(); } catch {}
      }
    },
  });

  if (outcome?.error && runToken === activeRunToken) {
    emitNetworkError(postFn, readId, url, outcome.error, 'Failed while sampling remote byte ranges.');
    return { handled: true };
  }
  return outcome;
}

async function loadRemoteCsvStream(data, headMeta, runToken, controller, postFn, fetchFn) {
  const { url, readId, editMaxFileSize = 10, previewChunks = 8, previewRows = 8 } = data;
  const maxEditableBytes = parseMaxEditableBytes(editMaxFileSize);
  let fileName = headMeta?.fileName || deriveRemoteFileName(url);
  let lastModified = headMeta?.lastModified ?? null;

  emitProgress(postFn, readId, 'streaming', -1, 0, headMeta?.size ?? null, fileName, lastModified, 'stream');

  let res;
  try {
    res = await fetchFn(url, { method: 'GET', signal: controller.signal });
  } catch (err) {
    if (runToken !== activeRunToken || err?.name === 'AbortError' || controller.signal.aborted) return;
    emitNetworkError(postFn, readId, url, err, 'Failed to fetch remote URL.');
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

  const assembler = createStreamAssembler(data, postFn);
  let bytesReceived = 0;
  let rawChunks = knownOversized ? null : [];
  let truncated = false;
  let lastProgressAt = 0;

  const buildStreamExtra = (extra = null) => ({
    viewOnly: Boolean(extra?.viewOnly),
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
  });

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
      async cancel() { bufferedDone = true; },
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
            emitProgress(postFn, readId, 'streaming', -1, 0, knownTotalSize, fileName, lastModified, 'stream');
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
          if (assembler.totalRowsParsed === 0) {
            const allowed = Math.max(1, maxEditableBytes - prevBytes);
            assembler.feed(value.subarray(0, Math.min(value.byteLength, allowed)), false);
            if (assembler.totalRowsParsed === 0) assembler.forceFlushParser();
          }
          try { controller.abort(); } catch {}
          try { await reader.cancel(); } catch {}
          break;
        }

        if (rawChunks !== null) rawChunks.push(value);
        assembler.feed(value, false);

        if (knownOversized && assembler.totalRowsParsed >= targetPreviewRows) {
          assembler.capPending(targetPreviewRows);
          truncated = true;
          try { controller.abort(); } catch {}
          try { await reader.cancel(); } catch {}
          break;
        }

        const currentStatus = knownTotalSize && knownTotalSize > 0
          ? Math.min(0.99, bytesReceived / knownTotalSize)
          : -1;
        assembler.flush(currentStatus, {
          firstTarget: knownOversized ? Math.min(FIRST_CHUNK_TARGET, targetPreviewRows) : FIRST_CHUNK_TARGET,
          extra: buildStreamExtra({ viewOnly: knownOversized, knownOversized }),
        });

        if (!assembler.firstChunkEmitted) {
          const now = Date.now();
          if (now - lastProgressAt >= 120) {
            lastProgressAt = now;
            emitProgress(postFn, readId, 'streaming', currentStatus, bytesReceived, knownTotalSize, fileName, lastModified, 'stream');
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
      emitNetworkError(postFn, readId, url, err, 'Network error while reading remote CSV stream.', activeArchiveType);
      return;
    }
  }

  if (runToken !== activeRunToken) return;

  if (truncated) {
    if (knownTotalSize !== null && (knownTotalSize < bytesReceived || (!knownOversized && knownTotalSize <= maxEditableBytes))) {
      knownTotalSize = null;
    }
    const remaining = assembler.drainRemaining();
    const colCount = assembler.headerColCount || remaining[0]?.length || 1;
    remaining.push(new Array(colCount).fill(PREVIEW_GAP_CELL));

    assembler.emit(remaining, !assembler.firstChunkEmitted, true, 1.0, buildStreamExtra({
      viewOnly: true,
      truncated: true,
      knownOversized: Boolean(knownOversized),
      dividerCount: 1,
      remoteMode: 'stream-truncated',
      totalSize: knownTotalSize,
    }));
    return;
  }

  // Complete editable load (<= maxEditableBytes)
  assembler.feed(new Uint8Array(0), true);
  const remaining = assembler.drainRemaining();
  const cachedBytes = rawChunks ? concatUint8Arrays(rawChunks, bytesReceived) : null;
  const transfer = cachedBytes ? [cachedBytes.buffer] : null;
  const outRows = (!assembler.firstChunkEmitted && remaining.length === 0) ? [[]] : remaining;

  assembler.emit(outRows, !assembler.firstChunkEmitted, true, 1.0, buildStreamExtra({
    viewOnly: false,
    truncated: false,
    remoteMode: 'stream',
    totalSize: bytesReceived,
    cachedBytes,
  }), transfer);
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

function extractProbeHeaders(res, url) {
  const contentEncoding = (res.headers?.get?.('content-encoding') || '').toLowerCase();
  const contentType = res.headers?.get?.('content-type') || '';
  const contentDisposition = res.headers?.get?.('content-disposition') || '';
  const isUncompressed = !contentEncoding || contentEncoding === 'identity';
  const resolvedUrl = res.url || url;
  const fileName = deriveFileNameFromResolvedUrl(resolvedUrl, contentDisposition, url);
  const isArchive = isArchiveResponse(contentType, fileName);
  const lastModified = parseHeaderLastModified(res.headers?.get?.('last-modified'));
  return { contentType, contentDisposition, isUncompressed, resolvedUrl, fileName, isArchive, lastModified };
}

async function loadRemoteCsv(data, postFn = postWorkerMessage, fetchFn = globalThis.fetch) {
  abortCsvRead({ keepIndexSession: true });
  const runToken = activeRunToken;
  const controller = new AbortController();
  activeAbortController = controller;

  const { url, readId, editMaxFileSize = 10, previewRows = 8 } = data || {};
  const maxEditableBytes = parseMaxEditableBytes(editMaxFileSize);
  let headMeta = {
    resolvedUrl: url, size: null, acceptRanges: false, isUncompressed: true,
    fileName: deriveRemoteFileName(url), lastModified: null, prefetchedFirst: null,
  };

  try {
    emitProgress(postFn, readId, 'probing', -1, 0, null, headMeta.fileName, null, null);

    let headRejected = false;
    let explicitNoRanges = false;

    // Step 1: Lightweight HEAD probe (skip for known archive/GET-only endpoints; if HEAD fails/405/blocked, fall through)
    if (!shouldSkipHeadProbe(url)) {
      try {
        const headRes = await fetchFn(url, { method: 'HEAD', signal: controller.signal });
        if (runToken !== activeRunToken || controller.signal.aborted) return;
        if (headRes.ok) {
          const h = extractProbeHeaders(headRes, url);
          if ((headRes.headers?.get?.('accept-ranges') || '').toLowerCase() === 'none') explicitNoRanges = true;
          const rawSize = parseContentLength(headRes.headers?.get?.('content-length'));
          headMeta = {
            resolvedUrl: h.resolvedUrl,
            size: (rawSize !== null && rawSize > 0) ? rawSize : null,
            acceptRanges: !explicitNoRanges,
            isUncompressed: h.isUncompressed && !h.isArchive,
            fileName: h.fileName,
            lastModified: h.lastModified,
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
          method: 'GET', headers: { Range: `bytes=0-${probeBytes - 1}` }, cache: 'no-store', signal: controller.signal,
        });
        if (runToken !== activeRunToken || controller.signal.aborted) return;
        if (probeRes.status === 206) {
          const h = extractProbeHeaders(probeRes, url);
          const cr = parseContentRange(probeRes.headers?.get?.('content-range'));
          if (cr && cr.start === 0 && cr.total !== null && cr.total > maxEditableBytes && h.isUncompressed && !h.isArchive) {
            const bytes = new Uint8Array(await probeRes.arrayBuffer());
            if (runToken !== activeRunToken || controller.signal.aborted) return;
            if (bytes.byteLength === cr.end - cr.start + 1) {
              headMeta = {
                resolvedUrl: h.resolvedUrl, size: cr.total, acceptRanges: true, isUncompressed: true,
                fileName: h.fileName, lastModified: h.lastModified,
                prefetchedFirst: { ok: true, bytes, contentType: h.contentType, contentDisposition: h.contentDisposition },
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
          const isArchive = isArchiveResponse('', resolvedName);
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

function parseIndexedRangeBytes(bytes, session) {
  const dec = TextCodec.createDecoder({
    encoding: session.encoding,
    fatalExplicit: !session.encodingConfirmed,
  });
  const text = dec.decodeSlice(bytes, true);
  if (!session.encodingConfirmed && dec.isConfirmed) {
    session.encoding = dec.encoding;
    session.hasBom = dec.encoding === 'utf-8' ? session.hasBom : false;
    session.encodingConfirmed = true;
  }
  if (!text) return [];
  return new CsvParser(buildParserOpts(session.sep, session.encoding, session)).parseChunk(text, true);
}

function advanceByteOffsetByRecords(bytes, startByte, recordCount, encoding, quoteChar, escapeMode, sep) {
  if (recordCount <= 0 || startByte >= bytes.byteLength) return startByte;
  const isUtf16 = encoding === 'utf-16le' || encoding === 'utf-16be';
  const isLE = encoding === 'utf-16le';
  const unitSize = isUtf16 ? 2 : 1;
  const quoteCode = quoteChar ? quoteChar.charCodeAt(0) : -1;
  const sepCode = sep ? sep.charCodeAt(0) : 0x2C;
  const isBackslash = escapeMode === 'backslash' || escapeMode === 'backslash_c';
  const len = bytes.byteLength;
  let inQuotes = false;
  let atFieldStart = true;
  let escaped = false;
  let pendingCR = false;
  let pendingEscapedCR = false;
  let rowsDone = 0;

  for (let i = startByte; i + unitSize <= len; i += unitSize) {
    const code = isUtf16
      ? (isLE ? (bytes[i] | (bytes[i + 1] << 8)) : ((bytes[i] << 8) | bytes[i + 1]))
      : bytes[i];
    if (pendingCR) {
      pendingCR = false;
      if (code === 0x0A) {
        if (rowsDone >= recordCount) return i + unitSize;
        continue;
      }
      if (rowsDone >= recordCount) return i;
    }
    if (pendingEscapedCR) {
      pendingEscapedCR = false;
      if (code === 0x0A) continue;
    }
    if (inQuotes) {
      if (escaped) { escaped = false; continue; }
      if (isBackslash && code === 0x5C) { escaped = true; continue; }
      if (code === quoteCode) {
        const nextPos = i + unitSize;
        if (nextPos + unitSize <= len) {
          const nextCode = isUtf16
            ? (isLE ? (bytes[nextPos] | (bytes[nextPos + 1] << 8)) : ((bytes[nextPos] << 8) | bytes[nextPos + 1]))
            : bytes[nextPos];
          if (nextCode === quoteCode) { i += unitSize; continue; }
        }
        inQuotes = false;
      }
      continue;
    }
    if (escaped) {
      escaped = false;
      if (code === 0x0D) pendingEscapedCR = true;
      continue;
    }
    if (isBackslash && code === 0x5C) {
      escaped = true;
      atFieldStart = false;
    } else if (quoteCode >= 0 && code === quoteCode && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
    } else if (code === sepCode) {
      atFieldStart = true;
    } else if (code === 0x0A || code === 0x0D) {
      rowsDone++;
      atFieldStart = true;
      if (code === 0x0D) {
        pendingCR = true;
      } else if (rowsDone >= recordCount) {
        return i + unitSize;
      }
    } else {
      atFieldStart = false;
    }
  }
  return len;
}

async function indexLocalCsv(data, postFn = postWorkerMessage) {
  abortCsvRead();
  const runToken = activeRunToken;
  const {
    file, readId, stride: rawStride = DEFAULT_INDEX_STRIDE,
    trimUnquoted, preserveQuotedEmpty: rawPreserveQuotedEmpty = false,
    preserveQuotedEmptyMode: rawPreserveMode,
    escapeMode: rawEscapeMode = 'rfc',
    quoteChar: rawQuoteChar,
    nullToken: rawNullToken = '',
    commentChar: rawCommentChar = '',
    parseSepDirective = false,
    skipMetadataHeaders = false,
    encodingOverride = null, delimiterOverride = null,
  } = data || {};
  const escapeMode = normalizeEscapeMode(rawEscapeMode);
  const quoteChar = rawQuoteChar !== undefined ? normalizeQuoteChar(rawQuoteChar) : '"';
  const nullToken = normalizeNullToken(rawNullToken);
  const commentChar = normalizeCommentChar(rawCommentChar);
  const preserveMode = normalizePreserveQuotedEmptyMode(rawPreserveMode ?? rawPreserveQuotedEmpty);
  const fileSize = file?.size || 0;
  const stride = Math.max(1, Math.floor(Number(rawStride) || DEFAULT_INDEX_STRIDE));
  const hasExplicitDelimiter = Boolean(delimiterOverride);
  let sep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : ',';

  if (!file || fileSize === 0) {
    const encoding = encodingOverride ? String(encodingOverride).toLowerCase() : 'utf-8';
    const preserveQuotedEmpty = preserveMode === 'on';
    const base = { readId, sep, encoding, hasBom: false, eol: null, preserveQuotedEmpty, totalRows: 1, colCount: 1, indexedBlocks: 1 };
    postFn({ cmd: 'index_ready', ...base, stride, firstBlockRows: [['']], status: 1.0, isComplete: true });
    postFn({ cmd: 'index_complete', ...base });
    return;
  }

  // Read slice 0 to detect encoding, BOM length, sep= directive, delimiter, and EOL
  const firstEnd = Math.min(fileSize, INDEX_SLICE_BYTES);
  const firstBytes = await readSliceBytes(file.slice(0, firstEnd));
  if (runToken !== activeRunToken) return;

  const sampleDecoder = TextCodec.createDecoder({ encoding: encodingOverride });
  const sampleLen = Math.min(firstBytes.byteLength, 65536);
  const sampleText = sampleDecoder.decodeSlice(firstBytes.subarray(0, sampleLen), firstEnd >= fileSize && sampleLen >= firstBytes.byteLength);
  let encoding = sampleDecoder.encoding;
  let hasBom = sampleDecoder.hasBom;
  const encodingConfirmed = sampleDecoder.isConfirmed;
  const bomBytes = hasBom
    ? (encoding === 'utf-8' ? 3 : ((encoding === 'utf-16le' || encoding === 'utf-16be') ? 2 : 0))
    : 0;

  let contentStartByte = bomBytes;
  let sampleBody = sampleText;
  let sepFromDirective = null;
  if (parseSepDirective && sampleText) {
    const dir = parseSepDirectiveLine(sampleText);
    if (dir) {
      sepFromDirective = dir.delimiter;
      const bomCharOffset = sampleText.charCodeAt(0) === 0xFEFF ? 1 : 0;
      const dirLineStr = sampleText.slice(bomCharOffset, dir.bodyStart);
      contentStartByte = bomBytes + TextCodec.encode(dirLineStr, encoding, false).bytes.byteLength;
      sampleBody = sampleText.slice(dir.bodyStart);
    }
  }

  let metadataRowsSkipped = 0;
  let sepFromMeta = null;
  if (skipMetadataHeaders && sampleBody) {
    const explicitOrDirSep = hasExplicitDelimiter ? normalizeDelimiter(delimiterOverride) : sepFromDirective;
    const meta = detectMetadataHeaderPrefix(sampleBody, {
      delimiter: explicitOrDirSep,
      quoteChar,
      escapeMode,
      commentChar,
    });
    if (meta.skippedRows > 0) {
      metadataRowsSkipped = meta.skippedRows;
      const bodyBomOff = sampleBody.charCodeAt(0) === 0xFEFF ? 1 : 0;
      const skippedStr = sampleBody.slice(bodyBomOff, meta.bodyStart);
      const encRes = TextCodec.encode(skippedStr, encoding, false);
      if (!encRes.fallbackUsed && !skippedStr.includes('\uFFFD')) {
        contentStartByte += encRes.bytes.byteLength;
      } else {
        const byteSep = explicitOrDirSep ?? meta.detectedDelimiter ?? ',';
        contentStartByte = advanceByteOffsetByRecords(firstBytes, contentStartByte, metadataRowsSkipped, encoding, quoteChar, escapeMode, byteSep);
      }
      sampleBody = sampleBody.slice(meta.bodyStart);
    }
    if (!explicitOrDirSep && meta.detectedDelimiter) {
      sepFromMeta = meta.detectedDelimiter;
    }
  }

  sep = hasExplicitDelimiter
    ? normalizeDelimiter(delimiterOverride)
    : (sepFromDirective ?? sepFromMeta ?? SeparatorDetector.detect(sampleBody, undefined, quoteChar, commentChar));
  const eol = LineTerminatorDetector.detect(sampleBody, quoteChar, sep, commentChar);
  const preserveQuotedEmpty = preserveMode === 'auto'
    ? detectQuotedEmptyStrings(sampleBody, sep, quoteChar)
    : (preserveMode === 'on');

  const isUtf16 = encoding === 'utf-16le' || encoding === 'utf-16be';
  const isLE = encoding === 'utf-16le';
  let isShiftJis = encoding === 'shift_jis';
  let isGb18030 = encoding === 'gb18030';
  const unitSize = isUtf16 ? 2 : 1;
  const quoteCode = quoteChar ? quoteChar.charCodeAt(0) : -1;
  const backslashCode = 0x5C;
  const isBackslashEscape = escapeMode === 'backslash' || escapeMode === 'backslash_c';
  const trimUnquotedFlag = Boolean(trimUnquoted);
  const sepCode = sep.charCodeAt(0);
  const commentCodes = commentChar ? Array.from(commentChar, c => c.charCodeAt(0)) : null;

  let cpCap = 1024;
  let checkpoints = new Float64Array(cpCap);
  let cpCount = 1;
  checkpoints[0] = Math.min(contentStartByte, fileSize);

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
    quoteChar,
    nullToken,
    commentChar,
    encoding,
    hasBom,
    encodingConfirmed,
    eol,
    bomBytes,
    trimUnquoted: Boolean(trimUnquoted),
    preserveQuotedEmpty,
    escapeMode,
    stride,
    isComplete: false,
    get checkpoints() { return checkpoints; },
    get cpCount() { return cpCount; },
  };
  activeIndexSession = session;

  let inQuotes = false;
  let pendingQuote = false;
  let atFieldStart = true;
  let atLineStart = true;
  let inCommentLine = false;
  let commentMatchIdx = 0;
  let escaped = false;
  let pendingCR = false;
  let pendingEscapedCR = false;
  let hasContentOnRow = false;
  let colsInRow = 1;
  let maxCols = 1;
  let totalRows = 0;
  let hasCarryByte = false;
  let carryByte = 0;
  let mbState = 0;
  let mbLeadPos = 0;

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
    if (pendingEscapedCR) {
      pendingEscapedCR = false;
      if (code === 0x0A) return;
    }
    if (commentCodes) {
      if (inCommentLine) {
        if (code === 0x0A || code === 0x0D) {
          inCommentLine = false;
          atLineStart = true;
          atFieldStart = true;
          hasContentOnRow = false;
          if (code === 0x0D) pendingCR = true;
        }
        return;
      }
      if (atLineStart && !inQuotes && !escaped) {
        if (commentMatchIdx === 0 && (code === 0x20 || (code === 0x09 && sepCode !== 0x09))) {
          hasContentOnRow = true;
          if (!trimUnquotedFlag) atFieldStart = false;
          return;
        }
        if (code === commentCodes[commentMatchIdx]) {
          commentMatchIdx++;
          if (commentMatchIdx === commentCodes.length) {
            inCommentLine = true;
            atLineStart = false;
            commentMatchIdx = 0;
            hasContentOnRow = false;
          }
          return;
        }
        if (commentMatchIdx > 0) {
          // Previously matched partial comment prefix (e.g. single '/' when commentChar='//') was actual cell content
          commentMatchIdx = 0;
          hasContentOnRow = true;
          atFieldStart = false;
        }
        atLineStart = false;
      }
    }
    if (inQuotes) {
      if (!pendingQuote) {
        if (escaped) {
          escaped = false;
          return;
        }
        if (code !== quoteCode) {
          if (isBackslashEscape && code === backslashCode) escaped = true;
          return;
        }
        pendingQuote = true;
        return;
      }
      pendingQuote = false;
      if (code === quoteCode) return;
      inQuotes = false;
    }
    if (escaped) {
      escaped = false;
      if (code === sepCode || (quoteCode >= 0 && code === quoteCode) || code === backslashCode || code === 0x0A || code === 0x0D) {
        hasContentOnRow = true;
        if (code === 0x0D) pendingEscapedCR = true;
        return;
      }
    }
    if (isBackslashEscape && code === backslashCode) {
      escaped = true;
      hasContentOnRow = true;
      atFieldStart = false;
      atLineStart = false;
    } else if (quoteCode >= 0 && code === quoteCode && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      atLineStart = false;
      hasContentOnRow = true;
    } else if (code === sepCode) {
      colsInRow++;
      hasContentOnRow = true;
      atFieldStart = true;
      atLineStart = false;
    } else if (code === 0x0A || code === 0x0D) {
      totalRows++;
      if (colsInRow > maxCols) maxCols = colsInRow;
      colsInRow = 1;
      hasContentOnRow = false;
      atFieldStart = true;
      atLineStart = true;
      if (code === 0x0D) pendingCR = true;
      if (totalRows % stride === 0) pushCheckpoint(absPos + unitSize);
    } else {
      hasContentOnRow = true;
      atLineStart = false;
      if (atFieldStart && (!trimUnquotedFlag || (code !== 0x20 && code !== 0x09))) {
        atFieldStart = false;
      }
    }
  }

  let probeDecoder = null;
  let hasPendingProbe = false;

  const syncSessionEncoding = () => {
    if (encoding === session.encoding && hasBom === session.hasBom) return;
    encoding = session.encoding;
    hasBom = session.hasBom;
    isShiftJis = encoding === 'shift_jis';
    isGb18030 = encoding === 'gb18030';
  };

  const probeBytesFrom = (bytes, startIdx, isEof) => {
    probeDecoder ||= TextCodec.createDecoder({ encoding: 'utf-8', fatalExplicit: true });
    const probeEnd = Math.min(bytes.byteLength, startIdx + 16384);
    const probeIsFinal = isEof && probeEnd >= bytes.byteLength;
    probeDecoder.decode(bytes.subarray(startIdx, probeEnd), probeIsFinal);
    if (probeDecoder.isConfirmed) {
      session.encoding = probeDecoder.encoding;
      session.hasBom = probeDecoder.encoding === 'utf-8' ? session.hasBom : false;
      session.encodingConfirmed = true;
      probeDecoder = null;
      hasPendingProbe = false;
    } else {
      hasPendingProbe = true;
    }
  };

  const scanShiftJis = (bytes, sliceStartOffset, startIdx) => {
    const len = bytes.byteLength;
    for (let i = startIdx; i < len; i++) {
      const b = bytes[i];
      if (mbState === 1) {
        mbState = 0;
        processUnit(0xFFFD, mbLeadPos);
        if ((b >= 0x40 && b <= 0x7E) || (b >= 0x80 && b <= 0xFC)) continue;
      }
      if ((b >= 0x81 && b <= 0x9F) || (b >= 0xE0 && b <= 0xFC)) {
        mbState = 1;
        mbLeadPos = sliceStartOffset + i;
        continue;
      }
      processUnit(b, sliceStartOffset + i);
    }
  };

  const scanGb18030 = (bytes, sliceStartOffset, startIdx) => {
    const len = bytes.byteLength;
    for (let i = startIdx; i < len; i++) {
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
        processUnit(0xFFFD, mbLeadPos);
        if (b >= 0x30 && b <= 0x39) continue;
      }
      if (b >= 0x81 && b <= 0xFE) {
        mbState = 1;
        mbLeadPos = sliceStartOffset + i;
        continue;
      }
      processUnit(b, sliceStartOffset + i);
    }
  };

  const scanSlice = (bytes, sliceStartOffset, isEof) => {
    let i = sliceStartOffset === 0 ? Math.min(contentStartByte, bytes.byteLength) : 0;
    const len = bytes.byteLength;

    if (isUtf16) {
      if (hasCarryByte && i < len) {
        const b0 = carryByte;
        const b1 = bytes[i];
        hasCarryByte = false;
        i += 1;
        processUnit(isLE ? (b0 | (b1 << 8)) : ((b0 << 8) | b1), sliceStartOffset - 1);
      }
      for (; i + 1 < len; i += 2) {
        processUnit(isLE ? (bytes[i] | (bytes[i + 1] << 8)) : ((bytes[i] << 8) | bytes[i + 1]), sliceStartOffset + i);
      }
      if (i < len) {
        hasCarryByte = true;
        carryByte = bytes[i];
      }
      return;
    }

    if (isShiftJis) { scanShiftJis(bytes, sliceStartOffset, i); return; }
    if (isGb18030) { scanGb18030(bytes, sliceStartOffset, i); return; }

    while (i < len) {
      const checkHigh = !session.encodingConfirmed && !hasPendingProbe;
      if (inQuotes && !pendingQuote && !escaped) {
        if (checkHigh) {
          if (isBackslashEscape) {
            while (i < len) {
              const b = bytes[i];
              if (b >= 0x80 || b === quoteCode || b === backslashCode) break;
              i++;
            }
          } else {
            while (i < len) {
              const b = bytes[i];
              if (b >= 0x80 || b === quoteCode) break;
              i++;
            }
          }
        } else if (isBackslashEscape) {
          while (i < len) {
            const b = bytes[i];
            if (b === quoteCode || b === backslashCode) break;
            i++;
          }
        } else {
          while (i < len && bytes[i] !== quoteCode) i++;
        }
        if (i >= len) return;
      } else if (!inQuotes && !atFieldStart && !pendingCR && !pendingEscapedCR && !escaped && !isBackslashEscape && !inCommentLine && !atLineStart) {
        if (checkHigh) {
          while (i < len) {
            const b = bytes[i];
            if (b >= 0x80 || b === sepCode || b === 0x0A || b === 0x0D) break;
            i++;
          }
        } else {
          while (i < len) {
            const b = bytes[i];
            if (b === sepCode || b === 0x0A || b === 0x0D) break;
            i++;
          }
        }
        if (i >= len) return;
      }

      const b = bytes[i];
      if (checkHigh && b >= 0x80) {
        probeBytesFrom(bytes, i, isEof);
        syncSessionEncoding();
        if (isShiftJis) { scanShiftJis(bytes, sliceStartOffset, i); return; }
        if (isGb18030) { scanGb18030(bytes, sliceStartOffset, i); return; }
      }
      processUnit(b, sliceStartOffset + i);
      i++;
    }
  };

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

    const isEof = offset >= fileSize;
    if (!session.encodingConfirmed && hasPendingProbe) {
      probeBytesFrom(bytes, 0, isEof);
    }
    syncSessionEncoding();

    scanSlice(bytes, sliceStart, isEof);

    if (isEof) {
      if (mbState !== 0) {
        mbState = 0;
        processUnit(0xFFFD, mbLeadPos);
      }
      if (!inCommentLine && (hasContentOnRow || commentMatchIdx > 0)) {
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
      let firstBlockRows = parseIndexedRangeBytes(block0Bytes, session);
      syncSessionEncoding();
      if (firstBlockRows.length === 0) firstBlockRows = [['']];
      for (let r = 0; r < firstBlockRows.length; r++) {
        if (firstBlockRows[r].length > maxCols) maxCols = firstBlockRows[r].length;
      }
      const finalizedBlocks = isEof ? cpCount : Math.max(1, cpCount - 1);
      postFn({
        cmd: 'index_ready',
        readId,
        sep,
        encoding: session.encoding,
        hasBom: session.hasBom,
        eol,
        preserveQuotedEmpty: session.preserveQuotedEmpty,
        ...(metadataRowsSkipped > 0 ? { metadataRowsSkipped } : null),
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
          encoding: session.encoding,
          hasBom: session.hasBom,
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
    encoding: session.encoding,
    hasBom: session.hasBom,
    eol,
    preserveQuotedEmpty: session.preserveQuotedEmpty,
    ...(metadataRowsSkipped > 0 ? { metadataRowsSkipped } : null),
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

  const bytes = await readSliceBytes(session.file.slice(startByte, endByte));
  if (activeIndexSession !== session || session.readId !== readId) return;

  const rows = parseIndexedRangeBytes(bytes, session);
  postFn({
    cmd: 'block_loaded',
    readId,
    blockIndex,
    startRow: blockIndex * session.stride,
    rows,
    encoding: session.encoding,
    hasBom: session.hasBom,
  });
}

function createWriteWorkerHandler(postFn = postWorkerMessage) {
  let activeWriteId = 0;
  let activeWriter = null;

  return function handleWriteWorkerMessage(payload) {
    const { cmd, data } = payload || {};

    if (cmd === 'write_abort') {
      if (!data?.writeId || data.writeId === activeWriteId) {
        activeWriteId = 0;
        activeWriter = null;
      }
      return;
    }

    if (cmd === 'write_init') {
      activeWriteId = Number(data?.writeId) || 0;
      activeWriter = new CsvChunkWriter(data?.dialect, {
        preferBinaryUtf8: data?.preferBinaryUtf8 !== false,
      });
      postFn({ cmd: 'write_ready', writeId: activeWriteId });
      return;
    }

    if (cmd === 'write_chunk') {
      const writeId = Number(data?.writeId) || 0;
      if (!activeWriter || writeId !== activeWriteId) return;

      const chunkIndex = Number(data?.chunkIndex) || 0;
      const isFirst = Boolean(data?.isFirst);
      const isLast = Boolean(data?.isLast);

      try {
        const res = activeWriter.encodeChunk(data?.rows || [], { isFirst, isLast });
        if (res.needsRestart) {
          activeWriteId = 0;
          activeWriter = null;
          postFn({
            cmd: 'write_fallback',
            writeId,
            chunkIndex,
            unrepresentableSample: res.unrepresentableSample,
          });
          return;
        }

        if (isLast) {
          activeWriteId = 0;
          activeWriter = null;
        }

        let outPayload = res.payload;
        let transfer;
        if (res.isBinary && outPayload instanceof Uint8Array) {
          if (outPayload.byteOffset !== 0 || outPayload.byteLength !== outPayload.buffer.byteLength) {
            outPayload = outPayload.slice();
          }
          transfer = [outPayload.buffer];
        }

        postFn({
          cmd: 'write_chunk_ready',
          writeId,
          chunkIndex,
          isFirst,
          isLast,
          payload: outPayload,
          isBinary: res.isBinary,
          appliedEncoding: res.appliedEncoding,
          appliedHasBom: res.appliedHasBom,
          fallbackUsed: res.fallbackUsed,
          ...(res.unrepresentableSample !== undefined ? { unrepresentableSample: res.unrepresentableSample } : {}),
        }, transfer);
      } catch (err) {
        activeWriteId = 0;
        activeWriter = null;
        postFn({
          cmd: 'write_error',
          writeId,
          chunkIndex,
          message: err?.message || String(err),
        });
      }
    }
  };
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  const handleWrite = createWriteWorkerHandler(postWorkerMessage);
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
    } else if (cmd === 'write_init' || cmd === 'write_chunk' || cmd === 'write_abort') {
      handleWrite(event.data);
    }
  });
}

export { loadCsv, loadCsvViewOnly, loadRemoteCsv, indexLocalCsv, fetchIndexedBlock, abortCsvRead, createWriteWorkerHandler };
