// node --test src/routers/adminTuf.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const busboy = require("connect-busboy");
const { createTufAdminRouter } = require("./adminTuf");
const { createTufUploads } = require("../modules/tufUploads");
const { createFixture, treeState, publicFiles, DAY } = require("../modules/tufTestFixtures");

const NEW = "targets/win/x64/2.0.1/installer.exe";
const CHUNK = 512;

// A real HTTP server with the production middleware order; the admin session check is stubbed.
async function server(t, f, options = {}) {
  let clock = Date.now();
  const uploads = createTufUploads({ uploadDir: path.join(f.dir, "uploads"), repositoryDir: f.volume, chunkSize: CHUNK,
    now: () => clock, ...options });
  const sessions = [];
  const axios = { get: async (url, { headers }) => {
    sessions.push(url);
    if (headers.Authorization === "Bearer admin") return { data: { authorized: true } };
    if (headers.Authorization === "Bearer expired") throw { response: { status: 401 } };
    return { data: { authorized: false } };
  } };
  const logs = [];
  const log = { info: (line) => logs.push(line), warn: (line) => logs.push(line), error: (line) => logs.push(line) };
  const app = express();
  app.use(express.json());
  app.use(busboy());
  app.use("/admin/tuf", createTufAdminRouter({ axios, apiEntry: () => "http://api", uploads, repositoryDir: f.volume, log }));
  const listener = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => listener.close());
  const base = `http://127.0.0.1:${listener.address().port}/admin/tuf`;
  const call = async (method, url, { token = "admin", body, form } = {}) => {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(base + url, { method, headers, body: form ?? (body && JSON.stringify(body)) });
    return response.json();
  };
  const chunk = (id, rel, bytes, index, { total = Math.ceil(bytes.length / CHUNK), size = bytes.length, token, body } = {}) => {
    const form = new FormData();
    form.append("file", new Blob([body ?? bytes.subarray(index * CHUNK, (index + 1) * CHUNK)]), "chunk");
    const query = new URLSearchParams({ path: rel, chunk_index: String(index), total_chunks: String(total), file_size: String(size) });
    return call("PUT", `/sessions/${id}/chunk?${query}`, { form, token });
  };
  // Uploads one file in CHUNK-sized pieces, last chunk first, then joins it.
  const upload = async (id, repo, rel) => {
    const bytes = fs.readFileSync(path.join(repo, ...rel.split("/")));
    for (let index = Math.ceil(bytes.length / CHUNK) - 1; index >= 0; index--) {
      const result = await chunk(id, rel, bytes, index);
      assert.equal(result.code, 200, `${rel} ${index}: ${result.msg}`);
    }
    const done = await call("POST", `/sessions/${id}/file?${new URLSearchParams({ path: rel })}`);
    assert.equal(done.code, 200, done.msg);
    assert.equal(done.data.size, bytes.length);
  };
  return { call, chunk, upload, uploads, sessions, logs, tick: (ms) => { clock += ms; } };
}

async function releaseFixture(t) {
  const f = createFixture(t);
  f.repo1 = await f.build("repo1", { version: 1, releases: [f.release("2.0.0", true)] });
  f.repo2 = await f.build("repo2", { previous: f.repo1, version: 2,
    releases: [f.release("2.0.1", false, `MZ-SYNTHETIC-${"0123456789".repeat(150)}`)] }); // 3 chunks
  f.volume = f.publish(f.repo1);
  f.files = [...fs.readdirSync(path.join(f.repo2, "metadata")).map((name) => `metadata/${name}`), "targets/releases.json", NEW];
  return f;
}

test("every TUF admin endpoint requires an admin session, reads included", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f);
  const before = treeState(f.volume);
  const id = "00000000-0000-4000-8000-000000000000";
  for (const [method, url] of [["GET", "/published"], ["POST", "/sessions"], ["GET", `/sessions/${id}`],
    ["PUT", `/sessions/${id}/chunk?path=metadata/root.json&chunk_index=0&total_chunks=1&file_size=1`],
    ["POST", `/sessions/${id}/file?path=metadata/root.json`], ["POST", `/sessions/${id}/verify`],
    ["POST", `/sessions/${id}/publish`], ["DELETE", `/sessions/${id}`]]) {
    assert.equal((await api.call(method, url, { token: null })).code, 401, `${method} ${url}`);
    assert.equal((await api.call(method, url, { token: "expired" })).code, 401, `${method} ${url}`);
    assert.equal((await api.call(method, url, { token: "user" })).code, 403, `${method} ${url}`);
  }
  assert.equal(fs.existsSync(path.join(f.dir, "uploads")), false);
  assert.deepEqual(treeState(f.volume), before);
});

test("upload, verify and publish a signed repository through the admin API", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f);
  const published = await api.call("GET", "/published");
  assert.deepEqual(published.data.versions, { root: 1, targets: 1, snapshot: 1, timestamp: 1 });
  assert.deepEqual(published.data.releases.map((row) => row.path), ["targets/win/x64/2.0.0/installer.exe"]);

  const session = (await api.call("POST", "/sessions")).data;
  assert.equal(session.state, "open");
  assert.equal(session.limits.chunkSize, CHUNK);
  for (const rel of f.files) await api.upload(session.id, f.repo2, rel);
  const status = (await api.call("GET", `/sessions/${session.id}`)).data;
  assert.deepEqual(status.files.map((file) => file.path).sort(), [...f.files].sort());
  assert.deepEqual(status.pending, []);

  // Publishing needs the verification the admin looked at.
  assert.equal((await api.call("POST", `/sessions/${session.id}/publish`, { body: { verification_id: "x" } })).code, 409);
  const verified = await api.call("POST", `/sessions/${session.id}/verify`);
  assert.equal(verified.code, 200);
  assert.equal(verified.data.ok, true);
  assert.deepEqual(verified.data.next, { root: 1, targets: 2, snapshot: 2, timestamp: 2 });
  assert.deepEqual(verified.data.releases.filter((row) => row.status === "new").map((row) => row.version), ["2.0.1"]);
  assert.equal(verified.data.plan.at(-1).path, "metadata/timestamp.json");
  const wrong = await api.call("POST", `/sessions/${session.id}/publish`, { body: { verification_id: "other" } });
  assert.equal(wrong.data.failure.code, "VERIFICATION_MISMATCH");

  const result = await api.call("POST", `/sessions/${session.id}/publish`, { body: { verification_id: verified.data.verificationId } });
  assert.equal(result.code, 200, result.msg);
  assert.equal(result.data.published, true);
  assert.equal(result.data.repeated, false);
  assert.equal(result.data.servedMatches, true);
  for (const rel of publicFiles(f.repo2))
    assert.ok(fs.readFileSync(path.join(f.volume, rel)).equals(fs.readFileSync(path.join(f.repo2, rel))), rel);

  // Repeating the request returns the first result and moves nothing.
  const before = treeState(f.volume);
  const again = await api.call("POST", `/sessions/${session.id}/publish`, { body: { verification_id: verified.data.verificationId } });
  assert.equal(again.code, 200);
  assert.equal(again.data.repeated, true);
  assert.equal(again.data.next.timestamp, 2);
  assert.deepEqual(treeState(f.volume), before);
  const done = (await api.call("GET", `/sessions/${session.id}`)).data;
  assert.equal(done.state, "published");
  assert.deepEqual(done.files, []);
  assert.equal((await api.chunk(session.id, NEW, Buffer.from("MZ"), 0)).data.failure.code, "SESSION_PUBLISHED");
  // Logs carry codes and versions only.
  assert.ok(api.logs.every((line) => !/MZ-SYNTHETIC|"signed"/.test(line)));
});

test("disallowed paths and sizes are rejected before the body is stored", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f, { maxSessionBytes: 4096 });
  const id = (await api.call("POST", "/sessions")).data.id;
  const bytes = Buffer.from("x".repeat(20));
  for (const [rel, code] of [["metadata/targets.pem", "FORBIDDEN_FILE"], ["READY", "FORBIDDEN_FILE"],
    ["plan-2.json", "FORBIDDEN_FILE"], ["targets/release-passphrases.json", "FORBIDDEN_FILE"],
    ["../metadata/root.json", "INVALID_PATH"], ["targets/notes.txt", "UNEXPECTED_FILE"],
    ["metadata/x/root.json", "UNEXPECTED_FILE"]]) {
    const result = await api.chunk(id, rel, bytes, 0);
    assert.equal(result.data.failure.code, code, rel);
    assert.equal(result.code, 400);
  }
  const bigMetadata = await api.chunk(id, "metadata/root.json", bytes, 0, { size: 1024 * 1024 + 1, total: Math.ceil((1024 * 1024 + 1) / CHUNK) });
  assert.equal(bigMetadata.data.failure.code, "FILE_TOO_LARGE");
  assert.equal((await api.chunk(id, "metadata/root.json", bytes, 0, { total: 5 })).data.failure.code, "INVALID_TOTAL_CHUNKS");
  assert.equal((await api.chunk(id, "metadata/root.json", bytes, 2)).data.failure.code, "INVALID_CHUNK_INDEX");
  // A chunk longer than declared is cut off and not kept.
  const long = await api.chunk(id, "metadata/root.json", bytes, 0, { body: Buffer.from("y".repeat(CHUNK + 1)) });
  assert.equal(long.data.failure.code, "CHUNK_SIZE_MISMATCH");
  // Session size cap counts every declared file.
  const capped = await api.chunk(id, NEW, bytes, 0, { size: 5000, total: Math.ceil(5000 / CHUNK) });
  assert.equal(capped.data.failure.code, "SESSION_TOO_LARGE");
  assert.equal((await api.call("POST", `/sessions/${id}/file?path=metadata/root.json`)).data.failure.code, "UPLOAD_INCOMPLETE");
  const status = (await api.call("GET", `/sessions/${id}`)).data;
  assert.deepEqual(status.files, []);
  assert.equal((await api.call("GET", "/sessions/not-a-session")).data.failure.code, "SESSION_NOT_FOUND");
});

test("a failed verification blocks publishing, and changes after verification need a new one", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f);
  const before = treeState(f.volume);
  const id = (await api.call("POST", "/sessions")).data.id;
  for (const rel of f.files.filter((rel) => rel !== NEW)) await api.upload(id, f.repo2, rel);
  const failed = await api.call("POST", `/sessions/${id}/verify`);
  assert.equal(failed.code, 200);
  assert.deepEqual(failed.data.ok, false);
  assert.equal(failed.data.failure.code, "TARGET_FILE_MISSING");
  const blocked = await api.call("POST", `/sessions/${id}/publish`, { body: { verification_id: failed.data.verificationId } });
  assert.equal(blocked.data.failure.code, "NOT_VERIFIED");

  await api.upload(id, f.repo2, NEW);
  const verified = await api.call("POST", `/sessions/${id}/verify`);
  assert.equal(verified.data.ok, true);
  // Re-uploading a file after verification invalidates it.
  await api.upload(id, f.repo2, "targets/releases.json");
  const stale = await api.call("POST", `/sessions/${id}/publish`, { body: { verification_id: verified.data.verificationId } });
  assert.equal(stale.data.failure.code, "NOT_VERIFIED");
  assert.deepEqual(treeState(f.volume), before);

  // Discarding a session removes its files.
  assert.equal((await api.call("DELETE", `/sessions/${id}`)).code, 200);
  assert.equal(fs.existsSync(path.join(f.dir, "uploads", id)), false);
});

test("a rejected publish reports the failure and leaves the volume unchanged", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f);
  const id = (await api.call("POST", "/sessions")).data.id;
  for (const rel of f.files) await api.upload(id, f.repo2, rel);
  const verified = await api.call("POST", `/sessions/${id}/verify`);
  assert.equal(verified.data.ok, true);
  // The repository changes between verification and publishing (another publisher went first).
  const repo3 = await f.build("repo3", { previous: f.repo2, version: 3, releases: [f.release("2.0.2")] });
  f.publish(repo3);
  const before = treeState(f.volume);
  const result = await api.call("POST", `/sessions/${id}/publish`, { body: { verification_id: verified.data.verificationId } });
  assert.equal(result.code, 400);
  assert.equal(result.data.failure.code, "VERSION_ROLLBACK");
  assert.deepEqual(treeState(f.volume), before);
  const status = (await api.call("GET", `/sessions/${id}`)).data;
  assert.equal(status.state, "open");
  assert.equal(status.lastFailure.code, "VERSION_ROLLBACK");
  assert.equal(status.verification, null);
});

test("sessions are capped and expire", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f, { maxSessions: 2 });
  const first = (await api.call("POST", "/sessions")).data.id;
  await api.call("POST", "/sessions");
  assert.equal((await api.call("POST", "/sessions")).data.failure.code, "TOO_MANY_SESSIONS");
  api.tick(DAY + 1);
  const next = await api.call("POST", "/sessions");
  assert.equal(next.code, 200);
  assert.equal(fs.existsSync(path.join(f.dir, "uploads", first)), false);
});
