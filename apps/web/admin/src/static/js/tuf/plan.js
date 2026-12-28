// What has to be uploaded from a sorted folder, compared with the published repository.
import { ApiError } from "./api";

// The server's limits (LIMITS in tufRepositoryRules.cjs; a test compares the two).
export const METADATA_LIMIT = 1024 * 1024;
export const CATALOG_LIMIT = 128 * 1024;
const ROLES = ["root", "targets", "snapshot", "timestamp"];
const ROLE_FILE = /^metadata\/(root|targets|snapshot|timestamp)\.json$/;
const ROOT_HISTORY = /^metadata\/([1-9]\d{0,8})\.root\.json$/;
const INSTALLER = /^targets\/(?:win\/[^/]+\/[^/]+\/installer\.exe|mac\/[^/]+\/[^/]+\/installer\.dmg)$/;
const CATALOG = "targets/releases.json";

const isMetadata = (path) => ROLE_FILE.test(path) || ROOT_HISTORY.test(path);

export function readBlob(blob, as = "Text") {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new ApiError("LOCAL_FILE_CHANGED"));
    reader[`readAs${as}`](blob);
  });
}

// The folder's own metadata: versions, expiries and signed release entries. Nothing here is trusted, the
// server decides; it is used to skip published installers and to explain a refusal. A role is null when
// its file is missing or unreadable (the server refuses it with a reason).
export async function readStaged(repository) {
  const staged = { root: null, targets: null, snapshot: null, timestamp: null, entries: null };
  for (const role of ROLES) {
    const found = repository.find((file) => file.path === `metadata/${role}.json`);
    if (!found || found.size > METADATA_LIMIT) continue;
    try {
      const { signed } = JSON.parse(await readBlob(found.file));
      staged[role] = { version: signed.version, expires: signed.expires };
      if (role !== "targets") continue;
      staged.entries = new Map(
        Object.entries(signed.targets).map(([name, info]) => [
          `targets/${name}`,
          { length: info.length, sha256: info.hashes?.sha256, mandatory: info.custom?.thread?.mandatory },
        ]),
      );
    } catch (error) {
      if (error instanceof ApiError) throw error;
    }
  }
  return staged;
}

function order(path) {
  const history = ROOT_HISTORY.exec(path);
  if (history) return [0, Number(history[1])];
  const role = ROLE_FILE.exec(path);
  if (role) return [1, ROLES.indexOf(role[1])];
  if (path === CATALOG) return [2, 0];
  return [INSTALLER.test(path) ? 4 : 3, 0];
}
const byOrder = (a, b) => {
  const [x, y] = [order(a.path), order(b.path)];
  return x[0] - y[0] || x[1] - y[1] || a.path.localeCompare(b.path, undefined, { numeric: true });
};

// first:      metadata and releases.json, always sent (the server needs the whole set) and checked first
// installers: new or changed installers
// skipped:    installers whose signed entry equals the published one
// These cannot be published and never leave the PC, whatever is in them:
// unfit:      an empty file, or metadata over the server's limit
// others:     anything else inside metadata/ and targets/
// unlisted:   installers that the signed targets.json does not list, so nothing could verify them
export function planUpload(repository, staged, published) {
  const live = new Map(published.releases.map((row) => [row.path, row]));
  const plan = { first: [], others: [], installers: [], skipped: [], unlisted: [], unfit: [] };
  for (const { path, size, file } of [...repository].sort(byOrder)) {
    const item = { path, size, file };
    if (isMetadata(path) || path === CATALOG) {
      const limit = path === CATALOG ? CATALOG_LIMIT : METADATA_LIMIT;
      (size > 0 && size <= limit ? plan.first : plan.unfit).push(item);
    } else if (!INSTALLER.test(path)) plan.others.push(item);
    else {
      const entry = staged.entries?.get(path);
      const row = live.get(path);
      item.isNew = !row;
      if (entry && row && entry.sha256 === row.sha256 && entry.length === row.length) plan.skipped.push(item);
      else if (size === 0) plan.unfit.push(item);
      else if (staged.entries && !entry) plan.unlisted.push(item);
      else plan.installers.push(item);
    }
  }
  plan.upload = [...plan.first, ...plan.installers];
  plan.refused = [...plan.unfit, ...plan.others, ...plan.unlisted];
  // The server gets the names and sizes of the rest with the metadata check and refuses the attempt, so that it
  // is in the history. One file of each kind is enough: it stops at the first.
  plan.unsent = [plan.unfit[0], plan.others[0], plan.unlisted[0], ...plan.installers].filter(Boolean)
    .map(({ path, size }) => ({ path, size }));
  plan.bytes = plan.upload.reduce((sum, item) => sum + item.size, 0);
  plan.skippedBytes = plan.skipped.reduce((sum, item) => sum + item.size, 0);
  return plan;
}

// "targets/win/x64/2.0.0 ~ 2.7.2/installer.exe (31개)": one line per platform and architecture.
export function groupSkipped(skipped) {
  const groups = new Map();
  for (const item of skipped) {
    const [, platform, arch, version, file] = item.path.split("/");
    const key = `targets/${platform}/${arch}`;
    const group = groups.get(key) ?? { key, file, versions: [], bytes: 0 };
    group.versions.push(version);
    group.bytes += item.size;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ key, file, versions, bytes }) => ({
    path:
      versions.length === 1
        ? `${key}/${versions[0]}/${file}`
        : `${key}/${versions[0]} ~ ${versions[versions.length - 1]}/${file} (${versions.length}개)`,
    bytes,
  }));
}
