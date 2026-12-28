// Admin API for publishing an offline-signed TUF repository (#68). Admin session required for every
// method. Uploads land in a per-session area; only tufPublish moves verified bytes into /tuf/.
//   GET    /admin/tuf/published                  current published versions, expiries, releases
//   GET    /admin/tuf/history                    { entries }: publishes and failed attempts, newest first
//   POST   /admin/tuf/sessions                   new upload session (limits included)
//   GET    /admin/tuf/sessions/:id               uploaded files, last verification, publish result
//   PUT    /admin/tuf/sessions/:id/chunk         ?path=&chunk_index=&total_chunks=&file_size=, multipart "file"
//   POST   /admin/tuf/sessions/:id/file          ?path=   join the chunks of one file
//   POST   /admin/tuf/sessions/:id/check         metadata only, before the installers: { ok: true, missing }
//                                                or { ok: false, failure }. { files: [{ path, size }] }: what is
//                                                in the folder but was not uploaded; refused by name and size
//   POST   /admin/tuf/sessions/:id/verify        verification summary, or { ok: false, failure }
//   POST   /admin/tuf/sessions/:id/publish       { verification_id }  re-verifies, then publishes once
//   DELETE /admin/tuf/sessions/:id               discard the session
const express = require("express");
const fs = require("fs");
const path = require("path");
const resolver = require("../utils/expressResolver");
const { createAdminAccess } = require("../modules/adminAccess");
const { createTufUploads } = require("../modules/tufUploads");
const tufPublish = require("../modules/tufPublish");

const STATUS = {
  SESSION_NOT_FOUND: 404, UPLOAD_NOT_FOUND: 404,
  PUBLISH_IN_PROGRESS: 409, SESSION_PUBLISHED: 409, SESSION_CHANGED: 409, NOT_VERIFIED: 409,
  VERIFICATION_MISMATCH: 409, TOO_MANY_SESSIONS: 429,
  INTERNAL_ERROR: 500, PUBLISH_FAILED: 500, PUBLISH_ROLLBACK_FAILED: 500, RECOVERY_FAILED: 500,
};
const statusOf = (code) => STATUS[code] ?? 400;

// The server writes through TUF_PUBLISH_DIR and serves the same volume read-only. Compare the two
// timestamps so a wrong mount shows up right after publishing.
function servedMatches(repositoryDir, servedDir) {
  try {
    const name = path.join("metadata", "timestamp.json");
    return fs.readFileSync(path.join(servedDir, name)).equals(fs.readFileSync(path.join(repositoryDir, name)));
  } catch {
    return false;
  }
}

function createTufAdminRouter({ axios, apiEntry, uploads, repositoryDir, servedDir = repositoryDir, log = console }) {
  const router = express.Router();
  router.use(createAdminAccess({ axios, apiEntry, protectReads: true }));

  // Only failure codes are logged; reasons may name paths, never file contents.
  const failWith = (res, error, context) => {
    const failure = tufPublish.toFailure(error);
    if (statusOf(failure.code) >= 500) log.error(`[tuf] ${context} failed: ${failure.code} ${failure.reason}`);
    else log.warn(`[tuf] ${context} rejected: ${failure.code}`);
    if (!res.headersSent) resolver.fail(res, statusOf(failure.code), { failure }, failure.code);
  };
  const handle = (context, task) => async (req, res) => {
    try {
      resolver.ok(res, await task(req));
    } catch (error) {
      failWith(res, error, context);
    }
  };

  router.get("/published", handle("published", () => tufPublish.describePublished({ repositoryDir: servedDir })));
  router.get("/history", handle("history", () => uploads.history()));
  router.post("/sessions", handle("create session", () => uploads.create()));
  router.get("/sessions/:id", handle("session", (req) => uploads.get(req.params.id)));

  router.put("/sessions/:id/chunk", async (req, res) => {
    const id = req.params.id;
    let chunk;
    try {
      // Path, size and session are checked before any of the body is read.
      chunk = uploads.parseChunk(req.query);
      await uploads.assertOpen(id);
      if (!req.busboy) throw Error("CHUNK_FILE_MISSING");
    } catch (error) {
      failWith(res, error, "chunk");
      req.resume();
      return;
    }
    let received = false;
    req.busboy.on("file", (field, file) => {
      if (received || field !== "file") return file.resume();
      received = true;
      // The body ended too early: the connection broke, or the multipart form has no end.
      const broken = new AbortController();
      const cut = () => broken.abort(Error("CHUNK_SIZE_MISMATCH"));
      file.on("error", cut);
      req.on("close", () => { if (!req.complete) cut(); });
      uploads.storeChunk(id, chunk, file, { signal: broken.signal })
        .then((result) => { if (!res.headersSent) resolver.ok(res, result); })
        .catch((error) => failWith(res, error, "chunk"));
    });
    req.busboy.on("finish", () => {
      if (!received) failWith(res, Error("CHUNK_FILE_MISSING"), "chunk");
    });
    req.busboy.on("error", () => failWith(res, Error("INVALID_MULTIPART"), "chunk"));
    req.pipe(req.busboy);
  });

  router.post("/sessions/:id/file", handle("complete file", (req) => uploads.completeFile(req.params.id, req.query.path)));

  router.post("/sessions/:id/check", handle("check", async (req) => {
    const result = await uploads.checkMetadata(req.params.id, req.body?.files);
    log.info(`[tuf] session ${req.params.id} metadata checked: ${result.ok ? "ok" : result.failure.code}`);
    return result;
  }));

  router.post("/sessions/:id/verify", handle("verify", async (req) => {
    const result = await uploads.verify(req.params.id);
    log.info(`[tuf] session ${req.params.id} verified: ${result.ok ? "ok" : result.failure.code}`);
    return result;
  }));

  router.post("/sessions/:id/publish", handle("publish", async (req) => {
    const result = await uploads.publish(req.params.id, req.body?.verification_id);
    log.info(`[tuf] session ${req.params.id} published timestamp ${result.next?.timestamp}` +
      `${result.repeated ? " (repeated request)" : ""}`);
    return { ...result, servedMatches: servedMatches(repositoryDir, servedDir) };
  }));

  router.delete("/sessions/:id", handle("delete session", async (req) => {
    await uploads.remove(req.params.id);
    return null;
  }));

  return router;
}

// Production wiring. TUF_PUBLISH_DIR is a writable mount of the same volume /tuf/ serves read-only.
function fromEnv({ axios = require("axios"), cwd = process.cwd(), env = process.env } = {}) {
  const servedDir = path.resolve(cwd, "tuf-repository");
  const repositoryDir = env.TUF_PUBLISH_DIR ? path.resolve(env.TUF_PUBLISH_DIR) : servedDir;
  const uploadDir = env.TUF_UPLOAD_DIR ? path.resolve(env.TUF_UPLOAD_DIR) : path.resolve(cwd, "tuf-uploads");
  const maxSessionBytes = Number(env.TUF_UPLOAD_MAX_BYTES) > 0 ? Number(env.TUF_UPLOAD_MAX_BYTES) : undefined;
  const uploads = createTufUploads({ uploadDir, repositoryDir, maxSessionBytes });
  setInterval(() => uploads.cleanup().catch(() => {}), 60 * 60 * 1000).unref();
  return createTufAdminRouter({ axios, apiEntry: () => env.APP_SERVER_ENTRY, uploads, repositoryDir, servedDir });
}

module.exports = { createTufAdminRouter, fromEnv };
