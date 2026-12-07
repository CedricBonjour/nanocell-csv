/**
 * @file app/js/csvWriteWorker.js
 * Dedicated 2nd Web Worker thread for chunked off-thread CSV serialization and
 * encoding with zero-copy ArrayBuffer transfers back to the main thread sink.
 */

import { CsvChunkWriter } from '../core/Csv.js';

function postWorkerMessage(message, transfer) {
  const scope = typeof self !== 'undefined' ? self : globalThis;
  if (transfer?.length) scope.postMessage?.(message, transfer);
  else scope.postMessage?.(message);
}

export function createWriteWorkerHandler(postFn = postWorkerMessage) {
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
      const writeId = Number(data?.writeId) || 0;
      activeWriteId = writeId;
      activeWriter = new CsvChunkWriter(data?.dialect, {
        preferBinaryUtf8: data?.preferBinaryUtf8 !== false,
      });
      postFn({ cmd: 'write_ready', writeId });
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
  const handle = createWriteWorkerHandler(postWorkerMessage);
  self.addEventListener('message', (event) => handle(event.data));
}
