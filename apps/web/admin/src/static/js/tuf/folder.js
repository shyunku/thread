// Reads the picked repo-N folder and decides what may be sent, before a byte leaves the browser.
// Names only: a file that must not be sent is never opened.

// The server refuses the same names (FORBIDDEN in services/rms/src/modules/tufPublish.js; a test compares
// the two). One of these anywhere in the folder stops everything. The first matching rule names the kind,
// and the kinds are shown in this order: the worst comes first.
const STOP_RULES = [
  ["key", /\.(pem|key|p8|p12|pfx|der|asc|gpg)$/i],
  ["passphrase", /passphrase/i],
  ["plan", /^plan[-_.]?\d*\.json$/i],
  ["env", /^\.env/i],
  ["secret", /secret|private/i],
];
// The local "checked" marker. Left out, not a reason to stop.
const READY = /^READY$/i;
const AREAS = ["metadata", "targets"];

const STOP_KINDS = STOP_RULES.map(([kind]) => kind);
const stopKindOf = (parts) => STOP_RULES.find(([, pattern]) => parts.some((part) => pattern.test(part)))?.[0] ?? null;

// Splits the files of a folder ({ path, size, file }, paths relative to the folder) into what stops the
// upload, what is left out and the repository itself.
export function sortFolder({ name, files }) {
  const forbidden = [];
  const leftOut = [];
  const repository = [];
  for (const file of files) {
    const parts = file.path.split("/");
    const kind = stopKindOf(parts);
    if (kind) forbidden.push({ ...file, kind });
    else if (READY.test(parts[parts.length - 1])) leftOut.push({ ...file, reason: "ready" });
    else if (parts.length < 2 || !AREAS.includes(parts[0])) leftOut.push({ ...file, reason: "outside" });
    else repository.push(file);
  }
  forbidden.sort((a, b) => STOP_KINDS.indexOf(a.kind) - STOP_KINDS.indexOf(b.kind));
  return {
    name,
    count: files.length,
    bytes: files.reduce((sum, file) => sum + file.size, 0),
    forbidden,
    leftOut,
    repository,
    missing: AREAS.filter((area) => !repository.some((file) => file.path.startsWith(`${area}/`))),
  };
}

// <input type="file" webkitdirectory>: every path starts with the picked folder's name.
export function filesFromInput(list) {
  const files = [...list].map((file) => ({
    path: file.webkitRelativePath.split("/").slice(1).join("/"),
    size: file.size,
    file,
  }));
  return { name: list[0]?.webkitRelativePath.split("/")[0] ?? "", files };
}

const readEntries = (reader) => new Promise((resolve, reject) => reader.readEntries(resolve, reject));
const fileOf = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));

async function walk(directory, prefix, files) {
  const reader = directory.createReader();
  // A reader hands out at most 100 entries at a time; an empty batch ends it.
  for (let batch = await readEntries(reader); batch.length; batch = await readEntries(reader)) {
    for (const entry of batch) {
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory) await walk(entry, `${path}/`, files);
      else {
        const file = await fileOf(entry);
        files.push({ path, size: file.size, file });
      }
    }
  }
}

// Has to run inside the drop event: the items are gone afterwards. null when it is not one folder.
export function droppedFolder(dataTransfer) {
  const entries = [...(dataTransfer?.items ?? [])]
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry?.() ?? null);
  return entries.length === 1 && entries[0]?.isDirectory ? entries[0] : null;
}

export async function filesFromEntry(directory) {
  const files = [];
  await walk(directory, "", files);
  return { name: directory.name, files };
}
