// Test-only helpers for the TUF publish tests. Repositories are built with the real local tool
// (apps/desktop/scripts/updateRepository.cjs) and throwaway Ed25519 keys generated per test.
// Nothing here reads the real trust folder or any key file.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createRequire } = require("module");
const tufRequire = createRequire(require.resolve("tuf-js"));
const models = tufRequire("@tufjs/models");

const DAY = 24 * 60 * 60 * 1000;
const DESKTOP_SCRIPTS = path.resolve(__dirname, "../../../../apps/desktop/scripts");
const { buildRepository } = require(path.join(DESKTOP_SCRIPTS, "updateRepository.cjs"));

const newKey = () => crypto.generateKeyPairSync("ed25519").privateKey;
const publicHex = (key) => crypto.createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
const keyId = (key) => crypto.createHash("sha256").update(Buffer.from(publicHex(key), "hex")).digest("hex");
const signer = (key) => (data) => new models.Signature({ keyID: keyId(key), sig: crypto.sign(null, data, key).toString("hex") });
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const newKeys = () => ({ root: newKey(), targets: newKey(), snapshot: newKey(), timestamp: newKey() });

function signRoot({ version, keys, signers, expires }) {
  const root = new models.Root({ version, specVersion: "1.0.31", expires, consistentSnapshot: false });
  for (const role of ["root", "targets", "snapshot", "timestamp"]) {
    root.addKey(new models.Key({ keyID: keyId(keys[role]), keyType: "ed25519", scheme: "ed25519",
      keyVal: { public: publicHex(keys[role]) } }), role);
  }
  const metadata = new models.Metadata(root);
  for (const key of signers) metadata.sign(signer(key), true);
  return Buffer.from(JSON.stringify(metadata.toJSON()));
}

// Copies files (relative paths) from one repository directory to another.
function copyFiles(from, to, files) {
  for (const rel of files) {
    const target = path.join(to, ...rel.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(from, ...rel.split("/")), target);
  }
  return to;
}
function listTree(dir, relative = "") {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, relative), { withFileTypes: true })) {
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(`${rel}/`, ...listTree(dir, rel));
    else out.push(rel);
  }
  return out.sort();
}
// Every file and directory with its hash, so "left as it was" can be compared exactly.
function treeState(dir, { ignore = [".staging/", ".publish.lock"] } = {}) {
  return Object.fromEntries(listTree(dir).filter((rel) => !ignore.some((prefix) => rel.startsWith(prefix)))
    .map((rel) => [rel, rel.endsWith("/") ? "dir" : sha256(fs.readFileSync(path.join(dir, ...rel.split("/"))))]));
}
const publicFiles = (repo) => listTree(repo).filter((rel) => /^(metadata|targets)\/.*[^/]$/.test(rel));

function createFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thread-rms-tuf-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const keys = newKeys();
  const rootExpires = new Date(Date.now() + 3 * DAY).toISOString();
  const metaExpires = new Date(Date.now() + 2 * DAY).toISOString();
  const root1 = signRoot({ version: 1, keys, signers: [keys.root], expires: rootExpires });
  const installer = (version, text = `MZ-SYNTHETIC-${version}`) => {
    const file = path.join(dir, "installers", `${version}.exe`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const release = (version, mandatory = false, text) =>
    ({ file: installer(version, text), platform: "win", arch: "x64", version, mandatory });
  // Builds repo-<version> with the local tool; previous omitted means bootstrap.
  const build = async (name, { previous, version, releases = [], rootBytes = root1, signing = keys, expires = metaExpires }) => {
    const output = path.join(dir, name);
    await buildRepository({ rootBytes, keys: signing, releases, output, previous, bootstrap: !previous, version,
      expires: { targets: expires, snapshot: expires, timestamp: expires } });
    return output;
  };
  // The published volume as RMS sees it: metadata/ and targets/ of a built repository.
  const publish = (repo, name = "volume") => {
    const volume = path.join(dir, name);
    fs.rmSync(volume, { recursive: true, force: true });
    return copyFiles(repo, volume, publicFiles(repo));
  };
  // What the SSH script uploads: all metadata, the catalog and the listed installers.
  const stage = (repo, name, installers = []) => {
    const staged = path.join(dir, name);
    fs.rmSync(staged, { recursive: true, force: true });
    const metadata = fs.readdirSync(path.join(repo, "metadata")).map((file) => `metadata/${file}`);
    return copyFiles(repo, staged, [...metadata, "targets/releases.json", ...installers.map((rel) => `targets/${rel}`)]);
  };
  return { dir, keys, root1, rootExpires, metaExpires, release, build, publish, stage };
}

// Re-signs targets, snapshot and timestamp of a repository after mutate(targetsSigned, catalog)
// changed them, keeping every hash reference consistent. Used to craft well-signed bad repositories.
function resign(repo, keys, mutate) {
  const file = (rel) => path.join(repo, ...rel.split("/"));
  const read = (role) => JSON.parse(fs.readFileSync(file(`metadata/${role}.json`), "utf8"));
  const targets = models.Metadata.fromJSON("targets", read("targets"));
  const catalog = JSON.parse(fs.readFileSync(file("targets/releases.json"), "utf8"));
  mutate(targets.signed, catalog);
  const catalogBytes = Buffer.from(JSON.stringify(catalog));
  fs.writeFileSync(file("targets/releases.json"), catalogBytes);
  targets.signed.targets["releases.json"] = new models.TargetFile({ path: "releases.json", length: catalogBytes.length,
    hashes: { sha256: sha256(catalogBytes) } });
  targets.sign(signer(keys.targets));
  const targetsBytes = Buffer.from(JSON.stringify(targets.toJSON()));
  const snapshot = models.Metadata.fromJSON("snapshot", read("snapshot"));
  snapshot.signed.meta["targets.json"] = new models.MetaFile({ version: targets.signed.version,
    length: targetsBytes.length, hashes: { sha256: sha256(targetsBytes) } });
  snapshot.sign(signer(keys.snapshot));
  const snapshotBytes = Buffer.from(JSON.stringify(snapshot.toJSON()));
  const timestamp = models.Metadata.fromJSON("timestamp", read("timestamp"));
  timestamp.signed.snapshotMeta = new models.MetaFile({ version: snapshot.signed.version,
    length: snapshotBytes.length, hashes: { sha256: sha256(snapshotBytes) } });
  timestamp.sign(signer(keys.timestamp));
  fs.writeFileSync(file("metadata/targets.json"), targetsBytes);
  fs.writeFileSync(file("metadata/snapshot.json"), snapshotBytes);
  fs.writeFileSync(file("metadata/timestamp.json"), Buffer.from(JSON.stringify(timestamp.toJSON())));
}

module.exports = { DAY, createFixture, newKeys, signRoot, resign, treeState, publicFiles, copyFiles, listTree, sha256 };
