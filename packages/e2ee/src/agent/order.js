// The order the user gives the categories of the side bar and the subtasks of a task (sort_rank), for
// the tools that change it and their undo. Only the order itself is recorded and compared, never the
// ranks: how those are numbered depends on every row between, hidden ones too.
const { optimistic, ordered } = require("../model/optimistic");
const { isSecret } = require("./view");

const sameOrder = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);
const only = (ids, there) => ids.filter((id) => there.has(id));
// The list with the ids of `wanted` in that order, on the places they have between them. The others stay.
function refill(list, wanted) {
  const named = new Set(wanted), next = wanted.values();
  return list.map((id) => (named.has(id) ? next.next().value : id));
}

// Puts the categories, or the subtasks of `parent`, named in `wanted` into this order: the rows trade
// their ranks. rows is changed in place.
function arrange(rows, wanted, parent, now) {
  const entityType = parent ? "subtask" : "category", list = ordered(rows, null, entityType, parent);
  const ids = list.map((row) => row.entityId), target = refill(ids, wanted);
  if (sameOrder(ids, target)) return;
  const ranks = list.map((row) => row.fields.sort_rank);
  // Rows of old versions have no rank, and two devices can give the same one: then all get a new one.
  const good = ranks.every((rank, i) => /^\d+$/.test(rank ?? "") && (!i || BigInt(rank) > BigInt(ranks[i - 1])));
  target.forEach((entityId, i) => {
    if (!good || entityId !== ids[i]) optimistic(rows, { entityType, entityId, parentId: parent, operation: "move", rank: good ? ranks[i] : String(BigInt(i + 1) << 32n), localTime: now });
  });
}

// A list that keeps the rows that are gone, brought up to the order `now` of those that are there. A gone
// one stays behind the row it followed, and a new one goes behind the gone ones.
function settle(list, now) {
  const there = new Set(now), behind = new Map([[null, []]]);
  let last = null;
  for (const id of list) if (there.has(id)) behind.set((last = id), []); else behind.get(last).push(id);
  return [...behind.get(null), ...now.flatMap((id) => [id, ...(behind.get(id) ?? [])])];
}
// Takes the order `after` out again, while the rows it named still stand like that.
const takeOut = (list, [before, after]) => (sameOrder(only(list, new Set(after)), after) ? refill(list, before) : list);

// The list of the categories (parent "") and those of the subtasks (parent: the task's first id), by first
// ids, as they are today but with every row an AI app deleted still in its place. They are worked out by
// going through the records again: each deletion and each order says how the list was before it, and the
// user's own moves in between show in the next one. So a row that comes back, or an order that is taken
// back, gives the list that the changes left standing make, in whatever order they are taken back.
//
// view: { history, index }, what whoever asks may see. hidden: the same of everything, when that is less:
// it only decides between two places that look the same in the view.
class Lists {
  constructor(names, view, hidden) {
    // The ordinary categories come first, by themselves: else the place of one could tell somebody who
    // cannot see the secret ones that there is one. A record leaves out what was secret when it was made,
    // not what is now: a category that turned secret since is gone here, as if it had been deleted.
    this.names = names;
    this.known = new Map();
    this.views = [{ ...view, plain: true }, view, ...(hidden ? [hidden] : [])].map(({ history, index, plain }) => ({ index, plain, events: this.#events(history, plain) }));
  }
  #first(ids) { return ids.map((id) => this.names.first(id)); }
  // List -> what the records say of it, in the order it happened. An undo has the number of the newest
  // record then; of several orders of one list the newest is always taken back first.
  #events(history, plain) {
    const out = new Map(), push = (parent, event) => { const key = parent ? this.names.first(parent) : ""; if (out.has(key)) out.get(key).push(event); else out.set(key, [event]); };
    for (const { seq, undone, parts } of history) for (const part of parts) {
      const closed = new Set(plain && part.closed), open = (list) => this.#first(list.filter((id) => !closed.has(id)));
      if (part.near) push(part.type === "task" && part.id, { at: seq, near: open(part.near) });
      for (const e of part.rows) if (e.kind === "order") {
        const ids = e.ids.map(open);
        if (sameOrder(...ids)) continue; // only secret ones were moved
        push(e.parent, { at: seq, ids });
        if (undone) push(e.parent, { at: undone.seq ?? seq, undo: seq, ids });
      }
    }
    for (const events of out.values()) events.sort((a, b) => a.at - b.at || (a.undo ? 1 : 0) - (b.undo ? 1 : 0) || (b.undo ?? 0) - (a.undo ?? 0));
    return out;
  }
  // [{ list, now }] for each view: with the rows that are gone, and without.
  #of(parent) {
    if (!this.known.has(parent)) this.known.set(parent, this.views.map(({ index, plain, events }) => {
      const now = this.#first((parent ? index.subtasksOf(this.names.now(parent)) : index.inOrder()).filter((row) => !plain || !isSecret(row)).map((row) => row.entityId));
      let list = [];
      for (const { near, undo, ids } of events.get(parent) ?? []) list = near ? settle(list, near) : undo ? takeOut(list, ids) : refill(settle(list, ids[0]), ids[1]);
      return { list: settle(list, now), now };
    }));
    return this.known.get(parent);
  }
  #parentOf(e) { return e.parent ? this.names.first(e.parent) : ""; }
  has(e) { return this.#of(this.#parentOf(e)).some(({ list }) => list.includes(this.names.first(e.id))); }
  // The list without the order of entry e, by the ids of today: the rows that are there, or null when they
  // do not stand as it put them any more. gone: rows to count as there.
  without(e, gone = []) {
    let out = null, same = true;
    for (const { list, now } of this.#of(this.#parentOf(e)).slice(0, 2)) {
      const all = new Set(list), ids = e.ids.map((side) => only(this.#first(side), all)), there = new Set([...now, ...gone]), named = ids.map((side) => only(side, there));
      const stands = only(list, there);
      if (!sameOrder(only(stands, new Set(named[1])), named[1])) return null;
      const next = takeOut(list, ids), target = only(next === list ? refill(list, named[0]) : next, there);
      out = out ? refill(target, out) : target;
      same = sameOrder(out, stands);
    }
    return { ids: out.map((id) => this.names.now(id)), same };
  }
  // Where a row of entry e goes in `list`, the ids of today. back: rows that came back since.
  placeOf(e, list, back, names) {
    const me = names.first(e.id), rows = list.map((id) => names.first(id));
    let from = 0, to = rows.length;
    for (const { list: all, now } of this.#of(this.#parentOf(e))) {
      const at = new Map(all.map((id, i) => [id, i])), there = new Set(now);
      if (at.has(me)) for (let i = from; i < to; i++) if (there.has(rows[i]) || (back.has(rows[i]) && at.has(rows[i]))) {
        if (at.get(rows[i]) < at.get(me)) from = i + 1;
        else to = i;
      }
    }
    return from;
  }
}

module.exports = { Lists, arrange, sameOrder };
