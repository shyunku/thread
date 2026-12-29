// The changes as 설정 > MCP lists them. Names are looked up now, not when a change was made: a
// task that is secret by now has none here while the secret categories are locked, so the main
// process never sends one to the window.
const { indexRows, isSecret } = require("./view");
const { SCHEDULE, current, standing } = require("./record");
const { Names, states } = require("./undo");
const { taskStart } = require("./dates");
const { oneLine } = require("./text");

const SHOWN = 100;

// What a part did, as the list words it, and the cells to show ([before, after]).
function kindOf(change, part) {
  const own = part.rows.find((e) => e.type === part.type), cells = own?.cells ?? {};
  if (own && own.kind !== "changed") return { kind: own.kind };
  if (part.type === "task" && change.tool === "delete_category") return { kind: "category_off" };
  const of = (kind) => part.rows.filter((e) => e.type === "subtask" && e.kind === kind).length;
  const moved = part.rows.some((e) => e.type === "order");
  if (!own && (moved || of("created") + of("deleted") + of("changed"))) return { kind: "subtasks", created: of("created"), deleted: of("deleted"), changed: of("changed"), ...(moved ? { moved } : {}) };
  const names = Object.keys(cells).filter((n) => JSON.stringify(cells[n][0]) !== JSON.stringify(cells[n][1])), at = (i) => Object.fromEntries([...SCHEDULE].map((n) => [n, cells[n]?.[i] ?? 0]));
  if (change.tool === "complete_tasks") return { kind: names.includes("done") && !cells.done[1] ? "reopened" : "completed" };
  return {
    kind: "changed", fields: names.concat(part.rows.some((e) => e.type === "taskCategory") ? ["categories"] : []),
    ...(cells.title ? { title: cells.title } : {}),
    ...(names.some((n) => n === "due_date" || n === "start_offset") ? { due: [at(0), at(1)].map((f) => f.due_date), start: [at(0), at(1)].map((f) => taskStart(f) ?? 0) } : {}),
  };
}

// name(type, id) -> { title, hidden }: how a task or category is called today, or what the records
// last knew of one that is gone. A gone task may have turned secret before somebody else deleted
// it, which no record tells; its name shows only while there is no secret category at all.
function nameBook(history, index, names, secret, secretOpen) {
  const anySecret = [...index.categories.values()].some(isSecret), last = new Map();
  for (const change of [...history].sort((a, b) => a.seq - b.seq)) for (const [i, part] of change.parts.entries()) {
    const key = part.type + names.first(part.id), own = part.rows.find((e) => e.type === part.type), was = last.get(key);
    // Known to the end: this change deleted it, or its undo took away what it had made.
    const undone = !!change.undone && !change.undone.open?.includes(i);
    const end = !!own && (own.kind === "deleted" ? !undone : own.kind === "created" && undone);
    if (was?.end) { if (part.secret.some(secret)) was.closed = true; continue; }
    const title = own?.fields?.title ?? own?.cells?.title?.[1] ?? was?.title ?? null, had = part.rows.filter((e) => e.type === "taskCategory").map((e) => e.id);
    const closed = part.secret.some(secret) || (end && had.some((cid) => { const row = index.categories.get(names.now(cid)); return !!row && isSecret(row); }));
    last.set(key, { title, end, closed: closed || !!was?.closed });
  }
  return (type, id) => {
    if (type === "order") return { title: null }; // of the categories: it has no name
    const row = index.find(type, names.now(id)), was = last.get(type + names.first(id));
    const closed = row ? (type === "category" ? isSecret(row) : index.categoriesOf(row.entityId).some(isSecret)) : !was || was.closed || (!was.end && anySecret);
    if (closed && !secretOpen) return { title: null, hidden: true };
    const title = oneLine(row ? row.fields.title : was?.title);
    return { title: title || null, ...(closed ? { secret: true } : {}), ...(row ? {} : { gone: true }) };
  };
}

// The newest change first: [{ id, at, by, tool, state, first?, undone?, items, more }].
// state, first: undo.js states, over every connection's changes; "open" or "locked" with undone when
// its AI app took back only what it could see and the rest still stands. items: one for each task or
// category, or { type: "order", id: "category", kind: "order" }: { type, id, kind, title,
// hidden?, quiet?, ... }; a hidden one has no title and no detail, one that was secret then only its
// title of today, a quiet one the AI app was not told of. undone: { at, by, items: [{ type, id, title, result, why? }] }.
function activity(history, rows, { now, secretOpen = false, limit = SHOWN } = {}) {
  const list = current(history, now), index = indexRows(rows), names = new Names(list), state = states(list.map(standing), index, names);
  const secret = (cid) => { const row = index.categories.get(names.now(cid)); return !row || isSecret(row); }, name = nameBook(list, index, names, secret, secretOpen);
  return [...list].sort((a, b) => b.seq - a.seq).map((change) => {
    const parts = change.parts.filter((part) => change.tool !== "complete_tasks" || !part.rows.some((e) => e.type === "task" && e.kind === "created")), s = state.get(change.id);
    const item = (part) => {
      const { kind, title: renamed, ...detail } = kindOf(change, part), called = name(part.type, part.id), closed = called.hidden || (!secretOpen && part.secret.some(secret));
      return { type: part.type, id: names.now(part.id), kind, ...called, ...(closed ? {} : { ...detail, ...(renamed ? { renamed } : {}) }), ...(part.quiet ? { quiet: true } : {}) };
    };
    return {
      id: change.id, at: change.at, by: change.by, tool: change.tool, state: change.undone && s.state === "finished" ? "undone" : s.state, ...(s.first.length ? { first: s.first.map((c) => c.id) } : {}),
      ...(change.undone ? { undone: { at: change.undone.at, by: change.undone.by, items: change.undone.result.slice(0, limit).map((r) => ({ ...r, ...name(r.type, r.id) })) } } : {}),
      items: parts.slice(0, limit).map(item), more: Math.max(0, parts.length - limit),
    };
  });
}

module.exports = { activity, kindOf };
