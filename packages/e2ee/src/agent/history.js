// What an AI app is told of the changes its own connection made: which there are (list_changes) and
// whether one can still be taken back (undo_change, change.js). Everything is worked out from the rows
// and records the connection may see, as if the rest did not exist: a task that turned secret counts as
// gone, and a change another connection made to a secret task is in the way of nothing here.
const { indexRows, visible, isSecret } = require("./view");
const { SCHEDULE, current, standing } = require("./record");
const { Names, decide, states } = require("./undo");
const { Lists, sameOrder } = require("./order");
const { fail, userOnly, badInput } = require("./errors");
const { LINE, when, clock } = require("./output");
const { kindOf } = require("./activity");
const { taskStart, dateText, timeText } = require("./dates");
const { oneLine, cut, utf8Length } = require("./text");
const { CHANGES } = require("./input");

// Tasks and categories listed of one change, and what a page may come to: an answer has to fit one
// message of the helper (output.js).
const ITEMS = 20, PAGE_BYTES = 160 * 1024;

// { history, names, all, seen, mayKnow, shown, lists }: the records and rows, and the part of both that
// this connection may know of. shown: the records with only those parts. The list from before a deletion
// and another connection's order leave out what was secret then, unless this one may see it now; an order
// that only moved such categories is none. Its own orders name only what it could see. What was no secret
// then stays, whether it was deleted since or turned secret: the two must not differ.
function viewFor({ rows, connection, now, ...ctx }) {
  const history = current(ctx.history, now), names = new Names(history), all = indexRows(rows), seen = visible(all, connection.grants);
  const mayKnow = (part) => part.secret.every((cid) => seen.categories.has(names.now(cid)));
  const met = (part) => (ids) => ids.filter((id) => !part.closed?.includes(id) || isSecret(seen.categories.get(names.now(id))));
  const known = (change) => (part) => {
    if (part.type === "category" && part.near) return [{ ...part, near: met(part)(part.near) }];
    if (part.type !== "order" || change.by.id === connection.id) return mayKnow(part) ? [part] : [];
    const rows = part.rows.map((e) => ({ ...e, ids: e.ids.map(met(part)) })).filter((e) => !sameOrder(...e.ids));
    return rows.length ? [{ ...part, rows }] : [];
  };
  const shown = history.map((c) => ({ ...c, parts: c.parts.flatMap(known(c)) }));
  return { history, names, all, seen, mayKnow, shown, lists: new Lists(names, { history: shown, index: seen }, { history: history.map(standing), index: all }) };
}

// What taking back one of the shown changes would do: { acts, left } of undo.js decide and `restored`,
// the deleted rows that come back. stands: its place in states() over the shown ones. Throws the
// refusal when it cannot be taken back from the AI app.
function planFor(change, stands, { names, seen, lists }, connection) {
  // The same words whether it was taken back or overwritten: which of the two it is can depend on
  // tasks that turned secret.
  const nothing = () => fail("nothing_left", "There is nothing left of this change to take back. Nothing was changed.");
  if (change.undone) throw nothing();
  const { state, first, by } = stands;
  if (state === "locked") {
    const own = by.size === 1 && by.has(connection.id);
    throw own
      ? fail("locked", `A later change of yours touches the same thing. Take back ${first[0].id} first. Nothing was changed.`, { undo_first: first[0].id })
      : fail("locked", "It was changed again later, so it cannot be taken back from here. The user can do that in Thread. Nothing was changed.");
  }
  if (state === "finished") throw nothing();
  const plan = decide(seen, change, names, lists), restored = new Set(plan.acts.filter((a) => a.act === "restore").map(({ e }) => `${e.type}:${e.id}`));
  // A category it had is gone, or is secret now: the task would come back in plain sight.
  if (plan.left.some(({ e }) => e.type === "taskCategory" && e.kind === "deleted" && restored.has("task:" + e.parent)))
    throw userOnly("A category that a deleted task had is not available any more, so the task cannot come back from here.");
  const secret = (cid) => isSecret(seen.categories.get(names.now(cid)));
  if (plan.acts.some(({ e, act }) => act !== "restore" && (e.type === "category" || e.type === "taskCategory") && secret(e.id)))
    throw userOnly("Taking this back would change a secret category or take one off a task.");
  return { ...plan, restored };
}

/* ------------------------------ list_changes ------------------------------ */
const FIELDS = {
  memo: "memo", repeat_period: "repeat", alert_start: "remind", alert_end: "remind", important: "important", color: "color", categories: "categories",
};
const REPEATS = ["day", "week", "month", "year"];

// The names of what a part changed, as the tools call them, and the old title, dates and repeat.
function changedOf(part, fields) {
  const cells = part.rows.find((e) => e.type === part.type)?.cells ?? {}, title = part.type === "category" ? "name" : "title";
  const at = (i) => Object.fromEntries([...SCHEDULE].map((n) => [n, cells[n]?.[i] ?? 0])), [old, now] = [at(0), at(1)], was = {};
  const names = new Set((fields ?? []).flatMap((name) => FIELDS[name] ?? []));
  const day = (side, a, b) => { if (a === b) return; names.add(side + "_date"); Object.assign(was, a ? when(side, a) : { [side + "_date"]: null }); };
  if (cells.title) { names.add(title); was[title] = cut(oneLine(cells.title[0]), LINE); }
  day("due", old.due_date || 0, now.due_date || 0);
  day("start", taskStart(old) ?? 0, taskStart(now) ?? 0);
  if ((old.repeat_period || "") !== (now.repeat_period || "")) was.repeat = REPEATS.includes(old.repeat_period) ? old.repeat_period : null;
  return { names: [...names].sort(), was };
}

// One task or category of a change. Only what it is called may come from today's rows; a gone one is
// called what this connection's own records last had, and has no id: it can have a new one by now.
function itemOf(change, part, { names, seen }, titles) {
  if (part.type === "order") return { did: "changed", changed: ["category_order"] };
  const id = names.now(part.id), row = seen.find(part.type, id), called = oneLine(row ? row.fields.title : titles.get(part.type + names.first(part.id)));
  const { kind, fields, ...subtasks } = kindOf(change, part), { names: changed, was } = changedOf(part, fields), plain = kind === "created" || kind === "deleted";
  return {
    ...(row ? { [part.type + "_id"]: id } : {}),
    ...(called ? { [part.type === "category" ? "name" : "title"]: cut(called, LINE) } : {}),
    did: kind === "subtasks" || kind === "category_off" ? "changed" : kind,
    ...(kind === "subtasks" ? { changed: ["subtasks"], subtasks: { added: subtasks.created, deleted: subtasks.deleted, changed: subtasks.changed, ...(subtasks.moved ? { reordered: true } : {}) } } : {}),
    ...(kind === "category_off" ? { changed: ["categories"] } : {}),
    ...(kind === "changed" ? { changed } : {}),
    ...(!plain && Object.keys(was).length ? { was } : {}),
    ...(row ? {} : { gone: true }),
  };
}

// The titles in the records, by the first id of each task or category; the latest stands.
function titlesIn(changes, names) {
  const out = new Map();
  for (const change of changes) for (const part of change.parts) {
    const own = part.rows.find((e) => e.type === part.type), title = own?.fields?.title ?? own?.cells?.title?.[1];
    if (title !== undefined && title !== null) out.set(part.type + names.first(part.id), title);
  }
  return out;
}
const text = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The changes of this connection, the latest first. A next_cursor is the id of the last one given, never
// its number: that counts what others changed too.
function listChanges({ limit = CHANGES, cursor }, ctx) {
  const { connection, now } = ctx, view = viewFor(ctx), { names, seen } = view;
  const own = view.shown.filter((c) => c.by.id === connection.id).sort((a, b) => a.seq - b.seq), titles = titlesIn(own, names);
  const from = cursor === undefined ? own.length : own.findIndex((c) => c.id === cursor);
  if (from < 0) throw badInput("cursor", "is not known any more. Start again without it.");
  // One of which nothing may be known any more is left out.
  const rest = own.slice(0, from).filter((c) => c.parts.length).reverse(), stands = states(view.shown, seen, names, view.lists), changes = [], tasks = new Set();
  let room = PAGE_BYTES;
  for (const change of rest.slice(0, limit)) {
    // The finished copy of a repeating task belongs to its task (activity.js).
    const parts = change.parts.filter((part) => change.tool !== "complete_tasks" || !part.rows.some((e) => e.type === "task" && e.kind === "created"));
    const items = parts.map((part) => ({ part, item: itemOf(change, part, view, titles) }))
      .sort((a, b) => text(a.part.type, b.part.type) || text(a.item.title ?? "", b.item.title ?? "") || text(names.first(a.part.id), names.first(b.part.id))).slice(0, ITEMS);
    let refused = null;
    try { planFor(change, stands.get(change.id), view, connection); } catch (error) { if (!error.agent) throw error; refused = error.agent; }
    const out = {
      change_id: change.id, at: `${dateText(change.at)} ${timeText(change.at)}`, tool: change.tool,
      undo: refused?.error ?? "ok", ...(refused?.undo_first ? { undo_first: refused.undo_first } : {}),
      items: items.map(({ item }) => item), ...(parts.length > items.length ? { items_left_out: parts.length - items.length } : {}),
    };
    room -= utf8Length(JSON.stringify(out)) + 1;
    if (room < 0 && changes.length) break;
    changes.push(out);
    for (const { item } of items) if (item.task_id) tasks.add(item.task_id);
  }
  return {
    reply: { ...clock(now), total: own.filter((c) => c.parts.length).length, changes, ...(changes.length < rest.length ? { next_cursor: changes[changes.length - 1].change_id } : {}) },
    seen: { tasks: [...tasks], memos: [] },
  };
}

module.exports = { viewFor, planFor, listChanges };
