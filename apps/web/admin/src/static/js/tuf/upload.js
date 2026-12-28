// Sends one file to an upload session in chunks, trying a chunk again when the connection breaks.
import { ApiError, isRetriable } from "./api";
import { readBlob } from "./plan";

export const RETRY_DELAYS = [1000, 2000, 4000, 8000];

export const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ApiError("CANCELLED"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new ApiError("CANCELLED"));
    });
  });

export async function withRetry(task, { delays = RETRY_DELAYS, signal, wait = sleep, onRetry } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await task(attempt);
    } catch (error) {
      if (signal?.aborted) throw new ApiError("CANCELLED");
      if (!isRetriable(error) || attempt >= delays.length) throw error;
      onRetry?.(attempt + 1);
      await wait(delays[attempt], signal);
    }
  }
}

// An empty file still needs one chunk: the server refuses it with its reason.
export function chunksOf(size, chunkSize) {
  const total = Math.max(1, Math.ceil(size / chunkSize));
  return Array.from({ length: total }, (_, index) => ({
    index,
    total,
    start: index * chunkSize,
    end: Math.min(size, (index + 1) * chunkSize),
  }));
}

// onProgress({ sent, chunk, chunks, retry }): bytes of this file that went out, the chunk in work (from 1)
// and the number of the retry in progress.
export async function uploadFile(api, sessionId, item, { chunkSize, signal, wait, delays, onProgress = () => {} }) {
  const { path, size, file } = item;
  const retry = (onRetry) => ({ signal, wait, delays, onRetry });
  try {
    for (const { index, total, start, end } of chunksOf(size, chunkSize)) {
      const progress = (sent, count = 0) => onProgress({ sent, chunk: index + 1, chunks: total, retry: count });
      const blob = file.slice(start, end);
      let attempts = 0;
      progress(start);
      await withRetry(async () => {
        try {
          // The multipart frame counts as sent bytes too, so cap at the chunk.
          await api.putChunk(sessionId, { path, index, total, size, blob }, {
            signal, onProgress: (loaded) => progress(Math.min(end, start + loaded), attempts) });
        } catch (error) {
          // A file that changed on disk after it was picked breaks the request like a lost connection.
          if (error.code === "NETWORK_ERROR" && end > start) await readBlob(blob.slice(0, 1), "ArrayBuffer");
          throw error;
        }
      }, retry((count) => {
        attempts = count;
        progress(start, count);
      }));
      progress(end);
    }
    await withRetry(async () => {
      try {
        await api.completeFile(sessionId, path, { signal });
      } catch (error) {
        // An answer was lost and the file is already joined. The browser may have asked again by itself, so
        // this can be the answer to the first try.
        if (error.code !== "UPLOAD_NOT_FOUND") throw error;
        const { files } = await api.getSession(sessionId);
        if (!files.some((entry) => entry.path === path && entry.size === size)) throw error;
      }
    }, retry());
  } catch (error) {
    if (error instanceof ApiError) error.path = error.path ?? path;
    throw error;
  }
}
