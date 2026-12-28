// Admin upload sessions for a signed TUF repository (#68). Files arrive in 8 MiB chunks (the same
// protocol as the legacy release upload), are kept per session outside the published volume, and
// reach the published repository only through tufPublish.publishStaged().
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { once } = require("events");
const { pipeline } = require("stream/promises");
const { PassThrough, Transform } = require("stream");
const tufPublish = require("./tufPublish");
const { createTufHistory, describeAttempt } = require("./tufHistory");

const CHUNK_SIZE = 8 * 1024 * 1024;
const UNUSED_TTL_MS = 10 * 60 * 1000;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fail = (code, detail) => Error(detail === undefined ? code : `${code}: ${detail}`);
const check = (ok, code) => { if (!ok) throw Error(code); };

function createTufUploads({
  uploadDir,
  repositoryDir,
  chunkSize = CHUNK_SIZE,
  maxSessionBytes = 4 * 1024 ** 3,
  maxSessions = 4,
  ttlMs = 24 * 60 * 60 * 1000,
  now = () => Date.now(),
  publish = tufPublish.publishStaged,
  history = createTufHistory({ uploadDir, now }),
}) {
  const locks = new Map();
  const publishing = new Set();
  // Serializes session state changes (RMS runs one process); long work happens outside the lock.
  const withLock = (id, task) => {
    const run = (locks.get(id) ?? Promise.resolve()).then(task);
    const tail = run.catch(() => {});
    locks.set(id, tail);
    tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
    return run;
  };
  const sessionDir = (id) => {
    check(typeof id === "string" && SESSION_ID.test(id), "SESSION_NOT_FOUND");
    return path.join(uploadDir, id);
  };
  const stateFile = (id) => path.join(sessionDir(id), "session.json");
  const filesDir = (id) => path.join(sessionDir(id), "files");
  const partsDir = (id, rel) => path.join(sessionDir(id), "parts",
    crypto.createHash("sha256").update(rel).digest("hex").slice(0, 32));

  async function load(id) {
    let session;
    try {
      session = JSON.parse(await fs.promises.readFile(stateFile(id), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT" || error.message === "SESSION_NOT_FOUND") throw fail("SESSION_NOT_FOUND");
      throw error;
    }
    // A publish that died with the process is reported, not left hanging.
    if (session.state === "publishing" && !publishing.has(id)) {
      session.state = "open";
      session.lastFailure = { code: "PUBLISH_INTERRUPTED", reason: "check the published repository" };
    }
    return session;
  }
  async function save(session) {
    session.updatedAt = new Date(now()).toISOString();
    const file = stateFile(session.id);
    await fs.promises.writeFile(`${file}.tmp`, JSON.stringify(session), { mode: 0o600 });
    await fs.promises.rename(`${file}.tmp`, file);
  }
  const requireOpen = (session) => {
    check(session.state !== "published", "SESSION_PUBLISHED");
    check(session.state !== "publishing", "PUBLISH_IN_PROGRESS");
  };

  async function listFiles(id) {
    const root = filesDir(id), files = [];
    const walk = async (dir) => {
      for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile()) {
          const stat = await fs.promises.stat(full);
          files.push({ path: path.relative(root, full).split(path.sep).join("/"), size: stat.size,
            mtimeMs: stat.mtimeMs, ino: stat.ino });
        }
      }
    };
    await walk(root);
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }
  // Identifies the exact uploaded file set a verification looked at.
  const fingerprint = (files) => crypto.createHash("sha256")
    .update(JSON.stringify(files.map((f) => [f.path, f.size, f.mtimeMs, f.ino]))).digest("hex");

  async function declared(id) {
    const manifests = [];
    for (const entry of await fs.promises.readdir(path.join(sessionDir(id), "parts")).catch(() => [])) {
      try {
        manifests.push(JSON.parse(await fs.promises.readFile(path.join(sessionDir(id), "parts", entry, "manifest.json"), "utf8")));
      } catch {}
    }
    return manifests;
  }

  const sessionIds = async () => (await fs.promises.readdir(uploadDir).catch(() => [])).filter((entry) => SESSION_ID.test(entry));

  // A session nothing was sent to: when the answer to POST /sessions is lost, the browser asks again and only
  // the second session is used. The first must not take one of the few places for a day.
  const isUnused = async (session) => session.state === "open" &&
    !(await listFiles(session.id)).length && !(await declared(session.id)).length;

  async function cleanup() {
    const removed = [];
    for (const entry of await sessionIds()) {
      if (publishing.has(entry)) continue;
      let updatedAt = 0, lifetime = ttlMs;
      try {
        const session = await load(entry);
        updatedAt = Date.parse(session.updatedAt);
        if (await isUnused(session)) lifetime = Math.min(ttlMs, UNUSED_TTL_MS);
      } catch {}
      if (!(now() - updatedAt < lifetime)) {
        await fs.promises.rm(path.join(uploadDir, entry), { recursive: true, force: true });
        removed.push(entry);
      }
    }
    return removed;
  }

  async function create() {
    await fs.promises.mkdir(uploadDir, { recursive: true, mode: 0o700 });
    await cleanup();
    // A published session holds no files any more, only its result for a repeated request.
    let active = 0;
    for (const entry of await sessionIds())
      if ((await load(entry).catch(() => null))?.state !== "published") active++;
    check(active < maxSessions, "TOO_MANY_SESSIONS");
    const id = crypto.randomUUID();
    await fs.promises.mkdir(path.join(sessionDir(id), "files"), { recursive: true, mode: 0o700 });
    await fs.promises.mkdir(path.join(sessionDir(id), "parts"), { mode: 0o700 });
    const created = new Date(now()).toISOString();
    const session = { id, state: "open", createdAt: created, verification: null, publish: null, lastFailure: null };
    await save(session);
    return describe(session);
  }

  async function describe(session) {
    const files = await listFiles(session.id);
    const pending = (await declared(session.id)).map(({ path: rel, fileSize, totalChunks }) => ({ path: rel, fileSize, totalChunks }));
    return {
      id: session.id, state: session.state, createdAt: session.createdAt, updatedAt: session.updatedAt,
      expiresAt: new Date(Date.parse(session.updatedAt ?? session.createdAt) + ttlMs).toISOString(),
      limits: { chunkSize, maxSessionBytes, maxFiles: tufPublish.MAX_FILES },
      files: files.map(({ path: rel, size }) => ({ path: rel, size })),
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
      pending,
      verification: session.verification && { id: session.verification.id, ok: session.verification.ok,
        at: session.verification.at, result: session.verification.result },
      publish: session.publish, lastFailure: session.lastFailure,
    };
  }

  async function get(id) {
    return describe(await load(id));
  }
  // Cheap check before a chunk body is read.
  async function assertOpen(id) {
    requireOpen(await load(id));
  }

  // Validates everything about a chunk before its body is read.
  function parseChunk(query) {
    const rel = query.path;
    const kind = tufPublish.classifyPath(rel);
    const chunkIndex = Number(query.chunk_index), totalChunks = Number(query.total_chunks), fileSize = Number(query.file_size);
    check(Number.isSafeInteger(fileSize) && fileSize >= 0, "INVALID_FILE_SIZE");
    tufPublish.checkSize(rel, kind, fileSize);
    check(Number.isSafeInteger(totalChunks) && totalChunks === Math.ceil(fileSize / chunkSize), "INVALID_TOTAL_CHUNKS");
    check(Number.isSafeInteger(chunkIndex) && chunkIndex >= 0 && chunkIndex < totalChunks, "INVALID_CHUNK_INDEX");
    return { path: rel, chunkIndex, totalChunks, fileSize,
      expected: Math.min(chunkSize, fileSize - chunkIndex * chunkSize) };
  }

  async function beginChunk(id, chunk) {
    return withLock(id, async () => {
      const session = await load(id);
      requireOpen(session);
      const dir = partsDir(id, chunk.path);
      const manifest = { path: chunk.path, fileSize: chunk.fileSize, totalChunks: chunk.totalChunks };
      let existing = null;
      try { existing = JSON.parse(await fs.promises.readFile(path.join(dir, "manifest.json"), "utf8")); } catch {}
      if (existing) {
        check(JSON.stringify(existing) === JSON.stringify(manifest), `UPLOAD_MISMATCH: ${chunk.path}`);
      } else {
        // Session caps count declared sizes of every file in flight or already uploaded.
        const uploaded = (await listFiles(id)).filter((file) => file.path !== chunk.path);
        const inFlight = (await declared(id)).filter((file) => file.path !== chunk.path);
        const paths = new Set([...uploaded.map((f) => f.path), ...inFlight.map((f) => f.path), chunk.path]);
        check(paths.size <= tufPublish.MAX_FILES, "TOO_MANY_FILES");
        const bytes = uploaded.reduce((sum, f) => sum + f.size, 0) + inFlight.reduce((sum, f) => sum + f.fileSize, 0);
        check(bytes + chunk.fileSize <= maxSessionBytes, "SESSION_TOO_LARGE");
        await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest), { mode: 0o600 });
        await save(session); // a new file counts as activity for the expiry
      }
      return dir;
    });
  }

  // Stores one chunk. The stream is cut off as soon as it exceeds the expected chunk length. signal: the
  // request broke off; the stream never ends then, and its file would stay open.
  async function storeChunk(id, chunk, stream, { signal } = {}) {
    let dir;
    try {
      dir = await beginChunk(id, chunk);
    } catch (error) {
      stream.resume(); // discard the body of a refused chunk
      throw error;
    }
    const part = path.join(dir, `${chunk.chunkIndex}.part`);
    const temporary = `${part}.${crypto.randomBytes(4).toString("hex")}.uploading`;
    let received = 0;
    const limit = new Transform({
      transform(data, encoding, callback) {
        received += data.length;
        callback(received > chunk.expected ? fail("CHUNK_SIZE_MISMATCH") : null, data);
      },
    });
    // Feed through a PassThrough so a rejected chunk does not destroy the multipart parser's stream.
    const input = new PassThrough();
    stream.pipe(input);
    try {
      signal?.throwIfAborted();
      await pipeline(input, limit, fs.createWriteStream(temporary, { mode: 0o600 }), { signal });
      check(received === chunk.expected, "CHUNK_SIZE_MISMATCH");
      await fs.promises.rename(temporary, part);
      return { path: chunk.path, chunkIndex: chunk.chunkIndex, size: received };
    } catch (error) {
      stream.unpipe(input);
      stream.resume();
      await fs.promises.rm(temporary, { force: true });
      throw signal?.aborted ? signal.reason : error;
    }
  }

  // Joins the chunks of one file into the session's staged repository. Re-uploading a path replaces it.
  async function completeFile(id, rel) {
    tufPublish.classifyPath(rel);
    return withLock(id, async () => {
      const session = await load(id);
      requireOpen(session);
      const dir = partsDir(id, rel);
      let manifest;
      try { manifest = JSON.parse(await fs.promises.readFile(path.join(dir, "manifest.json"), "utf8")); } catch { throw fail("UPLOAD_NOT_FOUND", rel); }
      check(manifest.path === rel, `UPLOAD_NOT_FOUND: ${rel}`);
      const target = path.join(filesDir(id), ...rel.split("/"));
      await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      // Joined outside files/ so an interrupted join never leaves a stray file in the staged repository.
      const temporary = path.join(sessionDir(id), "tmp", crypto.randomBytes(8).toString("hex"));
      await fs.promises.mkdir(path.dirname(temporary), { recursive: true, mode: 0o700 });
      const output = fs.createWriteStream(temporary, { mode: 0o600 });
      let size = 0;
      try {
        for (let index = 0; index < manifest.totalChunks; index++) {
          const part = path.join(dir, `${index}.part`);
          if (!fs.existsSync(part)) throw fail("UPLOAD_INCOMPLETE", `${rel} chunk ${index}`);
          for await (const data of fs.createReadStream(part)) {
            size += data.length;
            if (!output.write(data)) await once(output, "drain");
          }
        }
        output.end();
        await once(output, "finish");
        check(size === manifest.fileSize, `UPLOAD_SIZE_MISMATCH: ${rel}`);
        await fs.promises.rename(temporary, target);
      } catch (error) {
        output.destroy();
        await fs.promises.rm(temporary, { force: true });
        throw error;
      }
      await fs.promises.rm(dir, { recursive: true, force: true });
      session.verification = null;
      await save(session);
      return { path: rel, size };
    });
  }

  // One attempt is one history entry. When an answer is lost the same request comes again, and the same
  // files (their fingerprint) are refused for the same reason. The caller saves the session.
  function isRepeatedRefusal(session, error, files) {
    const refusal = crypto.createHash("sha256").update(`${files} ${error?.message}`).digest("hex");
    const repeated = session.refusal === refusal;
    session.refusal = refusal;
    return repeated;
  }

  // The checks that need no installer bytes. The admin web uploads metadata/ and releases.json first and
  // sends the installers in `missing` only after this passed. unsent: the names and sizes of the rest of its
  // folder, see listMissing(). A refusal is recorded like one from verify().
  // A pass is not remembered: publishing still needs verify().
  async function checkMetadata(id, unsent) {
    await assertOpen(id);
    const stagedDir = filesDir(id);
    try {
      return { ok: true, missing: await tufPublish.listMissing({ repositoryDir, stagedDir, unsent, now: now() }) };
    } catch (error) {
      const attempt = describeAttempt({ repositoryDir, stagedDir });
      await withLock(id, async () => {
        const session = await load(id); // gone when the upload was cancelled meanwhile: that is no refusal
        requireOpen(session);
        if (isRepeatedRefusal(session, error, fingerprint(await listFiles(id)))) return;
        await save(session);
        await history.notPublished("admin", error, attempt);
      });
      return { ok: false, failure: tufPublish.toFailure(error) };
    }
  }

  // Runs the publish verification on the uploaded files and remembers what it looked at.
  async function verify(id) {
    const before = await withLock(id, async () => {
      const session = await load(id);
      requireOpen(session);
      return fingerprint(await listFiles(id));
    });
    let result, rejected;
    try {
      const { summary } = await tufPublish.verifyStaged({ repositoryDir, stagedDir: filesDir(id), now: now() });
      result = { ok: true, ...summary };
    } catch (error) {
      rejected = { error, attempt: describeAttempt({ repositoryDir, stagedDir: filesDir(id) }) };
      result = { ok: false, failure: tufPublish.toFailure(error) };
    }
    return withLock(id, async () => {
      const session = await load(id);
      requireOpen(session);
      check(fingerprint(await listFiles(id)) === before, "SESSION_CHANGED");
      session.verification = { id: crypto.randomUUID(), at: new Date(now()).toISOString(), fingerprint: before,
        ok: result.ok, result };
      const isEntry = rejected && !isRepeatedRefusal(session, rejected.error, before);
      await save(session);
      if (isEntry) await history.notPublished("admin", rejected.error, rejected.attempt);
      return { verificationId: session.verification.id, ...result };
    });
  }

  // Publishes a verified session. Repeating the call returns the first result. publishStaged()
  // verifies its own copy again right before moving anything into the published repository.
  async function publishSession(id, verificationId) {
    const ready = await withLock(id, async () => {
      const session = await load(id);
      if (session.state === "published") return { repeated: true, result: session.publish };
      requireOpen(session);
      check(session.verification?.ok === true, "NOT_VERIFIED");
      check(session.verification.id === verificationId, "VERIFICATION_MISMATCH");
      check(fingerprint(await listFiles(id)) === session.verification.fingerprint, "SESSION_CHANGED");
      session.state = "publishing";
      publishing.add(id);
      await save(session);
      return { repeated: false };
    });
    if (ready.repeated) return { ...ready.result, repeated: true };
    const attempt = describeAttempt({ repositoryDir, stagedDir: filesDir(id) });
    let result, error;
    try {
      result = await publish({ repositoryDir, sourceDir: filesDir(id), now: now() });
    } catch (caught) {
      error = caught;
    }
    if (error) await history.notPublished("admin", error, attempt);
    else await history.published("admin", result);
    return withLock(id, async () => {
      publishing.delete(id);
      const session = await load(id);
      if (error) {
        session.state = "open";
        session.verification = null;
        session.lastFailure = tufPublish.toFailure(error);
        await save(session);
        throw error;
      }
      session.state = "published";
      session.publish = { at: new Date(now()).toISOString(), verificationId, ...result };
      session.lastFailure = null;
      await save(session);
      // The published copy is the record now; free the uploaded bytes.
      for (const dir of ["files", "parts", "tmp"])
        await fs.promises.rm(path.join(sessionDir(id), dir), { recursive: true, force: true });
      return { ...session.publish, repeated: false };
    });
  }

  async function remove(id) {
    return withLock(id, async () => {
      await load(id);
      check(!publishing.has(id), "PUBLISH_IN_PROGRESS");
      await fs.promises.rm(sessionDir(id), { recursive: true, force: true });
    });
  }

  return { create, get, assertOpen, parseChunk, storeChunk, completeFile, checkMetadata, verify, publish: publishSession,
    remove, cleanup, history: history.list };
}

module.exports = { createTufUploads, CHUNK_SIZE };
