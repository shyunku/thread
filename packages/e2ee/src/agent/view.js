// What one connection may see. A task with any secret category that the user did not allow for the
// connection is left out before anything is searched, counted, compared or answered, and so is the
// category itself. Everything an answer says comes from this view, never from the rows behind it.
const { identity, compareRank } = require("../model/optimistic");
const { leftoverRows } = require("../model/entities");

const KINDS = ["category", "task", "subtask", "taskCategory"];
const live = (row) =>
  !!row && KINDS.includes(row.entityType) && row.operation !== "delete" && row.fields.deleted_at == null &&
  (row.entityType !== "taskCategory" || !!row.fields.present);

// Tasks in an answer: oldest first, never by sort_rank. How a restored row ranks among rows added or
// moved since depends on every row in the list, hidden ones too, so their order could tell of them.
// Subtasks are ranked inside their own task, which is seen whole or not at all. The categories have a
// list in the order of the side bar (inOrder): whatever changes that goes by the order of the rows this
// connection sees, never by their numbers (order.js).
const byAge = (a, b) => (a.fields.created_at || 0) - (b.fields.created_at || 0) || (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0);

// Rows by what they belong to. at: identity -> row; subtasks and relations: task id -> rows;
// uses: category id -> relations.
class Index {
  constructor() { this.at = new Map(); this.tasks = new Map(); this.categories = new Map(); this.subtasks = new Map(); this.relations = new Map(); this.uses = new Map(); }
  add(key, row) {
    const push = (map, id) => { const list = map.get(id); if (list) list.push(row); else map.set(id, [row]); };
    this.at.set(key, row);
    if (row.entityType === "task") this.tasks.set(row.entityId, row);
    else if (row.entityType === "category") this.categories.set(row.entityId, row);
    else if (row.entityType === "subtask") push(this.subtasks, row.parentId);
    else { push(this.relations, row.parentId); push(this.uses, row.entityId); }
  }
  find(type, id, parent) { return this.at.get(identity({ entityType: type, entityId: id, parentId: parent })); }
  subtasksOf(tid) { return [...(this.subtasks.get(tid) ?? [])].sort(compareRank); }
  inOrder() { return [...this.categories.values()].sort(compareRank); }
  categoriesOf(tid) { return (this.relations.get(tid) ?? []).map((r) => this.categories.get(r.entityId)).sort(byAge); }
}

// The live rows, without the ones that miss their task or category (entities.js leftoverRows).
function indexRows(rows) {
  const index = new Index(), skip = leftoverRows([...rows.values()]);
  for (const [key, row] of rows) if (live(row) && !skip.has(row)) index.add(key, row);
  return index;
}
const isSecret = (category) => !!category?.fields.secret;

// The part of an index a connection sees. grants: ids of the secret categories the user allowed.
function visible(index, grants = []) {
  const allowed = new Set(grants), shown = new Index(), closed = new Set();
  for (const [cid, row] of index.categories) if (isSecret(row) && !allowed.has(cid)) closed.add(cid);
  const hidden = (tid) => index.relations.get(tid)?.some((r) => closed.has(r.entityId));
  for (const [key, row] of index.at)
    if (row.entityType === "category" ? !closed.has(row.entityId) : !hidden(row.entityType === "task" ? row.entityId : row.parentId)) shown.add(key, row);
  return shown;
}

// The grants that still stand: a category turned normal, or deleted, loses them, so turning it
// secret again needs the user again. Rows do not tell that a category was normal for a while in
// between, so the caller keeps the result each time the visible rows change, not only on a call.
const keepGrants = (grants, rows) =>
  (grants ?? []).filter((cid) => { const row = rows.get(identity({ entityType: "category", entityId: cid })); return live(row) && isSecret(row); });

module.exports = { indexRows, visible, byAge, keepGrants, isSecret };
