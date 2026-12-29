// What a call is about, for asking the user whether it may (#117.6): how many things, and those of them
// this connection may see. Only for a question; what the call does is decided by change() and read().
const { indexRows, visible, isSecret } = require("./view");
const { oneLine } = require("./text");

// rows, connection: as in index.js, the connection with the rights the call lacks. Returns
// { count, items: [{ title, due?, secret?, category? }] }: due is null for a task without one, secret marks
// what this connection sees only because the user allowed that category, category what is one itself.
function outline(tool, input, { rows, connection }) {
  if (tool === "create_category") return { count: 1, items: [{ title: input.name }] };
  const ids = input.task_ids ?? input.tasks?.map((t) => t.task_id) ?? (input.task_id ? [input.task_id] : []);
  const count = input.subtask_ids?.length ?? (ids.length || 1);
  const seen = visible(indexRows(rows), connection.grants);
  const intoSecret = (t) => (t.category_ids ?? []).some((cid) => seen.categories.has(cid) && isSecret(seen.categories.get(cid)));
  if (tool === "create_tasks") return { count: input.tasks.length, items: input.tasks.map((t) => ({ title: t.title, ...(intoSecret(t) ? { secret: true } : {}) })) };
  const ofTask = (tid) => (seen.categoriesOf(tid).some(isSecret) ? { secret: true } : {});
  if (input.subtask_ids) return { count, items: input.subtask_ids.map((sid) => seen.find("subtask", sid, input.task_id)).filter(Boolean).map((row) => ({ title: oneLine(row.fields.title), ...ofTask(input.task_id) })) };
  // A new order of them, or the one a call is about.
  const categories = (input.category_ids ?? [input.category_id]).map((cid) => seen.categories.get(cid)).filter(Boolean);
  if (categories.length) return { count: input.category_ids?.length ?? count, items: categories.map((row) => ({ title: oneLine(row.fields.title), category: true, ...(isSecret(row) ? { secret: true } : {}) })) };
  return { count, items: ids.map((tid) => seen.tasks.get(tid)).filter(Boolean).map((row) => ({ title: oneLine(row.fields.title), due: row.fields.due_date || null, ...ofTask(row.entityId) })) };
}

module.exports = { outline };
