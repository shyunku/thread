// RMS verify + publish for an offline-signed TUF repository (#68). Used by the admin upload API and
// by the SSH publish CLI (scripts/publishTuf.js), so both paths run exactly the same checks.
// Trust baseline: the repository that is published now. A staged repository is accepted only when a
// client holding the published metadata would accept it and nothing already published changes.
// Signing never happens here. Only public metadata and installers reach RMS; no file contents are logged.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { isDeepStrictEqual } = require("util");
const { createRequire } = require("module");
const versions = require("compare-versions");
const rules = require("./tufRepositoryRules.cjs");
const tufRequire = createRequire(require.resolve("tuf-js"));
const models = tufRequire("@tufjs/models");
const { TrustedMetadataStore } = tufRequire("./store");

const { LIMITS, RELEASE_ROLES, check } = rules;
const ROLE_FILES = ["root.json", "timestamp.json", "snapshot.json", "targets.json"];
const REQUIRED = ["metadata/root.json", "metadata/timestamp.json", "metadata/snapshot.json",
  "metadata/targets.json", "targets/releases.json"];
// Files that a new metadata version replaces. Everything else, once published, never changes.
const MUTABLE = new Set(REQUIRED);
// Signing material, release plans and the local READY marker never belong on the server.
const FORBIDDEN = /\.(pem|key|p8|p12|pfx|der|asc|gpg)$|passphrase|secret|private|^\.env|^plan[-_.]?\d*\.json$|^READY$/i;
const MAX_FILES = 256;
const STAGING = ".staging";
const LOCK = ".publish.lock";
const STALE_LOCK_MS = 6 * 60 * 60 * 1000;
const EXPIRY_WARNING_MS = 30 * 24 * 60 * 60 * 1000;

const fail = (code, detail) => Error(detail === undefined ? code : `${code}: ${detail}`);

// Stable failure for API responses and CLI output. Unknown errors are reported without their
// message, which may quote file bytes (JSON parse errors do).
function toFailure(error) {
  const match = /^([A-Z][A-Z0-9_]+)(?::\s*([\s\S]*))?$/.exec(error?.message ?? "");
  if (!match) return { code: "INTERNAL_ERROR", reason: error?.code ?? error?.name ?? "Error" };
  return { code: match[1], reason: match[2] ?? "" };
}

// Strict public path rules: metadata/<role>.json, metadata/<N>.root.json, targets/releases.json,
// targets/<platform>/<arch>/<version>/installer.<exe|dmg>. Anything else is rejected.
function classifyPath(relative) {
  check(typeof relative === "string" && relative.length > 0 && relative.length <= 512, "INVALID_PATH");
  let parts;
  try { parts = rules.checkRelativePath(relative); } catch { throw fail("INVALID_PATH", relative); }
  if (parts.some((part) => FORBIDDEN.test(part))) throw fail("FORBIDDEN_FILE", relative);
  if (parts[0] === "metadata" && parts.length === 2) {
    if (ROLE_FILES.includes(parts[1])) return { kind: "metadata", limit: LIMITS.metadata };
    const match = /^([1-9]\d{0,8})\.root\.json$/.exec(parts[1]);
    if (match) return { kind: "root-history", version: Number(match[1]), limit: LIMITS.metadata };
  }
  if (relative === "targets/releases.json") return { kind: "catalog", limit: LIMITS.catalog };
  if (parts[0] === "targets" && parts.length === 5) {
    let name = null;
    try { name = rules.releaseTargetPath({ platform: parts[1], arch: parts[2], version: parts[3] }); } catch {}
    if (name && `targets/${name}` === relative) return { kind: "installer", name, limit: LIMITS.installer };
  }
  throw fail("UNEXPECTED_FILE", relative);
}

function checkSize(relative, { limit }, size) {
  check(size > 0, `EMPTY_FILE: ${relative}`);
  check(size <= limit, `FILE_TOO_LARGE: ${relative}`);
}

// Lists a staged repository. Rejects symbolic links, unknown or secret-looking files and oversized
// files before any of them is read.
async function inventory(dir) {
  const files = new Map();
  const walk = async (relative, depth) => {
    const entries = await fs.promises.readdir(relative ? path.join(dir, ...relative.split("/")) : dir,
      { withFileTypes: true });
    for (const entry of entries) {
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (FORBIDDEN.test(entry.name)) throw fail("FORBIDDEN_FILE", rel);
      if (!relative && !(entry.isDirectory() && ["metadata", "targets"].includes(entry.name)))
        throw fail("UNEXPECTED_FILE", rel);
      if (entry.isDirectory()) {
        check(depth < 4, `UNEXPECTED_FILE: ${rel}`);
        await walk(rel, depth + 1);
      } else if (entry.isFile()) {
        const kind = classifyPath(rel);
        const file = path.join(dir, ...rel.split("/"));
        const { size } = await fs.promises.lstat(file);
        checkSize(rel, kind, size);
        files.set(rel, { ...kind, path: file, size });
        check(files.size <= MAX_FILES, "TOO_MANY_FILES");
      } else {
        throw fail("UNEXPECTED_FILE", rel);
      }
    }
  };
  await walk("", 0);
  for (const rel of REQUIRED) check(files.has(rel), `REQUIRED_FILE_MISSING: ${rel}`);
  return files;
}

// The published repository is the trust baseline. Its metadata may be expired (a renewal fixes
// that), but every role must still carry a valid signature of the published root.
function loadPublished(repositoryDir) {
  const view = rules.directoryView(repositoryDir);
  const read = (rel) => {
    const file = view.file(rel);
    check(file, `PUBLISHED_REPOSITORY_MISSING: ${rel}`);
    return rules.readRegular(file, LIMITS.metadata, `PUBLISHED_REPOSITORY_INVALID: ${rel}`);
  };
  const rootBytes = read("metadata/root.json");
  let root;
  try { root = new TrustedMetadataStore(rootBytes).root; } catch { throw fail("PUBLISHED_REPOSITORY_INVALID", "metadata/root.json"); }
  const roles = {};
  for (const role of RELEASE_ROLES) {
    const bytes = read(`metadata/${role}.json`);
    try {
      roles[role] = models.Metadata.fromJSON(role, JSON.parse(bytes.toString("utf8")));
      root.verifyDelegate(role, roles[role]);
    } catch { throw fail("PUBLISHED_REPOSITORY_INVALID", `metadata/${role}.json`); }
  }
  return { view, rootBytes, root,
    entries: roles.targets.signed.targets,
    versions: { root: root.signed.version, targets: roles.targets.signed.version,
      snapshot: roles.snapshot.signed.version, timestamp: roles.timestamp.signed.version },
    expires: { root: root.signed.expires, targets: roles.targets.signed.expires,
      snapshot: roles.snapshot.signed.expires, timestamp: roles.timestamp.signed.expires } };
}

async function sha256File(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
async function sameFile(a, b) {
  const [left, right] = await Promise.all([fs.promises.lstat(a), fs.promises.lstat(b)]);
  if (!left.isFile() || !right.isFile() || left.size !== right.size) return false;
  const [x, y] = await Promise.all([sha256File(a), sha256File(b)]);
  return x === y;
}

// Platform, arch, then newest version first.
function releaseOrder(a, b) {
  try {
    return a.platform.localeCompare(b.platform) || a.arch.localeCompare(b.arch) ||
      (versions.compare(a.version, b.version, ">") ? -1 : versions.compare(a.version, b.version, "<") ? 1 : 0);
  } catch {
    return a.path.localeCompare(b.path);
  }
}

function releaseList(entries, publishedEntries) {
  return Object.entries(entries).filter(([name]) => name !== "releases.json").map(([name, info]) => {
    const { platform, arch, version, mandatory } = info.custom?.thread ?? {};
    return { path: `targets/${name}`, platform, arch, version, mandatory, length: info.length,
      sha256: info.hashes?.sha256, status: !publishedEntries || publishedEntries[name] ? "published" : "new" };
  }).sort(releaseOrder);
}

function expiryWarnings(expires, now) {
  return Object.entries(expires)
    .filter(([, value]) => Date.parse(value) - now < EXPIRY_WARNING_MS)
    .map(([role, value]) => ({ code: "EXPIRES_SOON", role, expires: value }));
}

// Order clients can tolerate without consistent snapshots: new installers (new paths), the release
// catalog, new root versions, then targets, snapshot and root, and timestamp.json last.
function phaseOf(rel, kind) {
  if (kind === "installer") return [0, "installers"];
  if (kind === "catalog") return [1, "catalog"];
  if (kind === "root-history") return [2, "root-history"];
  return [3 + ["metadata/targets.json", "metadata/snapshot.json", "metadata/root.json", "metadata/timestamp.json"]
    .indexOf(rel), rel === "metadata/timestamp.json" ? "timestamp" : "metadata"];
}

// Checks everything that does not need installer bytes. listMissing() and verifyStaged() share it.
async function prepare({ repositoryDir, stagedDir, now }) {
  const files = await inventory(stagedDir);
  const published = loadPublished(repositoryDir);
  const identical = new Map();
  for (const [rel, file] of files) {
    const live = published.view.file(rel);
    identical.set(rel, Boolean(live) && await sameFile(file.path, live));
  }
  if ([...identical.values()].every(Boolean)) return { files, published, identical, alreadyPublished: true };
  for (const [rel] of files)
    check(MUTABLE.has(rel) || !published.view.file(rel) || identical.get(rel), `PUBLISHED_FILE_CHANGED: ${rel}`);

  // Root: unchanged, or version N+1 signed by the published root's threshold and by itself.
  const stagedRootBytes = rules.readRegular(files.get("metadata/root.json").path, LIMITS.metadata,
    "INVALID_PUBLIC_ARTIFACT: metadata/root.json");
  let rootRotation = null;
  if (!stagedRootBytes.equals(published.rootBytes)) {
    const next = rules.verifyRootBytes(stagedRootBytes, { now });
    const current = published.versions.root;
    check(next.version > current, `ROOT_ROLLBACK: published ${current}, staged ${next.version}`);
    check(next.version === current + 1, `ROOT_VERSION_GAP: published ${current}, staged ${next.version}`);
    const nextRoot = rules.tufStep("ROOT_UPDATE_REJECTED",
      () => new TrustedMetadataStore(published.rootBytes).updateRoot(stagedRootBytes));
    const keysOf = (root, role) => [...root.signed.roles[role].keyIDs].sort();
    rootRotation = { from: current, to: next.version,
      changedKeys: rules.ROLES.filter((role) => !isDeepStrictEqual(keysOf(published.root, role), keysOf(nextRoot, role))) };
  }

  // Uploaded files over the published ones: what clients will see after publishing.
  const view = { file: (rel) => files.get(rel)?.path ?? published.view.file(rel) };
  const verified = await rules.verifyRepositoryMetadata(view, { now });
  for (const role of RELEASE_ROLES)
    check(verified.versions[role] > published.versions[role],
      `VERSION_ROLLBACK: ${role} published ${published.versions[role]}, staged ${verified.versions[role]}`);
  // Published releases stay listed with the same bytes and attributes (mandatory stays mandatory).
  for (const [name, entry] of Object.entries(published.entries)) {
    if (name === "releases.json") continue;
    check(verified.entries[name], `PUBLISHED_RELEASE_REMOVED: targets/${name}`);
    check(isDeepStrictEqual(verified.entries[name].toJSON(), entry.toJSON()), `PUBLISHED_RELEASE_CHANGED: targets/${name}`);
  }
  for (const [rel, file] of files) {
    if (file.kind === "installer") check(verified.releases.has(file.name), `UNLISTED_FILE: ${rel}`);
    if (file.kind === "root-history") check(file.version <= verified.versions.root, `UNEXPECTED_FILE: ${rel}`);
  }
  return { files, published, identical, view, verified, rootRotation, alreadyPublished: false };
}

function currentSummary(published, now) {
  return { alreadyPublished: true, current: published.versions, next: published.versions, rootRotation: null,
    expires: published.expires, releases: releaseList(published.entries, null), plan: [],
    warnings: expiryWarnings(published.expires, now) };
}

// Verifies a staged repository against the published one. Returns { summary, steps }; steps are the
// ordered file moves publish() performs (sources are the staged files).
async function verifyStaged({ repositoryDir, stagedDir, now = Date.now() }) {
  const prepared = await prepare({ repositoryDir, stagedDir, now });
  const { files, published, identical, view, verified } = prepared;
  if (prepared.alreadyPublished) return { summary: currentSummary(published, now), steps: [] };
  // Installers not uploaded are the published ones with unchanged signed entries: size is enough.
  await rules.verifyRepositoryTargets(view, verified,
    { trusted: (name) => !files.has(`targets/${name}`) && Boolean(published.entries[name]) });
  const steps = [...files].map(([rel, file]) => {
    const [order, phase] = phaseOf(rel, file.kind);
    const action = identical.get(rel) ? "unchanged" : published.view.file(rel) ? "replace" : "add";
    return { path: rel, phase, action, size: file.size, source: file.path, order, version: file.version ?? 0 };
  }).sort((a, b) => a.order - b.order || a.version - b.version || a.path.localeCompare(b.path));
  const summary = {
    alreadyPublished: false,
    current: published.versions,
    next: verified.versions,
    rootRotation: prepared.rootRotation,
    expires: verified.expires,
    releases: releaseList(verified.entries, published.entries),
    plan: steps.map(({ path: rel, phase, action, size }) => ({ path: rel, phase, action, size })),
    warnings: expiryWarnings(verified.expires, now),
  };
  return { summary, steps };
}

// Release files the staged metadata lists but neither the upload nor the published repository has.
// The SSH script uploads metadata first, asks for this list, then uploads only those installers.
// unsent: files of the picked folder the admin web has not uploaded, as { path, size }. They are refused
// like uploaded ones, so a file that can never be published does not have to leave the PC for that.
async function listMissing({ repositoryDir, stagedDir, unsent = [], now = Date.now() }) {
  check(Array.isArray(unsent), "INVALID_PATH");
  const named = unsent.map((file) => {
    const rel = file?.path;
    let kind = null;
    try {
      kind = classifyPath(rel);
    } catch (error) {
      if (toFailure(error).code !== "UNEXPECTED_FILE") throw error;
    }
    if (kind) checkSize(rel, kind, file.size);
    return { rel, kind };
  });
  const prepared = await prepare({ repositoryDir, stagedDir, now });
  const listed = (prepared.verified ?? prepared.published).entries;
  for (const { rel, kind } of named) {
    check(kind, `UNEXPECTED_FILE: ${rel}`);
    if (kind.kind === "installer") check(listed[kind.name], `UNLISTED_FILE: ${rel}`);
  }
  if (prepared.alreadyPublished) return [];
  return [...prepared.verified.releases.keys()].map((name) => `targets/${name}`)
    .filter((rel) => !prepared.view.file(rel));
}

// Read-only check of the live repository on its own (every installer hashed).
async function checkPublished({ repositoryDir, now = Date.now() }) {
  const verified = await rules.verifyRepository(rules.directoryView(repositoryDir), { now });
  return { versions: verified.versions, expires: verified.expires,
    releases: releaseList(verified.entries, null), warnings: expiryWarnings(verified.expires, now) };
}

// Published state for the admin screen, without hashing installers. Works with expired metadata.
function describePublished({ repositoryDir, now = Date.now() }) {
  const published = loadPublished(repositoryDir);
  return { versions: published.versions, expires: published.expires,
    expired: Object.fromEntries(Object.entries(published.expires).map(([role, value]) => [role, Date.parse(value) <= now])),
    releases: releaseList(published.entries, null), warnings: expiryWarnings(published.expires, now) };
}

async function fsyncPath(target) {
  let handle;
  try {
    handle = await fs.promises.open(target, "r");
    await handle.sync();
  } catch (error) {
    // Windows cannot fsync a directory; production runs on Linux.
    if (process.platform !== "win32") throw error;
  } finally {
    await handle?.close();
  }
}

// One publisher at a time across the RMS server and CLI containers (they share the volume).
async function acquireLock(repositoryDir, retried = false) {
  const file = path.join(repositoryDir, LOCK);
  try {
    await fs.promises.writeFile(file, JSON.stringify({ pid: process.pid, host: os.hostname(),
      startedAt: new Date().toISOString() }), { flag: "wx", mode: 0o600 });
    return { release: () => fs.promises.rm(file, { force: true }) };
  } catch (error) {
    if (error.code !== "EEXIST" || retried) throw error.code === "EEXIST" ? fail("PUBLISH_IN_PROGRESS") : error;
  }
  let stale = false;
  try {
    const holder = JSON.parse(await fs.promises.readFile(file, "utf8"));
    const alive = (() => { try { process.kill(holder.pid, 0); return true; } catch (e) { return e.code === "EPERM"; } })();
    stale = (holder.host === os.hostname() && !alive) || Date.now() - Date.parse(holder.startedAt) > STALE_LOCK_MS;
  } catch {
    stale = Date.now() - (await fs.promises.stat(file)).mtimeMs > STALE_LOCK_MS;
  }
  if (!stale) throw fail("PUBLISH_IN_PROGRESS");
  await fs.promises.rm(file, { force: true });
  return acquireLock(repositoryDir, true);
}

async function writeJournal(file, journal) {
  await fs.promises.writeFile(file, JSON.stringify(journal), { mode: 0o600 });
  await fsyncPath(file);
}

// Puts back every replaced file and removes every added file and directory, newest first.
async function rollback(repositoryDir, work, journal) {
  for (const entry of [...journal.entries].reverse()) {
    const target = path.join(repositoryDir, ...entry.path.split("/"));
    if (entry.backup) {
      const backup = path.join(work, ...entry.backup.split("/"));
      if (fs.existsSync(backup)) await fs.promises.rename(backup, target);
    } else {
      await fs.promises.rm(target, { force: true });
    }
    for (const dir of [...entry.created].reverse())
      await fs.promises.rmdir(path.join(repositoryDir, ...dir.split("/"))).catch(() => {});
    await fsyncPath(path.dirname(target));
  }
}

// A publish interrupted by a crash left its journal behind: undo it before anything else.
async function recoverInterrupted(repositoryDir) {
  const staging = path.join(repositoryDir, STAGING);
  for (const entry of await fs.promises.readdir(staging, { withFileTypes: true }).catch(() => [])) {
    const work = path.join(staging, entry.name);
    try {
      const journal = JSON.parse(await fs.promises.readFile(path.join(work, "journal.json"), "utf8"));
      if (journal.state === "applying") await rollback(repositoryDir, work, journal);
    } catch (error) {
      if (error.code !== "ENOENT") throw fail("RECOVERY_FAILED", entry.name);
    }
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}

async function mkdirs(repositoryDir, dir) {
  const created = [];
  const missing = [];
  for (let current = dir; !fs.existsSync(current); current = path.dirname(current)) missing.unshift(current);
  for (const current of missing) {
    await fs.promises.mkdir(current, { mode: 0o755 });
    created.push(path.relative(repositoryDir, current).split(path.sep).join("/"));
  }
  return created;
}

async function applySteps(repositoryDir, work, steps, hooks) {
  const journalFile = path.join(work, "journal.json");
  const journal = { state: "applying", entries: [] };
  try {
    for (const step of steps) {
      if (step.action === "unchanged") continue;
      const target = path.join(repositoryDir, ...step.path.split("/"));
      const exists = fs.existsSync(target);
      check(exists === (step.action === "replace"), `PUBLISHED_FILE_CHANGED: ${step.path}`);
      const created = await mkdirs(repositoryDir, path.dirname(target));
      const backup = exists ? `backup/${step.path}` : null;
      journal.entries.push({ path: step.path, backup, created });
      await writeJournal(journalFile, journal);
      if (backup) {
        const backupFile = path.join(work, ...backup.split("/"));
        await fs.promises.mkdir(path.dirname(backupFile), { recursive: true, mode: 0o700 });
        await fs.promises.link(target, backupFile);
      }
      await hooks.beforeRename?.(step);
      await fs.promises.chmod(step.source, 0o644);
      await fs.promises.rename(step.source, target);
      await fsyncPath(path.dirname(target));
    }
    journal.state = "committed";
    await writeJournal(journalFile, journal);
  } catch (error) {
    try {
      await rollback(repositoryDir, work, journal);
    } catch {
      throw fail("PUBLISH_ROLLBACK_FAILED", `${toFailure(error).code}; check the repository before publishing again`);
    }
    const { code, reason } = toFailure(error);
    throw fail("PUBLISH_FAILED", `${code}${reason ? ` ${reason}` : ""}; the published repository was left unchanged`);
  }
}

async function copyDurable(source, target, size) {
  await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL);
  await fsyncPath(target);
  check((await fs.promises.lstat(target)).size === size, "STAGED_FILE_CHANGED");
}

// Copies the staged files into a private directory on the published volume (same filesystem, not
// served), verifies that exact copy against the published repository, then renames file by file in
// publish order. Any failure undoes the renames, so the published repository stays as it was.
async function publishStaged({ repositoryDir, sourceDir, now = Date.now(), hooks = {} }) {
  const source = await inventory(sourceDir);
  const lock = await acquireLock(repositoryDir);
  try {
    await recoverInterrupted(repositoryDir);
    await fs.promises.mkdir(path.join(repositoryDir, STAGING), { recursive: true, mode: 0o700 });
    const work = await fs.promises.mkdtemp(path.join(repositoryDir, STAGING, "publish-"));
    try {
      const stagedDir = path.join(work, "files");
      for (const [rel, file] of source) await copyDurable(file.path, path.join(stagedDir, ...rel.split("/")), file.size);
      const { summary, steps } = await verifyStaged({ repositoryDir, stagedDir, now });
      if (summary.alreadyPublished) return { ...summary, published: false };
      await applySteps(repositoryDir, work, steps, hooks);
      return { ...summary, published: true };
    } finally {
      await fs.promises.rm(work, { recursive: true, force: true });
    }
  } finally {
    await lock.release();
  }
}

module.exports = { classifyPath, checkSize, inventory, verifyStaged, listMissing, publishStaged, checkPublished,
  describePublished, toFailure, MAX_FILES, STAGING, LOCK };
