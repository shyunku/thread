import { ApiError } from "./api";
import { entry } from "./testFixtures";
import { RETRY_DELAYS, chunksOf, sleep, uploadFile, withRetry } from "./upload";

const MIB = 1024 * 1024;
const item = (content) => ({ ...entry("targets/win/x64/2.8.0/installer.exe", content) });
const text = (blob) => new Promise((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.readAsText(blob);
});
const lost = () => new ApiError("NETWORK_ERROR");

function setup(file, { putChunk, completeFile = async () => {}, getSession, signal } = {}) {
  const sent = [];
  const waits = [];
  const progress = [];
  const api = {
    putChunk: async (id, chunk, options) => {
      sent.push(`${chunk.index}/${chunk.total} ${await text(chunk.blob)}`);
      options.onProgress(100); // the multipart frame makes it more than the chunk
      return putChunk?.(chunk, sent.length);
    },
    completeFile,
    getSession,
  };
  const wait = async (ms) => { waits.push(ms); };
  const run = uploadFile(api, "s", file, { chunkSize: 4, signal, wait, onProgress: (value) => progress.push(value) });
  return { run, sent, waits, progress };
}

test("cuts a file into 8 MiB chunks", () => {
  const size = 20 * MIB + 1;
  const chunks = chunksOf(size, 8 * MIB);
  expect(chunks.map(({ index, total, start, end }) => [index, total, start, end])).toEqual([
    [0, 3, 0, 8 * MIB], [1, 3, 8 * MIB, 16 * MIB], [2, 3, 16 * MIB, size]]);
  expect(chunksOf(16 * MIB, 8 * MIB)).toHaveLength(2);
  expect(chunksOf(0, 8 * MIB)).toEqual([{ index: 0, total: 1, start: 0, end: 0 }]);
});

test("sends the chunks in order and reports real progress", async () => {
  const { run, sent, progress } = setup(item("0123456789"));
  await run;
  expect(sent).toEqual(["0/3 0123", "1/3 4567", "2/3 89"]);
  expect(progress[0]).toEqual({ sent: 0, chunk: 1, chunks: 3, retry: 0 });
  expect(progress[progress.length - 1]).toEqual({ sent: 10, chunk: 3, chunks: 3, retry: 0 });
  const amounts = progress.map((value) => value.sent);
  expect(amounts).toEqual([...amounts].sort((a, b) => a - b));
});

test("sends only the broken chunk again, waiting longer each time", async () => {
  const { run, sent, waits, progress } = setup(item("0123456789"), {
    putChunk: (chunk, count) => { if (chunk.index === 1 && count <= 3) throw lost(); },
  });
  await run;
  expect(sent).toEqual(["0/3 0123", "1/3 4567", "1/3 4567", "1/3 4567", "2/3 89"]);
  expect(waits).toEqual([1000, 2000]);
  expect(progress).toContainEqual({ sent: 4, chunk: 2, chunks: 3, retry: 2 });
});

test("gives up after the last delay and names the file", async () => {
  const { run, sent, waits } = setup(item("0123"), { putChunk: () => { throw lost(); } });
  await expect(run).rejects.toMatchObject({ code: "NETWORK_ERROR", path: "targets/win/x64/2.8.0/installer.exe" });
  expect(sent).toHaveLength(RETRY_DELAYS.length + 1);
  expect(waits).toEqual(RETRY_DELAYS);
});

test.each(["UNEXPECTED_FILE", "SIGNED_OUT", "SESSION_NOT_FOUND"])("%s is an answer, not a broken connection: no retry", async (code) => {
  const { run, sent } = setup(item("0123"), { putChunk: () => { throw new ApiError(code); } });
  await expect(run).rejects.toMatchObject({ code });
  expect(sent).toHaveLength(1);
});

test("a cancel stops between and during the waits", async () => {
  const controller = new AbortController();
  const { run, sent } = setup(item("0123456789"), {
    signal: controller.signal,
    putChunk: () => { controller.abort(); throw new ApiError("CANCELLED"); },
  });
  await expect(run).rejects.toMatchObject({ code: "CANCELLED" });
  expect(sent).toHaveLength(1);

  const waiting = new AbortController();
  const pause = sleep(60000, waiting.signal);
  waiting.abort();
  await expect(pause).rejects.toMatchObject({ code: "CANCELLED" });
  await expect(sleep(60000, waiting.signal)).rejects.toMatchObject({ code: "CANCELLED" });
});

test("a lost answer to the last step is settled by asking the session", async () => {
  const file = item("0123");
  let tries = 0;
  const completeFile = async () => { throw new ApiError(++tries === 1 ? "NETWORK_ERROR" : "UPLOAD_NOT_FOUND"); };
  await setup(file, { completeFile, getSession: async () => ({ files: [{ path: file.path, size: 4 }] }) }).run;
  expect(tries).toBe(2);
  tries = 0;
  await expect(setup(file, { completeFile, getSession: async () => ({ files: [{ path: file.path, size: 3 }] }) }).run)
    .rejects.toMatchObject({ code: "UPLOAD_NOT_FOUND" });
});

test("a file that changed on disk is not mistaken for a broken connection", async () => {
  const file = item("0123");
  const { FileReader: Original } = window;
  window.FileReader = class {
    readAsArrayBuffer() { this.onerror(); }
    readAsText() { this.result = ""; this.onload(); }
  };
  try {
    const { run, sent } = setup(file, { putChunk: () => { throw lost(); } });
    await expect(run).rejects.toMatchObject({ code: "LOCAL_FILE_CHANGED", path: file.path });
    expect(sent).toHaveLength(1);
  } finally {
    window.FileReader = Original;
  }
});

test("withRetry tells the retry number and returns the first good answer", async () => {
  const retries = [];
  const answer = await withRetry(async (attempt) => { if (attempt < 2) throw lost(); return `try ${attempt}`; },
    { delays: [1, 2, 3], wait: async () => {}, onRetry: (count) => retries.push(count) });
  expect(answer).toBe("try 2");
  expect(retries).toEqual([1, 2]);
});

test("a file is also joined when the browser asked again by itself, so the first answer already says so", async () => {
  const file = item("0123");
  let tries = 0;
  const completeFile = async () => { tries++; throw new ApiError("UPLOAD_NOT_FOUND"); };
  await setup(file, { completeFile, getSession: async () => ({ files: [{ path: file.path, size: 4 }] }) }).run;
  expect(tries).toBe(1);
  await expect(setup(file, { completeFile, getSession: async () => ({ files: [] }) }).run).rejects.toMatchObject({ code: "UPLOAD_NOT_FOUND" });
});
