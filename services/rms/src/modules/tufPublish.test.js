// node --test src/modules/tufPublish.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const tufPublish = require("./tufPublish");
const rules = require("./tufRepositoryRules.cjs");
const { DAY, createFixture, newKeys, signRoot, resign, treeState, publicFiles } = require("./tufTestFixtures");

const NEW = "win/x64/2.0.1/installer.exe";
const OLD = "win/x64/2.0.0/installer.exe";

// Published repo-1 (2.0.0, mandatory) and a staged repo-2 that adds 2.0.1, as the local tool builds them.
async function releaseFixture(t) {
  const f = createFixture(t);
  f.repo1 = await f.build("repo1", { version: 1, releases: [f.release("2.0.0", true)] });
  f.repo2 = await f.build("repo2", { previous: f.repo1, version: 2, releases: [f.release("2.0.1")] });
  f.volume = f.publish(f.repo1);
  f.staged = f.stage(f.repo2, "staged", [NEW]);
  return f;
}
const failureOf = async (promise) => {
  try { await promise; } catch (error) { return tufPublish.toFailure(error); }
  assert.fail("expected a rejection");
};
// Publishing a rejected repository must leave the published volume exactly as it was.
async function assertRejected(f, stagedDir, code, options = {}) {
  const before = treeState(f.volume);
  const failure = await failureOf(tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: stagedDir, ...options }));
  assert.equal(failure.code, code, `${failure.code}: ${failure.reason}`);
  assert.deepEqual(treeState(f.volume), before);
  const staging = path.join(f.volume, tufPublish.STAGING);
  if (fs.existsSync(staging)) assert.deepEqual(fs.readdirSync(staging), []);
  assert.equal(fs.existsSync(path.join(f.volume, tufPublish.LOCK)), false);
  return failure;
}

test("strict path rules accept only public repository files", () => {
  for (const rel of ["metadata/root.json", "metadata/timestamp.json", "metadata/12.root.json", "targets/releases.json",
    "targets/win/x64/2.0.1/installer.exe", "targets/mac/universal/2.1.0-beta.1/installer.dmg"])
    assert.ok(tufPublish.classifyPath(rel), rel);
  for (const [rel, code] of [
    ["metadata/targets.pem", "FORBIDDEN_FILE"], ["READY", "FORBIDDEN_FILE"], ["plan-30.json", "FORBIDDEN_FILE"],
    ["targets/release-passphrases.json", "FORBIDDEN_FILE"], ["metadata/.env", "FORBIDDEN_FILE"],
    ["../metadata/root.json", "INVALID_PATH"], ["metadata//root.json", "INVALID_PATH"], ["/metadata/root.json", "INVALID_PATH"],
    ["metadata\\root.json", "INVALID_PATH"], ["metadata/0.root.json", "UNEXPECTED_FILE"], ["metadata/x/root.json", "UNEXPECTED_FILE"],
    ["targets/notes.txt", "UNEXPECTED_FILE"], ["targets/win/x64/2.0.1/installer.dmg", "UNEXPECTED_FILE"],
    ["targets/win/x64/latest/installer.exe", "UNEXPECTED_FILE"], ["targets/linux/x64/2.0.1/installer.exe", "UNEXPECTED_FILE"],
    ["other/root.json", "UNEXPECTED_FILE"],
  ]) assert.throws(() => tufPublish.classifyPath(rel), (error) => tufPublish.toFailure(error).code === code, rel);
});

test("the next repository built by the local tool is verified and published in client-safe order", async (t) => {
  const f = await releaseFixture(t);
  const metadataOnly = f.stage(f.repo2, "metadata-only");
  assert.deepEqual(await tufPublish.listMissing({ repositoryDir: f.volume, stagedDir: metadataOnly }), [`targets/${NEW}`]);

  const { summary } = await tufPublish.verifyStaged({ repositoryDir: f.volume, stagedDir: f.staged });
  assert.deepEqual(summary.current, { root: 1, targets: 1, snapshot: 1, timestamp: 1 });
  assert.deepEqual(summary.next, { root: 1, targets: 2, snapshot: 2, timestamp: 2 });
  assert.equal(summary.rootRotation, null);
  assert.deepEqual(summary.releases.map(({ version, mandatory, status }) => [version, mandatory, status]),
    [["2.0.1", false, "new"], ["2.0.0", true, "published"]]);
  assert.equal(summary.releases[0].length, fs.statSync(path.join(f.repo2, "targets", NEW)).size);
  assert.equal(summary.expires.timestamp, f.metaExpires);
  assert.deepEqual(summary.warnings.map((w) => w.code), ["EXPIRES_SOON", "EXPIRES_SOON", "EXPIRES_SOON", "EXPIRES_SOON"]);

  const renamed = [];
  const result = await tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: f.staged,
    hooks: { beforeRename: (step) => { renamed.push(step.path); } } });
  assert.equal(result.published, true);
  assert.deepEqual(renamed, [`targets/${NEW}`, "targets/releases.json", "metadata/targets.json",
    "metadata/snapshot.json", "metadata/timestamp.json"]);
  for (const rel of publicFiles(f.repo2))
    assert.ok(fs.readFileSync(path.join(f.volume, rel)).equals(fs.readFileSync(path.join(f.repo2, rel))), rel);
  assert.equal((await tufPublish.checkPublished({ repositoryDir: f.volume })).versions.timestamp, 2);
  assert.deepEqual(fs.readdirSync(path.join(f.volume, ".staging")), []);
  assert.equal(fs.existsSync(path.join(f.volume, tufPublish.LOCK)), false);

  // Publishing the same repository again changes nothing (idempotent).
  const before = treeState(f.volume);
  const again = await tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: f.staged,
    hooks: { beforeRename: () => assert.fail("nothing to move") } });
  assert.equal(again.alreadyPublished, true);
  assert.equal(again.published, false);
  assert.deepEqual(treeState(f.volume), before);
});

test("a full local repository with every installer is accepted too", async (t) => {
  const f = await releaseFixture(t);
  const full = f.stage(f.repo2, "full", [OLD, NEW]);
  const { summary } = await tufPublish.verifyStaged({ repositoryDir: f.volume, stagedDir: full });
  assert.deepEqual(summary.plan.filter((step) => step.path === `targets/${OLD}`).map((step) => step.action), ["unchanged"]);
});

test("root N+1 signed by the published root is accepted; a foreign or skipping root is not", async (t) => {
  const f = createFixture(t);
  const repo1 = await f.build("repo1", { version: 1, releases: [f.release("2.0.0")] });
  const rotated = newKeys();
  const root2 = signRoot({ version: 2, keys: rotated, signers: [f.keys.root, rotated.root], expires: f.rootExpires });
  const repo2 = await f.build("repo2", { previous: repo1, version: 2, rootBytes: root2, signing: rotated,
    releases: [f.release("2.0.1")] });
  f.volume = f.publish(repo1);
  const staged = f.stage(repo2, "staged", [NEW]);

  // Not signed by the published root key: rejected even though it signs itself.
  const foreign = { ...rotated, root: newKeys().root };
  const bad = f.stage(repo2, "foreign", [NEW]);
  const foreignRoot = signRoot({ version: 2, keys: foreign, signers: [foreign.root], expires: f.rootExpires });
  for (const name of ["root.json", "2.root.json"]) fs.writeFileSync(path.join(bad, "metadata", name), foreignRoot);
  assert.match((await assertRejected(f, bad, "ROOT_UPDATE_REJECTED")).reason, /signed by 0\/1 keys/);
  // Signed by the new key only, not the previous root: rejected.
  const unsigned = signRoot({ version: 2, keys: rotated, signers: [rotated.root], expires: f.rootExpires });
  for (const name of ["root.json", "2.root.json"]) fs.writeFileSync(path.join(bad, "metadata", name), unsigned);
  await assertRejected(f, bad, "ROOT_UPDATE_REJECTED");
  // Root 3 cannot skip root 2.
  const root3 = signRoot({ version: 3, keys: rotated, signers: [f.keys.root, rotated.root], expires: f.rootExpires });
  fs.writeFileSync(path.join(bad, "metadata", "root.json"), root3);
  await assertRejected(f, bad, "ROOT_VERSION_GAP");

  const { summary } = await tufPublish.verifyStaged({ repositoryDir: f.volume, stagedDir: staged });
  assert.deepEqual(summary.rootRotation, { from: 1, to: 2, changedKeys: ["root", "targets", "snapshot", "timestamp"] });
  const renamed = [];
  await tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: staged,
    hooks: { beforeRename: (step) => { renamed.push(step.path); } } });
  assert.deepEqual(renamed, [`targets/${NEW}`, "targets/releases.json", "metadata/2.root.json", "metadata/targets.json",
    "metadata/snapshot.json", "metadata/root.json", "metadata/timestamp.json"]);
  assert.equal((await tufPublish.checkPublished({ repositoryDir: f.volume })).versions.root, 2);
});

test("tampered, rolled back, expired, unknown, unlisted and secret files are rejected without touching the volume", async (t) => {
  const f = await releaseFixture(t);
  const variant = (name, change) => { const dir = f.stage(f.repo2, name, [NEW]); change(dir); return dir; };
  const write = (dir, rel, bytes) => { const file = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); };

  // Tampered installer, same length: only the signed hash catches it.
  await assertRejected(f, variant("tampered-installer", (dir) => {
    const file = path.join(dir, "targets", NEW), bytes = fs.readFileSync(file);
    bytes[bytes.length - 1] ^= 1;
    fs.writeFileSync(file, bytes);
  }), "TARGET_FILE_MISMATCH");
  // Tampered metadata: the snapshot's pinned hash no longer matches targets.json.
  await assertRejected(f, variant("tampered-metadata", (dir) => {
    const file = path.join(dir, "metadata", "targets.json");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"mandatory":false', '"mandatory":true'));
  }), "TARGETS_REJECTED");
  // Missing new installer.
  await assertRejected(f, f.stage(f.repo2, "no-installer"), "TARGET_FILE_MISSING");
  // Unknown and unlisted files.
  await assertRejected(f, variant("unknown", (dir) => write(dir, "targets/notes.txt", "x")), "UNEXPECTED_FILE");
  await assertRejected(f, variant("unknown-top", (dir) => write(dir, "extra/file.json", "x")), "UNEXPECTED_FILE");
  await assertRejected(f, variant("unlisted", (dir) => write(dir, "targets/win/x64/9.9.9/installer.exe", "MZ")), "UNLISTED_FILE");
  // Signing material, plans and READY never belong in an upload.
  await assertRejected(f, variant("key", (dir) => write(dir, "metadata/targets.pem", "key")), "FORBIDDEN_FILE");
  await assertRejected(f, variant("ready", (dir) => write(dir, "READY", "{}")), "FORBIDDEN_FILE");
  await assertRejected(f, variant("plan", (dir) => write(dir, "plan-2.json", "{}")), "FORBIDDEN_FILE");
  await assertRejected(f, variant("passphrases", (dir) => write(dir, "targets/release-passphrases.json", "{}")), "FORBIDDEN_FILE");
  // Files already published keep their bytes.
  await assertRejected(f, variant("changed-installer", (dir) => write(dir, `targets/${OLD}`, "MZ-REPLACED")), "PUBLISHED_FILE_CHANGED");
  await assertRejected(f, variant("changed-root", (dir) => fs.appendFileSync(path.join(dir, "metadata", "1.root.json"), " ")), "PUBLISHED_FILE_CHANGED");
  // Well-signed metadata that changes or drops a published release.
  await assertRejected(f, variant("mandatory-flip", (dir) => resign(dir, f.keys, (signed) => {
    signed.targets[OLD].unrecognizedFields.custom.thread.mandatory = false;
  })), "PUBLISHED_RELEASE_CHANGED");
  await assertRejected(f, variant("removed", (dir) => resign(dir, f.keys, (signed, catalog) => {
    delete signed.targets[OLD];
    catalog.releases = catalog.releases.filter((row) => row.version !== "2.0.0");
  })), "PUBLISHED_RELEASE_REMOVED");
  await assertRejected(f, variant("beta-mandatory", (dir) => resign(dir, f.keys, (signed, catalog) => {
    const entry = signed.targets[NEW];
    signed.targets["win/x64/2.0.2-beta.1/installer.exe"] = entry;
    entry.unrecognizedFields.custom.thread = { ...entry.unrecognizedFields.custom.thread, version: "2.0.2-beta.1", mandatory: true };
    delete signed.targets[NEW];
    catalog.releases = catalog.releases.map((row) => row.version === "2.0.1" ? { ...row, version: "2.0.2-beta.1" } : row);
  })), "BETA_CANNOT_BE_MANDATORY");
  // Expired metadata (the published root is still valid at that time).
  await assertRejected(f, f.staged, "METADATA_EXPIRED", { now: Date.now() + 2.5 * DAY });
  // Rollback: once repo-3 is live, repo-2 is older.
  const repo3 = await f.build("repo3", { previous: f.repo2, version: 3, releases: [f.release("2.0.2")] });
  f.volume = f.publish(repo3, "volume3");
  const rollback = await assertRejected(f, f.staged, "VERSION_ROLLBACK");
  assert.match(rollback.reason, /published 3, staged 2/);
});

test("a failure while publishing puts every file back", async (t) => {
  const f = await releaseFixture(t);
  for (const failAt of [`targets/${NEW}`, "metadata/snapshot.json", "metadata/timestamp.json"]) {
    const before = treeState(f.volume);
    const failure = await failureOf(tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: f.staged,
      hooks: { beforeRename: (step) => { if (step.path === failAt) throw Error("DISK_FULL"); } } }));
    assert.equal(failure.code, "PUBLISH_FAILED");
    assert.match(failure.reason, /^DISK_FULL; the published repository was left unchanged/);
    assert.deepEqual(treeState(f.volume), before, failAt);
    assert.deepEqual(fs.readdirSync(path.join(f.volume, ".staging")), []);
    assert.equal(fs.existsSync(path.join(f.volume, tufPublish.LOCK)), false);
  }
  await tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: f.staged });
  assert.equal((await tufPublish.checkPublished({ repositoryDir: f.volume })).versions.timestamp, 2);
});

test("a publish interrupted by a crash is undone before the next publish", async (t) => {
  const f = await releaseFixture(t);
  const original = treeState(f.volume);
  const crashed = path.join(f.dir, "crashed");
  // Capture the volume just before timestamp.json would move (some files already renamed), then fail.
  await failureOf(tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: f.staged, hooks: {
    beforeRename: (step) => {
      if (step.path !== "metadata/timestamp.json") return;
      fs.cpSync(f.volume, crashed, { recursive: true });
      throw Error("CRASH");
    } } }));
  // Put the crashed state back: partial renames, a journal and a lock of a process that is gone.
  fs.rmSync(f.volume, { recursive: true, force: true });
  fs.cpSync(crashed, f.volume, { recursive: true });
  assert.notDeepEqual(treeState(f.volume), original);
  fs.writeFileSync(path.join(f.volume, tufPublish.LOCK), JSON.stringify({ pid: 2 ** 22 + 7, host: os.hostname(),
    startedAt: new Date().toISOString() }));
  // Before anything else, the next run rolls the journal back (metadata-only staging is rejected
  // after recovery, which shows the recovered volume equals the original).
  const metadataOnly = f.stage(f.repo2, "metadata-only");
  await failureOf(tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: metadataOnly }));
  assert.deepEqual(treeState(f.volume), original);
  await tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: f.staged });
  assert.equal((await tufPublish.checkPublished({ repositoryDir: f.volume })).versions.timestamp, 2);
});

test("only one publisher runs at a time", async (t) => {
  const f = await releaseFixture(t);
  fs.writeFileSync(path.join(f.volume, tufPublish.LOCK), JSON.stringify({ pid: process.pid, host: os.hostname(),
    startedAt: new Date().toISOString() }));
  const before = treeState(f.volume);
  assert.equal((await failureOf(tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: f.staged }))).code,
    "PUBLISH_IN_PROGRESS");
  assert.deepEqual(treeState(f.volume), before);
  // A lock older than the stale limit is taken over.
  fs.writeFileSync(path.join(f.volume, tufPublish.LOCK), JSON.stringify({ pid: process.pid, host: "other-container",
    startedAt: new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString() }));
  assert.equal((await tufPublish.publishStaged({ repositoryDir: f.volume, sourceDir: f.staged })).published, true);
});

test("the published repository is described without hashing and checked in full on request", async (t) => {
  const f = await releaseFixture(t);
  const described = tufPublish.describePublished({ repositoryDir: f.volume });
  assert.deepEqual(described.versions, { root: 1, targets: 1, snapshot: 1, timestamp: 1 });
  assert.deepEqual(described.releases.map((row) => [row.version, row.mandatory]), [["2.0.0", true]]);
  assert.equal(tufPublish.describePublished({ repositoryDir: f.volume, now: Date.now() + 2.5 * DAY }).expired.timestamp, true);
  fs.appendFileSync(path.join(f.volume, "targets", OLD), "x");
  assert.equal((await failureOf(tufPublish.checkPublished({ repositoryDir: f.volume }))).code, "TARGET_FILE_MISMATCH");
  assert.equal(rules.LIMITS.installer, 2 * 1024 ** 3);
});
