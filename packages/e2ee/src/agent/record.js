// The record of one change (design 7). It is only the difference of the rows before and after, so
// no tool can forget to write something down, and everything an undo decides (undo.js) comes from
// it. A record:
//   { id, seq, at, by: { id, name }, tool, request?, rounds?, bytes, undone: null | {...}, parts }
//   id       the change_id the AI app gets: random, so it does not count what others changed
//   seq      the order of the changes; the clock of the PC can be set back
//   rounds   [[task id, id of the finished copy]] for each round of a repeating task it finished
//   parts    one per task or category, and one { type: "order", id: "category" } for the order of the
//            categories, in no promised order, each stored as its own row:
//            { type: "task" | "category" | "order", id, secret: [category ids], quiet?, near?, closed?, rows: [entry] }
//            secret: the secret categories the task had, before or after. Whoever cannot see one of
//            them never learns of this part. quiet: true when that was the acting connection itself
//            near, where a category or some subtasks of a task that is still there were deleted: the ids
//            of that whole list in its order before
//            closed: the categories named in near or in an order that were secret then
//   entry    { type, id, parent?, kind: "created" | "deleted", fields, near? } or
//            { type, id, parent?, kind: "changed", cells: { name: [before, after] } }, null for none, or
//            { type: "order", id: "category" | "subtask", parent?, kind: "order", ids: [before, after] }
//            near, of a deleted task: the ids of the nearest tasks before and after it that the change
//            left there (or null). Later edits can number the whole list again, so its old rank alone
//            does not say where it was
//            ids, of the categories: only those the acting connection saw. The others kept their places
//   undone   { at, seq, by, alias: [[old id, new id]], result: [...], open? } once it was taken back.
//            seq: the number of the newest record then. open: the places in parts of what an AI app left
//            because it could not see it; for the user these still stand (standing) and can be taken back
const { fail } = require("./errors");
const { indexRows, isSecret } = require("./view");
const { utf8Length } = require("./text");
const { ordered } = require("../model/optimistic");
const { sameOrder } = require("./order");

const DAY = 86400000, KEEP_DAYS = 14;
// One stored value may have 1 MiB; the store writes CBOR, which is no longer than this JSON but
// for a few bytes a value. The records of one connection may have 50 MB: with one limit for all of
// them it would show when another connection changed something this one cannot see. Nor do a rank,
// the neighbours, what was secret and the record's number count: that depends on other rows and records.
const PART_BYTES = 960 * 1024, HISTORY_BYTES = 50 * 1024 * 1024;
const bytesOf = (value) => utf8Length(JSON.stringify(value));
const countedBytes = (value) => utf8Length(JSON.stringify(value, (key, v) => (key === "sort_rank" || key === "near" || key === "closed" || key === "seq" ? undefined : v)));

// Written by the model for itself; a rank or a generation is never a change of the user's data. What
// a new order is, is told by the rows that were there before and after (orderEntry).
const SKIP = new Set(["updated_at", "sort_rank", "recurrence_generation", "deleted_at"]);
// Compared and put back as one cell, so a repeat is never left without its due.
const SCHEDULE = new Set(["due_date", "start_offset", "repeat_period", "repeat_start_at", "done", "done_at"]);
const DONE = new Set(["done", "done_at"]), NONE = new Set();
const together = (type) => (type === "task" ? SCHEDULE : type === "subtask" ? DONE : NONE);

const sorted = (v) =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
// Rows and records are read back from CBOR, which orders keys its own way.
const same = (a, b) => a === b || JSON.stringify(sorted(a ?? null)) === JSON.stringify(sorted(b ?? null));
// The fields that say something, in one order. Versions differ in how they write "none" (no key,
// null, 0, "" or false), and the adapter fills in a missing repeat anchor when it saves a row.
function norm(type, fields) {
  const f = type === "task" && fields.repeat_period && !fields.repeat_start_at ? { ...fields, repeat_start_at: fields.due_date } : fields, out = {};
  for (const key of Object.keys(f).sort()) {
    const v = f[key];
    if (!SKIP.has(key) && v != null && v !== 0 && v !== "" && v !== false && !(Array.isArray(v) && !v.length)) out[key] = v;
  }
  return out;
}

const copy = (value) => JSON.parse(JSON.stringify(value));
// Map of the id of each task that is gone after an edit -> [id before it, id after it], of those that stay.
function neighbours(before, stays) {
  const list = ordered(before, null, "task"), near = new Map();
  let prev = null, next = null;
  for (const { entityId: id } of list) if (stays(id)) prev = id; else near.set(id, [prev, null]);
  for (const { entityId: id } of list.reverse()) if (stays(id)) next = id; else near.get(id)[1] = next;
  return near;
}
// The order of the rows of one list that were there before and after, when it is another one now.
function orderEntry(id, parent, a, b) {
  const there = (list, other) => { const has = new Set(other.map((row) => row.entityId)); return list.map((row) => row.entityId).filter((x) => has.has(x)); };
  const ids = [there(a, b), there(b, a)];
  return sameOrder(...ids) ? null : { type: "order", id, ...(parent ? { parent } : {}), kind: "order", ids };
}
// The difference of two row maps as parts. Rows an edit left alone are the same objects. sees(id): the
// acting connection sees this category.
function diff(before, after, sees) {
  const touched = [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key));
  if (!touched.length) return [];
  const a = indexRows(before), b = indexRows(after), parts = new Map();
  const secretsOf = (tid) => [...new Set([a, b].flatMap((index) => index.categoriesOf(tid).filter(isSecret).map((c) => c.entityId)))].sort();
  const near = touched.some((key) => a.at.get(key)?.entityType === "task" && !b.at.get(key)) ? neighbours(before, (id) => b.tasks.has(id)) : null;
  const put = (on, id, entry) => {
    const part = parts.get(on + id) ?? { type: on, id, secret: on === "task" ? secretsOf(id) : [], rows: [] };
    parts.set(on + id, part);
    part.rows.push(entry);
    return part;
  };
  const moved = new Set(); // the lists with a new rank in them: a task's id, or "" for the categories
  for (const key of touched) {
    const x = a.at.get(key), y = b.at.get(key), row = x || y;
    if (!row) continue;
    const type = row.entityType, entry = { type, id: row.entityId, ...(row.parentId ? { parent: row.parentId } : {}) };
    if (x && y && (type === "category" || type === "subtask") && x.fields.sort_rank !== y.fields.sort_rank) moved.add(row.parentId ?? "");
    if (!y) Object.assign(entry, { kind: "deleted", fields: copy(x.fields), ...(type === "task" ? { near: near.get(row.entityId) ?? [null, null] } : {}) });
    else if (!x) Object.assign(entry, { kind: "created", fields: copy(norm(type, y.fields)) });
    else {
      const f = norm(type, x.fields), g = norm(type, y.fields), cells = {}, group = together(type);
      for (const name of new Set([...Object.keys(f), ...Object.keys(g)])) if (!same(f[name], g[name])) cells[name] = [f[name] ?? null, g[name] ?? null];
      if (Object.keys(cells).some((name) => group.has(name))) for (const name of group) cells[name] = [f[name] ?? null, g[name] ?? null];
      if (!Object.keys(cells).length) continue;
      Object.assign(entry, { kind: "changed", cells: copy(cells) });
    }
    const part = put(type === "category" ? "category" : "task", type === "category" || type === "task" ? row.entityId : row.parentId, entry);
    if (!y && (type === "category" || (type === "subtask" && b.tasks.has(row.parentId)))) part.near ??= (type === "category" ? a.inOrder() : a.subtasksOf(row.parentId)).map((r) => r.entityId);
  }
  for (const tid of moved) {
    const list = (index) => (tid ? index.subtasksOf(tid) : index.inOrder().filter((c) => sees(c.entityId)));
    const entry = orderEntry(tid ? "subtask" : "category", tid, list(a), list(b));
    if (entry) put(...(tid ? ["task", tid] : ["order", "category"]), entry);
  }
  for (const part of parts.values()) if (part.type !== "task") {
    const closed = [...new Set([...(part.near ?? []), ...part.rows.flatMap((e) => e.ids?.[0] ?? [])])].filter((id) => isSecret(a.categories.get(id)));
    if (closed.length) part.closed = closed;
  }
  return [...parts.values()];
}

// The next number: one more than the newest record, which is kept longest.
const nextSeq = (history) => history.reduce((n, c) => Math.max(n, c.seq), 0) + 1;
const bytesUsed = (history, connection) => history.reduce((n, c) => (c.by.id === connection ? n + c.bytes : n), 0);
// A record of what happened between two row maps, or null when nothing did. quiet(part): the acting
// connection cannot see it. It is not told, so it must not run into the 50 MB sooner either.
function record(before, after, head, quiet = () => false, sees = () => true) {
  const parts = diff(before, after, sees);
  if (!parts.length) return null;
  let bytes = countedBytes(head) + 100;
  for (const part of parts) {
    if (part.rows.some((entry) => bytesOf(entry) > PART_BYTES)) throw fail("too_large", "A task in this call is too large to keep for an undo. Nothing was changed.");
    if (quiet(part)) part.quiet = true;
    else bytes += countedBytes(part) + (part.type === "task" && part.near ? bytesOf(part.near) : 0);
  }
  return { ...head, bytes, undone: null, parts };
}

// The rows to store: the head, which an undo writes again, and the parts, which never change.
// Keys sort by number, so a page of them reads the oldest first.
const keyOf = (change) => "change/" + String(change.seq).padStart(12, "0");
function toRows({ parts, ...head }) {
  const out = [];
  for (const part of parts) {
    let rows = [], size = 0;
    const flush = () => { out.push({ ...part, rows }); rows = []; size = 0; };
    // A task with very many or very long subtasks takes more than one row.
    for (const entry of part.rows) { const n = bytesOf(entry) + 1; if (rows.length && size + n > PART_BYTES) flush(); rows.push(entry); size += n; }
    flush();
  }
  const key = keyOf(head);
  return [{ id: key, value: { ...head, parts: out.length } }, ...out.map((value, i) => ({ id: `${key}/${String(i + 1).padStart(6, "0")}`, value }))];
}
// The records again, oldest first, from every stored row in key order.
function fromRows(stored) {
  const out = [];
  for (const { id, value } of stored) {
    if (id.split("/").length === 2) { out.push({ ...value, parts: [], stored: value.parts }); continue; }
    const change = out[out.length - 1], last = change.parts[change.parts.length - 1];
    if (last && last.type === value.type && last.id === value.id) last.rows.push(...value.rows);
    else change.parts.push({ ...value, rows: [...value.rows] });
  }
  return out.map(({ stored: _, ...change }) => change);
}

// Records past 14 days, always the oldest ones: everything up to the newest that is too old goes, so
// a record never outlives the one that locks it. A record is as old as the newest time up to it: one
// made while the clock was behind takes no newer one with it. A time still to come says nothing, or
// one made while the clock was ahead would hold everything after it. While the clock itself is 14
// days ahead all of them are too old, and a cleaning then drops them for good; that is accepted.
function expired(history, now) {
  let last = 0, latest = 0;
  for (const c of [...history].sort((a, b) => a.seq - b.seq)) if (c.at <= now) {
    latest = Math.max(latest, c.at);
    if (now - latest >= KEEP_DAYS * DAY) last = c.seq;
  }
  return history.filter((c) => c.seq <= last);
}
const current = (history, now) => { const old = new Set(expired(history, now)); return old.size ? history.filter((c) => !old.has(c)) : history; };

// A change as far as it still stands for the user: whole, or what an undo by its AI app left open.
const standing = (change) =>
  change.undone?.open ? { ...change, undone: null, parts: change.parts.filter((_, i) => change.undone.open.includes(i)) } : change;

const entriesOf = (change, kind) => change.parts.flatMap((part) => part.rows.filter((entry) => !kind || entry.kind === kind));

module.exports = {
  KEEP_DAYS, HISTORY_BYTES, SCHEDULE, together, norm, same, record, nextSeq, bytesUsed, keyOf, toRows, fromRows, expired, current, standing, entriesOf,
};
