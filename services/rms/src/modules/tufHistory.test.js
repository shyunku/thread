// node --test src/modules/tufHistory.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createTufHistory, describeAttempt, MAX_ENTRIES } = require("./tufHistory");
const tufPublish = require("./tufPublish");
const { createFixture, newKeys, signRoot, resign, treeState } = require("./tufTestFixtures");

const NEW = "win/x64/2.0.1/installer.exe";
const CLI = path.resolve(__dirname, "../../scripts/publishTuf.js");

async function releaseFixture(t) {
  const f = createFixture(t);
  f.repo1 = await f.build("repo1", { version: 1, releases: [f.release("2.0.0", true)] });
  f.repo2 = await f.build("repo2", { previous: f.repo1, version: 2, releases: [f.release("2.0.1")] });
  f.volume = f.publish(f.repo1);
  f.uploads = path.join(f.dir, "uploads");
  f.historyDir = path.join(f.uploads, "history");
  // The CLI as the one-off RMS container runs it: same environment variables, another working directory.
  f.cli = (...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { cwd: f.dir, encoding: "utf8",
      env: { ...process.env, TUF_PUBLISH_DIR: f.volume, TUF_UPLOAD_DIR: f.uploads } });
    return { status, stdout, stderr };
  };
  // ./tuf-repository is what /tuf/ serves: the same volume.
  fs.symlinkSync(f.volume, path.join(f.dir, "tuf-repository"), "junction");
  return f;
}
const published = (version) => ({ alreadyPublished: false, current: { timestamp: version - 1 }, next: { timestamp: version },
  releases: [], rootRotation: null });
const withoutIds = ({ entries }) => entries.map(({ id, at, ...entry }) => entry);

test("the history keeps the newest entries across concurrent writers and skips broken files", async (t) => {
  const f = createFixture(t);
  const server = createTufHistory({ uploadDir: f.dir });
  const cli = createTufHistory({ uploadDir: f.dir });
  assert.deepEqual(await server.list(), { entries: [] });
  const dir = path.join(f.dir, "history");
  assert.equal(fs.existsSync(dir), false);

  await Promise.all(Array.from({ length: 70 }, (_, i) => [server.published("admin", published(i + 2)),
    cli.published("ssh", published(i + 2))]).flat());
  await server.published("admin", published(100));
  const { entries } = await cli.list();
  assert.equal(entries.length, MAX_ENTRIES);
  assert.equal(fs.readdirSync(dir).length, MAX_ENTRIES);
  assert.equal(new Set(entries.map((entry) => entry.id)).size, MAX_ENTRIES);
  assert.deepEqual(entries.map((entry) => entry.at), entries.map((entry) => entry.at).sort().reverse());
  assert.equal(entries[0].to, 100);

  // A half-written, a foreign and an unrelated file: skipped, and only entry files are ever deleted.
  const [newest] = fs.readdirSync(dir).sort().reverse();
  fs.writeFileSync(path.join(dir, newest), '{"id":"');
  fs.writeFileSync(path.join(dir, "999999999999999-00000000-0000-4000-8000-000000000000.json"), '{"outcome":"other"}');
  fs.writeFileSync(path.join(dir, "notes.txt"), "x");
  const rest = (await server.list()).entries;
  assert.equal(rest.length, MAX_ENTRIES - 2);
  assert.ok(rest.every((entry) => entry.to !== 100));
  await server.published("admin", published(101));
  assert.equal(fs.existsSync(path.join(dir, "notes.txt")), true);
  assert.equal(fs.readdirSync(dir).length, MAX_ENTRIES + 1);
});

test("a history that cannot be written or read is only logged", async (t) => {
  const f = createFixture(t);
  fs.writeFileSync(path.join(f.dir, "history"), "not a directory");
  const logs = [];
  const history = createTufHistory({ uploadDir: f.dir, log: { warn: (line) => logs.push(line) } });
  await history.published("admin", published(2));
  await history.published("admin", {});
  await history.notPublished("ssh", Error("VERSION_ROLLBACK: published 3, staged 2"), {});
  assert.deepEqual(await history.list(), { entries: [] });
  assert.equal(logs.length, 4);
  assert.ok(logs.every((line) => /^\[tuf\] history (entry not written|not readable): \w+$/.test(line)), logs.join("\n"));
});

test("refused repositories and broken publishes are told apart, with short reasons", async (t) => {
  const f = createFixture(t);
  const history = createTufHistory({ uploadDir: f.dir });
  const attempt = { from: 1, to: 2, releases: [], rootRotated: false };
  for (const [error, outcome, code] of [
    [Error("TARGETS_REJECTED: targets was signed by 0/1 keys"), "rejected", "TARGETS_REJECTED"],
    [Error("PUBLISHED_FILE_CHANGED: metadata/1.root.json"), "rejected", "PUBLISHED_FILE_CHANGED"],
    [Error('Unexpected token in {"signed"'), "rejected", "INTERNAL_ERROR"],
    [Error("PUBLISH_FAILED: ENOSPC; the published repository was left unchanged"), "failed", "PUBLISH_FAILED"],
    [Error("PUBLISH_IN_PROGRESS"), "failed", "PUBLISH_IN_PROGRESS"],
    [Error("PUBLISHED_REPOSITORY_INVALID: metadata/root.json"), "failed", "PUBLISHED_REPOSITORY_INVALID"],
    [Object.assign(Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" }), "failed", "ENOSPC"],
  ]) {
    await history.notPublished("admin", error, attempt);
    const [entry] = (await history.list()).entries;
    assert.deepEqual([entry.outcome, entry.code], [outcome, code], error.message);
    assert.doesNotMatch(entry.reason, /signed"/);
  }
  // A system error names folders of the server: only its code is kept.
  await history.notPublished("admin", Object.assign(Error("ENOENT: no such file or directory, lstat '/app/tuf-uploads/x/root.json'"),
    { code: "ENOENT", syscall: "lstat" }), attempt);
  assert.equal((await history.list()).entries[0].reason, "ENOENT");
  await history.notPublished("admin", Error(`UNEXPECTED_FILE: targets/a\nb${"x".repeat(900)}`), attempt);
  const [entry] = (await history.list()).entries;
  assert.equal(entry.reason.length, 300);
  assert.match(entry.reason, /^targets\/a bx/);
});

test("an attempt is described from metadata that is not trusted", async (t) => {
  const f = await releaseFixture(t);
  const describe = (stagedDir) => describeAttempt({ repositoryDir: f.volume, stagedDir });
  const release = { platform: "win", arch: "x64", version: "2.0.1", mandatory: false };
  assert.deepEqual(describe(f.stage(f.repo2, "staged")), { from: 1, to: 2, releases: [release], rootRotated: false });
  // A target that is not named like a release, or whose attributes do not match its name, is left out.
  const odd = f.stage(f.repo2, "odd");
  resign(odd, f.keys, (signed) => {
    signed.targets["notes/<b>x</b>"] = signed.targets[NEW];
    signed.targets["win/x64/2.0.2/installer.exe"] = signed.targets[NEW];
  });
  assert.deepEqual(describe(odd).releases, [release]);
  const rotated = f.stage(f.repo2, "rotated");
  fs.writeFileSync(path.join(rotated, "metadata", "root.json"),
    signRoot({ version: 2, keys: newKeys(), signers: [], expires: f.rootExpires }));
  assert.equal(describe(rotated).rootRotated, true);

  const broken = f.stage(f.repo2, "broken");
  fs.writeFileSync(path.join(broken, "metadata", "timestamp.json"), "{");
  fs.writeFileSync(path.join(broken, "metadata", "targets.json"), "null");
  assert.deepEqual(describe(broken), { from: 1, to: null, releases: [], rootRotated: false });
  assert.deepEqual(describe(path.join(f.dir, "missing")), { from: 1, to: null, releases: [], rootRotated: false });
  assert.deepEqual(describeAttempt({ repositoryDir: path.join(f.dir, "missing"), stagedDir: odd }),
    { from: null, to: 2, releases: [], rootRotated: false });
});

test("the SSH CLI records publishes and refusals, and nothing in its read-only modes", async (t) => {
  const f = await releaseFixture(t);
  const history = createTufHistory({ uploadDir: f.uploads });
  const staged = f.stage(f.repo2, "staged", [NEW]);
  const incomplete = f.stage(f.repo2, "incomplete");
  assert.equal(f.cli("--dry-run", staged).status, 0);
  assert.equal(f.cli("--dry-run", incomplete).status, 1);
  assert.equal(f.cli("--list-missing", incomplete).stdout.trim(), `targets/${NEW}`);
  assert.equal(f.cli("--check").status, 0);
  assert.equal(fs.existsSync(f.uploads), false);

  const refused = f.cli(incomplete);
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr.trim(), `TARGET_FILE_MISSING: targets/${NEW}`);
  const done = f.cli(staged);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(JSON.parse(done.stdout).published, true);
  assert.match(done.stderr, /^PUBLISHED: timestamp 2$/m);
  // Publishing the same repository again changes nothing, so there is no entry for it.
  assert.match(f.cli(staged).stderr, /^ALREADY_PUBLISHED$/m);

  const release = { platform: "win", arch: "x64", version: "2.0.1", mandatory: false };
  assert.deepEqual(withoutIds(await history.list()), [
    { source: "ssh", outcome: "published", code: null, reason: null, from: 1, to: 2, releases: [release], rootRotated: false },
    { source: "ssh", outcome: "rejected", code: "TARGET_FILE_MISSING", reason: `targets/${NEW}`, from: 1, to: 2,
      releases: [release], rootRotated: false }]);
  // The history never lands in the published volume.
  assert.ok(Object.keys(treeState(f.volume)).every((rel) => /^(metadata|targets)\//.test(rel) || rel === ".staging/"));
});

test("the SSH CLI publishes the same way when the history is broken", async (t) => {
  const f = await releaseFixture(t);
  fs.mkdirSync(f.uploads);
  fs.writeFileSync(f.historyDir, "not a directory");
  const staged = f.stage(f.repo2, "staged", [NEW]);
  const done = f.cli(staged);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(JSON.parse(done.stdout).published, true);
  assert.match(done.stderr, /history entry not written/);
  assert.equal(tufPublish.describePublished({ repositoryDir: f.volume }).versions.timestamp, 2);
});
