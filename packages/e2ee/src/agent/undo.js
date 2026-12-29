// Taking a change back (design 7), from its record alone. An undo puts back exactly the recorded
// cells that still hold what the change left there; anything edited since stays. A change is locked
// while a later one that still stands overlaps it, so undoing in any allowed order always gives the
// list with only the changes that stand (proved on random histories, tests/agentUndo.test.cjs; where
// only the place of a row can be a little off is in design 7).
const { optimistic, identity, ordered, compareRank } = require("../model/optimistic");
const { SCHEDULE, together, norm, same, entriesOf } = require("./record");
const { Lists, arrange } = require("./order");
const { indexRows, isSecret } = require("./view");

const ORDER = { category: 0, task: 1, subtask: 2, taskCategory: 3 };
const byOrder = (a, b) => ORDER[a.type] - ORDER[b.type];
// How the app writes a field that says nothing.
const EMPTY = { title: "", memo: "", done: false, done_at: 0, due_date: 0, repeat_period: "", repeat_start_at: 0, start_offset: 0, important: false, color: "" };

// A deleted id is never made again, so a restored row has a new one. The undone records keep the
// pairs: now(id) is the row's id today, first(id) the one every record of it shares.
class Names {
  constructor(history = []) { this.to = new Map(); this.from = new Map(); for (const c of history) for (const [a, b] of c.undone?.alias ?? []) this.add(a, b); }
  copy() { const names = new Names(); names.to = new Map(this.to); names.from = new Map(this.from); return names; }
  add(a, b) { this.to.set(a, b); this.from.set(b, a); }
  now(id) { while (this.to.has(id)) id = this.to.get(id); return id; }
  first(id) { while (this.from.has(id)) id = this.from.get(id); return id; }
}

// What a change wrote (cells), the rows it made or deleted, and the rows it stands on.
function footprint(change, names) {
  const writes = new Set(), made = new Set(), on = new Set();
  for (const e of entriesOf(change)) {
    const id = names.first(e.id), parent = e.parent && names.first(e.parent);
    // An order is one thing: a later new one of the same list is in the way, a row made or gone is not.
    if (e.type === "order") {
      writes.add(`order:${parent ?? ""}`);
      if (parent) on.add("task:" + parent);
      continue;
    }
    if (e.type === "taskCategory") { writes.add(`relation:${parent}/${id}`); on.add("task:" + parent); on.add("category:" + id); continue; }
    const me = `${e.type}:${id}`;
    if (e.type === "subtask") on.add("task:" + parent);
    on.add(me);
    if (e.kind !== "changed") made.add(me);
    else for (const name of Object.keys(e.cells)) writes.add(`${me}.${together(e.type).has(name) ? "together" : name}`);
  }
  return { writes, made, on };
}

// Why an entry stays as it is now: the row is gone, was finished since, or changed otherwise.
const whyLeft = (row, wasDone) => (!row ? "gone" : row.fields.done && !wasDone ? "done" : "changed");

// Everything an undo of `change` would do on these rows, and what it would leave:
// { acts: [{ e, act: "restore" | "put" | "remove" | "order", cells?, ids? }], left: [{ e, why, cells?, round? }] }.
// ids: the whole list in its new order.
function decide(index, change, names, lists) {
  let acts = [];
  const left = [];
  const find = (e) => index.find(e.type, names.now(e.id), e.parent && names.now(e.parent));
  const has = (type, id) => index.find(type, names.now(id));
  // Deleted rows come back, a part only with its task (and category) there or coming back too.
  const back = new Set();
  for (const e of entriesOf(change, "deleted").sort(byOrder)) {
    // There under its own id: the deletion was never sent, the user took the other device's version.
    if (find(e)) continue;
    const task = !e.parent || back.has("task:" + e.parent) || has("task", e.parent);
    if (!task || (e.type === "taskCategory" && !back.has("category:" + e.id) && !has("category", e.id))) { left.push({ e, why: task ? "changed" : "gone" }); continue; } // its task is there: only the category is not
    if (e.type !== "taskCategory") back.add(`${e.type}:${e.id}`);
    acts.push({ e, act: "restore" });
  }
  // Cells go back while they hold what the change wrote.
  for (const e of entriesOf(change, "changed")) {
    const row = find(e), f = row && norm(e.type, row.fields), group = together(e.type), cells = Object.keys(e.cells);
    for (const list of [cells.filter((n) => group.has(n)), ...cells.filter((n) => !group.has(n)).map((n) => [n])]) {
      if (!list.length) continue;
      if (row && list.every((n) => same(f[n], e.cells[n][1]))) acts.push({ e, act: "put", cells: list });
      else left.push({ e, why: whyLeft(row, e.cells.done?.[1]), cells: list });
    }
  }
  // An order goes back while the rows that are still there stand as the change put them.
  for (const e of entriesOf(change, "order")) {
    const back = lists.without(e);
    if (!back) left.push({ e, why: "changed" });
    else if (!back.same) acts.push({ e, act: "order", ids: back.ids });
  }
  // Rows the change made go only while they are as it left them. A task is kept whole when
  // anything in it was touched, so nobody else's work goes with it.
  const made = entriesOf(change, "created").sort((a, b) => byOrder(b, a)), keyOf = (e) => identity({ entityType: e.type, entityId: names.now(e.id), parentId: e.parent && names.now(e.parent) });
  const mine = new Set(made.map(keyOf)), asLeft = (e, row) => !!row && (e.type === "taskCategory" || same(norm(e.type, row.fields), norm(e.type, e.fields)));
  const inside = new Map(), whole = new Map(); // task id -> its made parts; -> true (goes whole), why it stays, or "gone"
  for (const e of made) if (e.parent) { const list = inside.get(e.parent) ?? []; list.push(e); inside.set(e.parent, list); }
  for (const e of made) if (e.type === "task") {
    const row = find(e), id = names.now(e.id), parts = [...(index.subtasks.get(id) ?? []), ...(index.relations.get(id) ?? [])];
    const untouched = asLeft(e, row) && parts.every((r) => mine.has(identity(r))) && (inside.get(e.id) ?? []).every((p) => asLeft(p, find(p)));
    whole.set(e.id, untouched || whyLeft(row, e.fields.done));
  }
  for (const e of made) {
    const task = whole.get(e.type === "task" ? e.id : e.parent), row = find(e);
    if (task === true) { if (e.type === "task") acts.push({ e, act: "remove" }); continue; } // its parts go with it
    if (task) { left.push({ e, why: task }); continue; }
    if (!row) { if (e.type !== "taskCategory") left.push({ e, why: "gone" }); continue; }
    const used = e.type === "category" && (index.uses.get(row.entityId) ?? []).some((r) => !mine.has(identity(r)));
    if (asLeft(e, row) && !used) acts.push({ e, act: "remove" });
    else left.push({ e, why: whyLeft(row, e.fields.done) });
  }
  // A finished round is one thing: its copy goes, and the task's subtasks get their marks back, only
  // when the day itself comes back. The task has moved on otherwise, and the copy is all there is of
  // that round.
  for (const [tid, copy] of change.rounds ?? []) {
    if (acts.some(({ e, act, cells }) => act === "put" && e.type === "task" && e.id === tid && cells.some((n) => SCHEDULE.has(n)))) continue;
    const why = left.find(({ e }) => e.type === "task" && e.id === tid)?.why ?? "gone";
    const of = ({ e }) => (e.type === "task" ? e.id === copy : e.parent === copy || (e.type === "subtask" && e.parent === tid));
    left.push(...acts.filter(of).map(({ e }) => ({ e, why, round: true })));
    acts = acts.filter((a) => !of(a));
  }
  return { acts, left };
}

// Where every change stands: Map of id -> { state, blockers, first, by }.
//   "undone"    taken back already
//   "locked"    a later change that stands overlaps it. blockers: those; first: the ones that can be
//               undone now and must be before this one, the latest first; by: whose they all are
//   "open"      can be taken back
//   "finished"  nothing it wrote is left, all of it was changed since. It locks nothing
// For the user, give the changes as standing() has them.
// Read from the newest to the oldest; the same records and rows always give the same answer.
function states(history, index, names = new Names(history), lists = new Lists(names, { history, index })) {
  const out = new Map(), later = { writes: new Map(), made: new Map(), on: new Map() };
  for (const change of [...history].sort((a, b) => b.seq - a.seq)) {
    if (change.undone) { out.set(change.id, { state: "undone", blockers: [], first: [], by: new Set() }); continue; }
    const mark = footprint(change, names), blockers = new Set();
    for (const [mine, theirs] of [["writes", "writes"], ["made", "on"], ["on", "made"]])
      for (const key of mark[mine]) for (const c of later[theirs].get(key) ?? []) blockers.add(c);
    const open = !blockers.size && decide(index, change, names, lists).acts.length > 0;
    // An order can have nothing to put back only because rows of it were deleted: it has when they come back.
    if (!open && !blockers.size) for (const e of entriesOf(change, "order")) {
      const by = (id) => later.made.get(`${e.id}:${id}`) ?? [], gone = e.ids[0].map((id) => names.first(id)).filter((id) => by(id).length);
      if (gone.length && lists.without(e, gone)?.same === false) for (const id of gone) for (const c of by(id)) blockers.add(c);
    }
    const state = blockers.size ? "locked" : open ? "open" : "finished";
    const list = [...blockers].sort((a, b) => b.seq - a.seq), first = new Set(), by = new Set();
    for (const c of list) { const s = out.get(c.id); by.add(c.by.id); s.by.forEach((id) => by.add(id)); (s.state === "open" ? [c] : s.first).forEach((x) => first.add(x)); }
    out.set(change.id, { state, blockers: list, first: [...first].sort((a, b) => b.seq - a.seq), by });
    if (state !== "finished") for (const kind of Object.keys(later)) for (const key of mark[kind]) { const at = later[kind].get(key); if (at) at.push(change); else later[kind].set(key, [change]); }
  }
  return out;
}

const age = (row) => row.fields.created_at || 0;
const rankOf = (fields) => (/^(0|[1-9]\d*)$/.test(fields.sort_rank ?? "") ? BigInt(fields.sort_rank) : null);
// Where restored tasks go: before the first one that ranked after them, in the order they had, but
// between the tasks that were next to them (e.near) while those are there: the list can have new numbers
// since. Tasks that were last go before the ones made after `since`, the time of the deletion.
// [{ e, before }]; before: a row's id, the entry restored just before, or null (the end).
function places(rows, entries, names, since) {
  const list = [...rows].filter((r) => rankOf(r.fields) !== null).map((r) => [rankOf(r.fields), r.entityId, r.fields.created_at]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const want = entries.filter((e) => e.type === "task").map((e) => ({ e, rank: rankOf(e.fields) })).sort((a, b) => (a.rank === b.rank ? 0 : a.rank === null ? -1 : b.rank === null || a.rank > b.rank ? -1 : 1));
  const at = (id) => (id ? list.findIndex((row) => row[1] === names.now(id)) : -1);
  const placeOf = (e, rank) => {
    const above = at(e.near?.[0]) + 1, below = at(e.near?.[1]), to = below < 0 ? list.length : below;
    const last = e.near && !e.near[1];
    return (list.slice(Math.min(above, to), to).find((row) => row[0] > rank || (last && row[2] > since)) ?? list[to])?.[1] ?? null;
  };
  let last = null, lastBefore;
  return want.map(({ e, rank }) => {
    const before = rank === null ? null : placeOf(e, rank);
    const place = { e, before: last && before === lastBefore ? last : before };
    if (rank !== null) { last = e; lastBefore = before; }
    return place;
  });
}

// Does what decide() said on a new row map; returns { rows, alias, names }, names with the new ids.
// lists: for where categories and subtasks go.
function perform(rows, acts, names, { now, newId, since, lists }) {
  const next = new Map(rows), index = indexRows(rows), alias = [], today = names.copy();
  const act = (m) => optimistic(next, { localTime: now, ...m }), at = (e) => ({ entityType: e.type, entityId: today.now(e.id), parentId: e.parent && today.now(e.parent) });
  // The model stamps its own time on what is done; the recorded one goes back as it was.
  const doneAt = (key, value) => { const row = next.get(key); if ("done_at" in row.fields && row.fields.done_at !== value) next.set(key, { ...row, fields: { ...row.fields, done_at: value } }); };
  // A restored task has its old rank again while that still means the same place, so that the ones the
  // next undo brings back find theirs as well.
  const oldRank = (e, before) => {
    const rank = rankOf(e.fields);
    let above = null;
    if (rank === null) return null;
    for (const row of next.values()) if (row.entityType === e.type && row.operation !== "delete" && row.fields.deleted_at == null) {
      const r = rankOf(row.fields);
      if (r === rank) return null;
      if (r !== null && r > rank && (!above || r < above.r)) above = { r, id: row.entityId };
    }
    return (above?.id ?? null) === (before ? (before.type ? today.now(before.id) : before) : null) ? e.fields.sort_rank : null;
  };
  const restore = (e, before, rank = before === undefined ? null : oldRank(e, before)) => {
    const { sort_rank, recurrence_generation, updated_at, deleted_at, ...fields } = e.fields, old = today.now(e.id), id = newId(), whole = before === undefined;
    today.add(old, id);
    alias.push([old, id]);
    // Subtasks that come back with their task keep their rank (#106); any other row gets one in its place.
    const changes = whole && rankOf(e.fields) !== null ? { ...fields, sort_rank } : fields;
    act({ ...at(e), operation: "create", changes, ...(rank ? { rank } : before ? { anchorId: before.type ? today.now(before.id) : before, after: false } : {}) });
    if (e.type !== "category") doneAt(identity(at(e)), fields.done ? fields.done_at ?? 0 : 0);
  };
  const restores = acts.filter((a) => a.act === "restore").map((a) => a.e);
  // Subtasks that come back with their task are all of its list, in the order they had.
  const back = new Set(), withTask = new Set(restores.filter((e) => e.type === "task").map((e) => e.id)), known = (e) => !withTask.has(e.parent) && lists.has(e);
  // Back to its place among the others of its list.
  const slot = (e) => {
    const { parentId } = at(e), list = ordered(next, null, e.type, parentId).map((row) => row.entityId), place = lists.placeOf(e, list, back, today);
    restore(e, list[place] ?? null, null);
    back.add(names.first(e.id));
    if (e.type === "subtask") arrange(next, list.toSpliced(place, 0, today.now(e.id)), parentId, now);
  };
  for (const e of restores) if (e.type === "category") {
    if (known(e)) { slot(e); continue; }
    // A record of 2.8.0 does not say how the list was, and the old rank could tell of a secret category:
    // it goes behind the last ordinary one that is as old, the rank only decides among the secret ones there.
    const list = ordered(next, null, e.type), rank = rankOf(e.fields);
    let place = list.findLastIndex((row) => !isSecret(row) && age(row) <= age(e)) + 1;
    while (place < list.length && isSecret(list[place]) && (rankOf(list[place].fields) ?? rank) < rank) place++;
    restore(e, list[place]?.entityId ?? null, null);
  }
  for (const { e, before } of places(index.tasks.values(), restores, today, since)) restore(e, before);
  // Subtasks without ranks that were made at the same time go by their ids, and the restored ones have new
  // ones: both kinds are put in their old order after it.
  const whole = new Map(); // task id -> its subtasks that come back with it
  for (const e of restores) if (e.type === "subtask") {
    if (known(e)) { slot(e); continue; }
    // Of 2.8.0, from a list that had no ranks then and has now: by age as well, or it would be the last.
    const list = withTask.has(e.parent) || rankOf(e.fields) !== null ? [] : ordered(next, null, e.type, at(e).parentId);
    if (list.some((row) => rankOf(row.fields) !== null)) { restore(e, list[list.findLastIndex((row) => age(row) <= age(e)) + 1]?.entityId ?? null, null); continue; }
    restore(e);
    whole.set(e.parent, [...(whole.get(e.parent) ?? []), { entityType: e.type, entityId: e.id, fields: e.fields }]);
  }
  for (const [tid, rows] of whole) arrange(next, rows.sort(compareRank).map((row) => today.now(row.entityId)), today.now(tid), now);
  for (const e of restores) if (e.type === "taskCategory") act({ ...at(e), operation: "add" });
  for (const { e, act: kind, cells } of acts) if (kind === "put") {
    const old = Object.fromEntries(cells.map((n) => [n, e.cells[n][0] ?? EMPTY[n] ?? null]));
    act({ ...at(e), operation: "patch", changes: old });
    if ("done" in old) doneAt(identity(at(e)), old.done_at);
  }
  const removes = acts.filter((a) => a.act === "remove").map((a) => a.e).sort((a, b) => byOrder(b, a));
  for (const e of removes) act({ ...at(e), operation: e.type === "taskCategory" ? "remove" : "delete" });
  for (const { e, act: kind, ids } of acts) if (kind === "order") {
    const parent = e.parent && today.now(e.parent), there = new Set(ordered(next, null, e.id, parent).map((row) => row.entityId));
    arrange(next, ids.filter((id) => there.has(id)), parent, now);
  }
  return { rows: next, alias, names: today };
}

module.exports = { Names, decide, states, perform };
