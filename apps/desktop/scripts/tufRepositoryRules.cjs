// Shared TUF repository rules: root policy, release target names and the read-only check of
// a complete public repository (what an installed client would accept).
// The same bytes live in two places, because the RMS Docker image only contains services/rms:
//   apps/desktop/scripts/tufRepositoryRules.cjs     local build and preflight
//   services/rms/src/modules/tufRepositoryRules.cjs RMS verify + publish
// services/rms/src/modules/tufRepositoryRules.test.js fails when the copies differ. Edit both.
// Public metadata only: never reads keys or passphrases.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { Readable } = require('node:stream');
const tufRequire = createRequire(require.resolve('tuf-js'));
const models = tufRequire('@tufjs/models');
const { TrustedMetadataStore } = tufRequire('./store');
const versions = require('compare-versions');

const ROLES = ['root', 'targets', 'snapshot', 'timestamp'];
const RELEASE_ROLES = ['targets', 'snapshot', 'timestamp'];
const PLATFORMS = ['win', 'mac'];
const ARCHS = ['ia32', 'x64', 'arm64', 'universal'];
// Same bounds as the client (targetsMaxLength, catalog and installer limits in trustedUpdates.js).
const LIMITS = Object.freeze({ metadata: 1024 * 1024, catalog: 128 * 1024, installer: 2 * 1024 ** 3,
  releases: 512 });

function check(ok, code) { if (!ok) throw Error(code); }
// tuf-js reports plain messages. Prefix a stable code; never echo file bytes (JSON errors quote them).
function tufError(code, error) {
  if (error instanceof SyntaxError) return Error(`${code}: invalid JSON`);
  if (error?.constructor?.name === 'ExpiredMetadataError') return Error(`METADATA_EXPIRED: ${error.message}`);
  return Error(`${code}: ${error?.message ?? 'rejected'}`);
}
function tufStep(code, task) {
  try { return task(); } catch (error) { throw tufError(code, error); }
}
async function tufStepAsync(code, task) {
  try { return await task(); } catch (error) { throw tufError(code, error); }
}
function parseJson(bytes, code) {
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw Error(code); }
}
const isPrerelease = version => version.split('+')[0].includes('-');

// Intermediate roots in a published chain may be expired; the latest one must not be.
function verifyRootBytes(bytes, { allowExpired = false, now = Date.now() } = {}) {
  check(bytes.length > 0 && bytes.length <= LIMITS.metadata, 'INVALID_ROOT_SIZE');
  const raw = parseJson(bytes, 'INVALID_ROOT_METADATA');
  check(raw?.signed?._type === 'root' && Number.isSafeInteger(raw.signed.version) &&
    raw.signed.version > 0, 'INVALID_ROOT_METADATA');
  check(raw.signed.consistent_snapshot === false &&
    (allowExpired || Date.parse(raw.signed.expires) > now), 'INVALID_ROOT_POLICY');
  const ids = [];
  for (const role of ROLES) {
    const assigned = raw.signed.roles?.[role];
    check(assigned?.threshold === 1 && assigned.keyids?.length === 1, 'INVALID_ROOT_ROLE');
    const id = assigned.keyids[0], key = raw.signed.keys?.[id];
    check(key?.keytype === 'ed25519' && key.scheme === 'ed25519' &&
      /^[0-9a-f]{64}$/.test(key.keyval?.public), 'INVALID_ROOT_KEY');
    ids.push(id);
  }
  check(new Set(ids).size === ROLES.length, 'ROOT_ROLE_KEYS_MUST_DIFFER');
  const root = models.Metadata.fromJSON('root', raw);
  root.verifyDelegate('root', root);
  return { version: raw.signed.version, expires: raw.signed.expires,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

// <platform>/<arch>/<version>/installer.<ext>, as the client builds the path.
function releaseTargetPath(row) {
  check(row && PLATFORMS.includes(row.platform) && ARCHS.includes(row.arch) &&
    typeof row.version === 'string' && row.version.length <= 128 && /^[0-9A-Za-z.+-]+$/.test(row.version) &&
    versions.validate(row.version), 'INVALID_RELEASE');
  return `${row.platform}/${row.arch}/${row.version}/${row.platform === 'win' ? 'installer.exe' : 'installer.dmg'}`;
}
function releaseAttributes(info, row) {
  const meta = info?.custom?.thread;
  check(meta?.schema === 1 && meta.platform === row.platform && meta.arch === row.arch &&
    meta.version === row.version && typeof meta.mandatory === 'boolean' &&
    Number.isSafeInteger(info.length) && info.length > 0 && info.length <= LIMITS.installer &&
    /^[0-9a-f]{64}$/.test(info.hashes?.sha256 ?? ''), `INVALID_RELEASE_TARGET: ${releaseTargetPath(row)}`);
  check(!(meta.mandatory && isPrerelease(meta.version)), `BETA_CANNOT_BE_MANDATORY: ${meta.version}`);
  return { platform: meta.platform, arch: meta.arch, version: meta.version, mandatory: meta.mandatory,
    length: info.length, sha256: info.hashes.sha256 };
}

// Reads a regular, non-empty file within the limit. Symbolic links are never followed.
function readRegular(file, limit, code = 'INVALID_PUBLIC_ARTIFACT') {
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.size > 0 && stat.size <= limit, code);
  const bytes = fs.readFileSync(file);
  check(bytes.length === stat.size, code);
  return bytes;
}
function checkRelativePath(relative) {
  check(typeof relative === 'string' && !relative.includes('\\') && !relative.includes('\0') &&
    !relative.startsWith('/') && relative.split('/').every(part => part && part !== '.' && part !== '..'),
  'INVALID_PUBLIC_PATH');
  return relative.split('/');
}
// A repository view resolves public paths ("metadata/root.json", "targets/releases.json") to files.
// This one reads a single directory and refuses anything that resolves outside metadata/ or targets/.
function directoryView(repository) {
  return {
    file(relative) {
      const parts = checkRelativePath(relative);
      check(['metadata', 'targets'].includes(parts[0]) && parts.length > 1, 'INVALID_PUBLIC_PATH');
      const area = path.resolve(repository, parts[0]), file = path.resolve(area, ...parts.slice(1));
      if (!file.startsWith(area + path.sep) || !fs.existsSync(file)) return null;
      check(fs.realpathSync(file).startsWith(fs.realpathSync(area) + path.sep), 'INVALID_PUBLIC_PATH');
      return file;
    },
  };
}

// Signed metadata, root chain and release catalog. Returns what a client would trust.
async function verifyRepositoryMetadata(view, { now = Date.now() } = {}) {
  const read = (relative, limit) => {
    const file = view.file(relative);
    check(file, `REQUIRED_FILE_MISSING: ${relative}`);
    return readRegular(file, limit, `INVALID_PUBLIC_ARTIFACT: ${relative}`);
  };
  const rootBytes = read('metadata/root.json', LIMITS.metadata);
  const root = verifyRootBytes(rootBytes, { now });
  // Every root version from 1 must chain to the latest, so any installed app root can follow it.
  const chain = [];
  for (let version = 1; version <= root.version; version++) {
    const name = `metadata/${version}.root.json`;
    check(view.file(name), `ROOT_HISTORY_MISSING: ${name}`);
    chain.push(read(name, LIMITS.metadata));
    check(verifyRootBytes(chain.at(-1), { allowExpired: version < root.version, now }).version === version,
      `ROOT_HISTORY_MISMATCH: ${name}`);
  }
  check(rootBytes.equals(chain.at(-1)), 'VERSIONED_ROOT_MISMATCH');
  const walker = new TrustedMetadataStore(chain[0]);
  for (const bytes of chain.slice(1)) tufStep('ROOT_CHAIN_BROKEN', () => walker.updateRoot(bytes));
  const store = new TrustedMetadataStore(rootBytes);
  store.referenceTime = new Date(now);
  const bytes = {};
  for (const role of RELEASE_ROLES) bytes[role] = read(`metadata/${role}.json`, LIMITS.metadata);
  tufStep('TIMESTAMP_REJECTED', () => store.updateTimestamp(bytes.timestamp));
  tufStep('SNAPSHOT_REJECTED', () => store.updateSnapshot(bytes.snapshot));
  tufStep('TARGETS_REJECTED', () => store.updateDelegatedTargets(bytes.targets, 'targets', 'root'));
  // One flat targets role, and every metadata reference pinned by length and hash.
  const pinned = meta => Number.isSafeInteger(meta?.length) && /^[0-9a-f]{64}$/.test(meta?.hashes?.sha256 ?? '');
  check(pinned(store.timestamp.signed.snapshotMeta), 'UNPINNED_METADATA: snapshot.json');
  check(Object.keys(store.snapshot.signed.meta).join() === 'targets.json' &&
    pinned(store.snapshot.signed.meta['targets.json']), 'UNPINNED_METADATA: targets.json');
  check(!store.targets.signed.delegations, 'DELEGATIONS_NOT_SUPPORTED');
  const entries = store.targets.signed.targets;
  check(entries['releases.json'], 'RELEASE_CATALOG_MISSING');
  const catalogBytes = read('targets/releases.json', LIMITS.catalog);
  await tufStepAsync('RELEASE_CATALOG_MISMATCH', () => entries['releases.json'].verify(Readable.from([catalogBytes])));
  const catalog = parseJson(catalogBytes, 'INVALID_RELEASE_CATALOG');
  check(catalog?.schema === 1 && Array.isArray(catalog.releases) &&
    catalog.releases.length > 0 && catalog.releases.length <= LIMITS.releases, 'INVALID_RELEASE_CATALOG');
  const releases = new Map();
  for (const row of catalog.releases) {
    let name;
    try { name = releaseTargetPath(row); } catch { check(false, 'INVALID_RELEASE_CATALOG'); }
    check(!releases.has(name), `DUPLICATE_RELEASE: ${name}`);
    releases.set(name, releaseAttributes(entries[name], row));
  }
  const unlisted = Object.keys(entries).find(name => name !== 'releases.json' && !releases.has(name));
  check(!unlisted, `UNLISTED_TARGET: ${unlisted}`);
  const signed = role => store[role].signed;
  return { root, chain, rootBytes, metadataBytes: bytes, catalog, catalogBytes, entries, releases,
    versions: { root: root.version, targets: signed('targets').version, snapshot: signed('snapshot').version,
      timestamp: signed('timestamp').version },
    expires: { root: root.expires, targets: signed('targets').expires, snapshot: signed('snapshot').expires,
      timestamp: signed('timestamp').expires } };
}

// Every release file must match its signed length and hashes. trusted(name) lets a caller skip
// re-hashing a file it already verified earlier; the size is still compared.
async function verifyRepositoryTargets(view, verified, { trusted = () => false } = {}) {
  for (const [name, release] of verified.releases) {
    const file = view.file(`targets/${name}`);
    check(file, `TARGET_FILE_MISSING: targets/${name}`);
    const stat = fs.lstatSync(file);
    check(stat.isFile() && stat.size === release.length, `TARGET_FILE_MISMATCH: targets/${name}`);
    if (trusted(name)) continue;
    await tufStepAsync(`TARGET_FILE_MISMATCH: targets/${name}`,
      () => verified.entries[name].verify(fs.createReadStream(file)));
  }
  return verified;
}

async function verifyRepository(view, options = {}) {
  return verifyRepositoryTargets(view, await verifyRepositoryMetadata(view, options), options);
}

module.exports = { ROLES, RELEASE_ROLES, PLATFORMS, ARCHS, LIMITS, check, isPrerelease, verifyRootBytes,
  releaseTargetPath, releaseAttributes, readRegular, checkRelativePath, directoryView, tufStep,
  verifyRepositoryMetadata, verifyRepositoryTargets, verifyRepository };
