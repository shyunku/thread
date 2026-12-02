// Task photos (#114): the task row's `photos` field. Each photo is a small object of strings and
// safe integers only (rows are JSON-cleaned and CBOR-encoded; no bytes, no floats):
//   id          32 lowercase hex, the photo within the task (a copy of the task keeps it)
//   full        32 hex, blob id of the encrypted image (long side at most 2560px)
//   preview     32 hex, blob id of the encrypted small preview (kept after expiry)
//   key         base64url of the photo's own 32-byte key (both blobs, packages/e2ee/src/photoBlob.js)
//   mime        "image/jpeg" | "image/png" (the full image; the preview is always JPEG)
//   width, height, size   the full image's pixels and plaintext bytes
//   name        file name to show and save, at most NAME_BYTES UTF-8 bytes
//   added_at    ms
//   expired_at  ms, only when the full image was removed from the server (done over a year)
// A photo is listed only after both blobs were stored on the server. The images never enter the
// row; a row at the photo limit stays a few kB (see tests/photoModel.test.cjs for the size math).
// Older apps (PC 2.6.x, phone 2.2.0) keep the field on edits and drop it on copies and restores.
const PHOTO_LIMIT = 8;
// Two devices adding photos at once can pass the limit through a merge (rebase keeps both
// sides); copies and restores take rows up to this.
const PHOTO_ROW_MAX = 2 * PHOTO_LIMIT;
const NAME_BYTES = 64;
const MAX_SIDE = 16384, MAX_SIZE = 8 * 1024 * 1024, MAX_TIME = 253402300799999;
const HEX = /^[0-9a-f]{32}$/, KEY = /^[A-Za-z0-9_-]{43}$/;
const MIMES = ["image/jpeg", "image/png"];
const REQUIRED = ["id", "full", "preview", "key", "mime", "width", "height", "size", "name", "added_at"];

const isHex = (value) => typeof value === "string" && HEX.test(value);
const isInt = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
function utf8Length(text) {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

// A shown file name: no path, no control or path characters, at most NAME_BYTES UTF-8 bytes with
// the extension kept. Empty becomes "사진".
function cleanPhotoName(raw) {
  let name = typeof raw === "string" ? raw : "";
  name = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/\s+/g, " ").trim();
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : "";
  let stem = ext ? name.slice(0, dot) : name;
  while (stem && utf8Length(stem + ext) > NAME_BYTES) stem = Array.from(stem).slice(0, -1).join("");
  const out = (stem.trim() || "사진") + ext;
  return utf8Length(out) <= NAME_BYTES ? out : "사진";
}

// One listed photo, as rows hold it. Extra keys a newer app may add are kept when they are
// JSON-safe (strings, safe integers, booleans); names a newer app wrote may be longer.
function checkPhoto(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) throw Error("INVALID_PHOTO");
  const keys = Object.keys(raw);
  if (keys.length > 24 || !REQUIRED.every((k) => k in raw)) throw Error("INVALID_PHOTO");
  if (![raw.id, raw.full, raw.preview].every(isHex) || raw.full === raw.preview) throw Error("INVALID_PHOTO");
  if (typeof raw.key !== "string" || !KEY.test(raw.key) || !MIMES.includes(raw.mime)) throw Error("INVALID_PHOTO");
  if (!isInt(raw.width, 1, MAX_SIDE) || !isInt(raw.height, 1, MAX_SIDE) || !isInt(raw.size, 1, MAX_SIZE)) throw Error("INVALID_PHOTO");
  if (typeof raw.name !== "string" || !raw.name || utf8Length(raw.name) > 4 * NAME_BYTES) throw Error("INVALID_PHOTO");
  if (!isInt(raw.added_at, 0, MAX_TIME)) throw Error("INVALID_PHOTO");
  if (raw.expired_at != null && raw.expired_at !== 0 && !isInt(raw.expired_at, 1, MAX_TIME)) throw Error("INVALID_PHOTO");
  for (const key of keys) {
    if (REQUIRED.includes(key) || key === "expired_at") continue;
    const value = raw[key];
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(key)) throw Error("INVALID_PHOTO");
    if (!(typeof value === "boolean" || isInt(value, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) ||
      (typeof value === "string" && value.length <= 256))) throw Error("INVALID_PHOTO");
  }
  const out = { ...raw };
  if (!out.expired_at) delete out.expired_at;
  return out;
}

// A photo this app adds (an upload that just finished): exactly the known keys, a short name,
// not expired.
function newPhoto(raw) {
  const photo = checkPhoto(raw);
  if (Object.keys(photo).length !== REQUIRED.length || utf8Length(photo.name) > NAME_BYTES) throw Error("INVALID_PHOTO");
  return photo;
}

// A checked list (addTask, copies, restores): unique ids, at most `max`.
function photoList(raw, max = PHOTO_ROW_MAX) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw Error("INVALID_PHOTO");
  if (raw.length > max) throw Error("PHOTO_LIMIT");
  const ids = new Set();
  return raw.map((item) => {
    const photo = checkPhoto(item);
    if (ids.has(photo.id)) throw Error("INVALID_PHOTO");
    ids.add(photo.id);
    return photo;
  });
}

// The readable photos of a row, for a copy (a broken entry is left behind, not copied).
function validPhotos(list) {
  const out = [], ids = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    try {
      const photo = checkPhoto(item);
      if (!ids.has(photo.id) && out.length < PHOTO_ROW_MAX) { ids.add(photo.id); out.push(photo); }
    } catch {}
  }
  return out;
}

// The photos a row lists (anything unreadable counts as none).
function rowPhotos(fields) {
  return Array.isArray(fields?.photos) ? fields.photos.filter((p) => p && typeof p === "object" && isHex(p.id)) : [];
}

// Three-way merge of a task's photos by id (rebase.js): both sides' additions stay, removals
// apply, an entry changed on one side takes that side, changed on both (or removed on one and
// changed on the other) keeps the version that reached the server first (current). Order:
// current's, then this device's additions. `same(a, b)` compares two values.
function mergePhotos(base, local, current, same) {
  const list = (value) => (Array.isArray(value) ? value.filter((p) => p && typeof p === "object" && typeof p.id === "string") : []);
  const b = new Map(list(base).map((p) => [p.id, p])), l = new Map(list(local).map((p) => [p.id, p]));
  const out = [], seen = new Set();
  for (const cur of list(current)) {
    seen.add(cur.id);
    const old = b.get(cur.id), mine = l.get(cur.id);
    if (old && !mine) {
      if (!same(cur, old)) out.push(cur);
      continue;
    }
    out.push(old && mine && !same(mine, old) && same(cur, old) ? mine : cur);
  }
  for (const mine of list(local)) if (!seen.has(mine.id) && !b.has(mine.id)) out.push(mine);
  if (!out.length && !Array.isArray(current)) return undefined;
  return out;
}

// What the renderer may see of a photo: never the key or the blob ids. `hidden` (a secret task
// while the secret categories are locked) leaves only the id.
function photoView(photo, hidden = false) {
  if (hidden) return { id: photo.id };
  const view = { id: photo.id, mime: photo.mime, width: photo.width, height: photo.height, size: photo.size,
    name: photo.name, added_at: photo.added_at };
  if (photo.expired_at) view.expired_at = photo.expired_at;
  return view;
}

// JSON.stringify replacer for review texts shown in the renderer (conflict screens): a photo list
// shows as photoView entries, never with its keys or blob ids.
function photoReplacer(key, value) {
  return key === "photos" && Array.isArray(value) ? value.map((p) => (p && typeof p === "object" ? photoView(p) : p)) : value;
}

module.exports = {
  PHOTO_LIMIT, PHOTO_ROW_MAX, NAME_BYTES, MIMES,
  cleanPhotoName, checkPhoto, newPhoto, photoList, validPhotos, rowPhotos, mergePhotos, photoView, photoReplacer, utf8Length,
};
