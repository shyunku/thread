// node --test src/routers/adminTuf.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const express = require("express");
const busboy = require("connect-busboy");
const { createTufAdminRouter } = require("./adminTuf");
const { createTufUploads } = require("../modules/tufUploads");
const tufPublish = require("../modules/tufPublish");
const { createFixture, treeState, publicFiles, DAY } = require("../modules/tufTestFixtures");

const NEW = "targets/win/x64/2.0.1/installer.exe";
const CHUNK = 512;
const until = async (done) => {
  for (let tries = 0; !done(); tries++) {
    assert.ok(tries < 500, "waited too long");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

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
  const temporaryFiles = () => fs.readdirSync(path.join(f.dir, "uploads"), { recursive: true }).filter((name) => /\.uploading$/.test(name));
  // A chunk request written by hand: `body` of the 1000 bytes it promises. end: finish the request, without
  // the last boundary of the form. Otherwise the connection breaks once the bytes are on their way.
  const rawChunk = (id, rel, { body, end }) => new Promise((resolve, reject) => {
    const head = '--b\r\nContent-Disposition: form-data; name="file"; filename="chunk"\r\n\r\n';
    const query = new URLSearchParams({ path: rel, chunk_index: "0", total_chunks: "1", file_size: String(CHUNK) });
    const request = http.request(`${base}/sessions/${id}/chunk?${query}`, { method: "PUT", headers: { Authorization: "Bearer admin",
      "Content-Type": "multipart/form-data; boundary=b", "Content-Length": end ? head.length + body.length : 1000 } });
    request.on("response", async (response) => {
      let text = "";
      for await (const data of response) text += data;
      resolve(JSON.parse(text));
    });
    request.on("error", (error) => (end ? reject(error) : resolve(null)));
    request.write(head + body);
    if (end) request.end();
    else until(() => temporaryFiles().length > 0).then(() => request.destroy());
  });
  return { call, chunk, rawChunk, temporaryFiles, upload, uploads, sessions, logs, tick: (ms) => { clock += ms; } };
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
  for (const [method, url] of [["GET", "/published"], ["GET", "/history"], ["POST", "/sessions"], ["GET", `/sessions/${id}`],
    ["PUT", `/sessions/${id}/chunk?path=metadata/root.json&chunk_index=0&total_chunks=1&file_size=1`],
    ["POST", `/sessions/${id}/file?path=metadata/root.json`], ["POST", `/sessions/${id}/check`], ["POST", `/sessions/${id}/verify`],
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
    ["metadata/x/root.json", "UNEXPECTED_FILE"], ["metadata/targets.pem.bak", "UNEXPECTED_FILE"]]) {
    const result = await api.chunk(id, rel, bytes, 0);
    assert.equal(result.data.failure.code, code, rel);
    assert.equal(result.code, 400);
  }
  const bigMetadata = await api.chunk(id, "metadata/root.json", bytes, 0, { size: 1024 * 1024 + 1, total: Math.ceil((1024 * 1024 + 1) / CHUNK) });
  assert.equal(bigMetadata.data.failure.code, "FILE_TOO_LARGE");
  assert.equal((await api.chunk(id, NEW, Buffer.alloc(0), 0, { total: 1 })).data.failure.code, "EMPTY_FILE");
  assert.equal((await api.chunk(id, NEW, bytes, 0, { size: "x" })).data.failure.code, "INVALID_FILE_SIZE");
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

test("the metadata check runs before the installers and lists what is still missing", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f);
  const before = treeState(f.volume);
  const id = (await api.call("POST", "/sessions")).data.id;
  for (const rel of f.files.filter((rel) => rel !== NEW)) await api.upload(id, f.repo2, rel);
  const checked = await api.call("POST", `/sessions/${id}/check`);
  assert.deepEqual([checked.code, checked.data], [200, { ok: true, missing: [NEW] }]);
  // Passing is not a verification and leaves no history entry.
  assert.equal((await api.call("GET", `/sessions/${id}`)).data.verification, null);
  assert.deepEqual((await api.call("GET", "/history")).data.entries, []);
  await api.upload(id, f.repo2, NEW);
  assert.deepEqual((await api.call("POST", `/sessions/${id}/check`)).data, { ok: true, missing: [] });

  assert.deepEqual(treeState(f.volume), before);

  // A refusal has the same shape as from verify and is recorded once.
  f.publish(f.repo2);
  const refused = (await api.call("POST", "/sessions")).data.id;
  for (const rel of f.files.filter((rel) => rel !== NEW)) await api.upload(refused, f.repo1, rel);
  const result = await api.call("POST", `/sessions/${refused}/check`);
  assert.equal(result.code, 200);
  assert.equal(result.data.ok, false);
  assert.equal(result.data.failure.code, "VERSION_ROLLBACK");
  const entries = (await api.call("GET", "/history")).data.entries;
  assert.deepEqual(entries.map((entry) => [entry.outcome, entry.code, entry.from, entry.to]), [["rejected", "VERSION_ROLLBACK", 2, 1]]);
  assert.equal((await api.call("POST", "/sessions/00000000-0000-4000-8000-000000000000/check")).data.failure.code, "SESSION_NOT_FOUND");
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

test("the history lists publishes and failed attempts and never gets in their way", async (t) => {
  const f = await releaseFixture(t);
  // The first publish breaks after its verification passed; the next ones are the real thing.
  let broken = true;
  const publish = (options) => tufPublish.publishStaged({ ...options,
    hooks: { beforeRename: () => { if (broken) { broken = false; throw Error("DISK_FULL"); } } } });
  const api = await server(t, f, { publish });
  const history = async (from = api) => {
    const result = await from.call("GET", "/history");
    assert.equal(result.code, 200);
    assert.deepEqual(Object.keys(result.data), ["entries"]);
    return result.data.entries;
  };
  assert.deepEqual(await history(), []);

  const id = (await api.call("POST", "/sessions")).data.id;
  const verify = async () => (await api.call("POST", `/sessions/${id}/verify`)).data;
  const publishAs = (verificationId) => api.call("POST", `/sessions/${id}/publish`, { body: { verification_id: verificationId } });
  for (const rel of f.files.filter((rel) => rel !== NEW)) await api.upload(id, f.repo2, rel);
  const refused = await verify();
  await publishAs(refused.verificationId); // NOT_VERIFIED: refused before any attempt, no entry
  await api.upload(id, f.repo2, NEW);
  assert.equal((await publishAs((await verify()).verificationId)).data.failure.code, "PUBLISH_FAILED");
  const { verificationId } = await verify();
  assert.equal((await publishAs(verificationId)).data.published, true);
  assert.equal((await publishAs(verificationId)).data.repeated, true);

  const entries = await history();
  const common = { source: "admin", from: 1, to: 2, rootRotated: false,
    releases: [{ platform: "win", arch: "x64", version: "2.0.1", mandatory: false }] };
  assert.deepEqual(entries.map(({ id: entryId, at, ...entry }) => entry), [
    { ...common, outcome: "published", code: null, reason: null },
    { ...common, outcome: "failed", code: "PUBLISH_FAILED", reason: "DISK_FULL; the published repository was left unchanged" },
    { ...common, outcome: "rejected", code: "TARGET_FILE_MISSING", reason: NEW }]);
  for (const entry of entries) assert.equal(new Date(entry.at).toISOString(), entry.at);

  // Expired sessions are cleaned up, the history is not, and a restarted server still has it.
  api.tick(2 * DAY);
  assert.deepEqual(await api.uploads.cleanup(), [id]);
  assert.deepEqual(await history(), entries);
  const restarted = await server(t, f);
  assert.deepEqual(await history(restarted), entries);

  // Without a usable history everything else answers as before.
  const dir = path.join(f.dir, "uploads", "history");
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, "not a directory");
  f.publish(f.repo1);
  const next = (await restarted.call("POST", "/sessions")).data.id;
  for (const rel of f.files.filter((rel) => rel !== NEW)) await restarted.upload(next, f.repo2, rel);
  assert.equal((await restarted.call("POST", `/sessions/${next}/verify`)).data.failure.code, "TARGET_FILE_MISSING");
  await restarted.upload(next, f.repo2, NEW);
  const verified = (await restarted.call("POST", `/sessions/${next}/verify`)).data;
  const result = await restarted.call("POST", `/sessions/${next}/publish`, { body: { verification_id: verified.verificationId } });
  assert.equal(result.code, 200, result.msg);
  assert.equal(result.data.published, true);
  assert.deepEqual(await history(restarted), []);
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

test("published and unused sessions do not take the places of uploads", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f, { maxSessions: 2 });
  const exists = (id) => fs.existsSync(path.join(f.dir, "uploads", id));
  const create = async () => (await api.call("POST", "/sessions")).data;
  const done = (await create()).id;
  for (const rel of f.files) await api.upload(done, f.repo2, rel);
  const { verificationId } = (await api.call("POST", `/sessions/${done}/verify`)).data;
  assert.equal((await api.call("POST", `/sessions/${done}/publish`, { body: { verification_id: verificationId } })).code, 200);

  // The answer to the first of these was lost, so nobody uses it.
  const unused = (await create()).id;
  const used = (await create()).id;
  await api.chunk(used, "metadata/root.json", Buffer.from("x"), 0);
  assert.equal((await create()).failure.code, "TOO_MANY_SESSIONS");
  api.tick(9 * 60 * 1000);
  assert.equal((await create()).failure.code, "TOO_MANY_SESSIONS");
  api.tick(2 * 60 * 1000);
  assert.ok((await create()).id);
  assert.deepEqual([exists(unused), exists(used), exists(done)], [false, true, true]);
  // The published one still answers a repeated request.
  assert.equal((await api.call("POST", `/sessions/${done}/publish`, { body: { verification_id: verificationId } })).data.repeated, true);
});

test("a file that cannot be published is refused by its name and size, and that attempt is in the history", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f);
  const id = (await api.call("POST", "/sessions")).data.id;
  for (const rel of f.files.filter((rel) => rel !== NEW)) await api.upload(id, f.repo2, rel);
  const check = async (...files) => (await api.call("POST", `/sessions/${id}/check`, { body: { files } })).data;
  const installer = { path: NEW, size: 1500 };
  assert.deepEqual(await check(installer), { ok: true, missing: [NEW] });
  assert.deepEqual(await check(), { ok: true, missing: [NEW] });

  const cases = [["targets/win/x64/2.0.1/notes.txt", 9, "UNEXPECTED_FILE"], ["metadata/targets.pem.bak", 28, "UNEXPECTED_FILE"],
    ["targets/win/x64/9.9.9/installer.exe", 9, "UNLISTED_FILE"], [NEW, 0, "EMPTY_FILE"], [NEW, 3 * 1024 ** 3, "FILE_TOO_LARGE"],
    ["metadata/root.json", 0, "EMPTY_FILE"], ["metadata/targets.pem", 9, "FORBIDDEN_FILE"], ["../x", 9, "INVALID_PATH"]];
  for (const [rel, size, code] of cases) {
    assert.deepEqual(await check(installer, { path: rel, size }), { ok: false, failure: { code, reason: rel } }, rel);
    const [entry] = (await api.call("GET", "/history")).data.entries;
    assert.deepEqual([entry.outcome, entry.code, entry.reason, entry.from, entry.to], ["rejected", code, rel, 1, 2]);
  }
  assert.equal((await api.call("GET", "/history")).data.entries.length, cases.length);
  assert.equal((await api.call("GET", `/sessions/${id}`)).data.files.length, f.files.length - 1);
  for (const files of ["x", [null], [{ size: 1 }]])
    assert.equal((await api.call("POST", `/sessions/${id}/check`, { body: { files } })).data.failure.code, "INVALID_PATH");

  // The metadata is looked at first, and the published repository with a stray file is refused as well.
  f.publish(f.repo2);
  assert.deepEqual(await check(), { ok: true, missing: [] });
  assert.equal((await check({ path: "targets/notes.txt", size: 1 })).failure.code, "UNEXPECTED_FILE");
  f.publish(await f.build("repo3", { previous: f.repo2, version: 3, releases: [f.release("2.0.2")] }));
  assert.equal((await check({ path: "targets/notes.txt", size: 1 })).failure.code, "VERSION_ROLLBACK");
});

test("a refusal that is asked for again is one attempt in the history", async (t) => {
  const f = await releaseFixture(t);
  const api = await server(t, f);
  const id = (await api.call("POST", "/sessions")).data.id;
  for (const rel of f.files.filter((rel) => rel !== NEW)) await api.upload(id, f.repo2, rel);
  const codes = async () => (await api.call("GET", "/history")).data.entries.map((entry) => entry.code).reverse();
  const stray = { body: { files: [{ path: "targets/notes.txt", size: 1 }] } };
  await Promise.all([1, 2].map(() => api.call("POST", `/sessions/${id}/check`, stray)));
  await api.call("POST", `/sessions/${id}/check`, stray);
  assert.deepEqual(await codes(), ["UNEXPECTED_FILE"]);
  for (let count = 0; count < 2; count++)
    assert.equal((await api.call("POST", `/sessions/${id}/verify`)).data.failure.code, "TARGET_FILE_MISSING");
  assert.deepEqual(await codes(), ["UNEXPECTED_FILE", "TARGET_FILE_MISSING"]);
  // Other files, refused for the same reason: a new attempt.
  await api.upload(id, f.repo2, "targets/releases.json");
  await api.call("POST", `/sessions/${id}/verify`);
  assert.deepEqual(await codes(), ["UNEXPECTED_FILE", "TARGET_FILE_MISSING", "TARGET_FILE_MISSING"]);
});

test("an upload that is cancelled during the check leaves no failure in the history", async (t) => {
  const f = await releaseFixture(t);
  let cancel = null;
  const api = await server(t, f, { now: () => { cancel?.(); return Date.now(); } });
  const id = (await api.call("POST", "/sessions")).data.id;
  for (const rel of f.files.filter((rel) => rel !== NEW)) await api.upload(id, f.repo2, rel);
  cancel = () => fs.rmSync(path.join(f.dir, "uploads", id), { recursive: true, force: true });
  assert.equal((await api.call("POST", `/sessions/${id}/check`)).data.failure.code, "SESSION_NOT_FOUND");
  cancel = null;
  assert.deepEqual((await api.call("GET", "/history")).data.entries, []);
});

test("a chunk that breaks off is not kept open, and a form without an end is only refused", async (t) => {
  const f = await releaseFixture(t);
  const opened = [];
  const { createWriteStream } = fs;
  t.mock.method(fs, "createWriteStream", (...args) => {
    const stream = createWriteStream(...args);
    opened.push(stream);
    return stream;
  });
  const api = await server(t, f);
  const id = (await api.call("POST", "/sessions")).data.id;
  assert.equal(await api.rawChunk(id, NEW, { body: "MZ".repeat(50) }), null);
  await until(() => opened.length === 1 && opened[0].closed && !api.temporaryFiles().length);
  const refused = await api.rawChunk(id, NEW, { body: "MZ".repeat(50), end: true });
  assert.match(refused.data.failure.code, /^(INVALID_MULTIPART|CHUNK_SIZE_MISMATCH)$/);
  await until(() => opened.every((stream) => stream.closed) && !api.temporaryFiles().length);
  // The server goes on and takes the same chunk again.
  assert.equal((await api.chunk(id, NEW, Buffer.alloc(CHUNK, "x"), 0)).code, 200);
});
