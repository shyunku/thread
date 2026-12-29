// The tools of docs/tasks/0117-design.md and an exact check of what each takes. The shared model
// checks none of this: one broken id can stop every list from opening, and one endless memo the
// sync. Nothing here looks at the data, so an answer from here can tell nothing about it.
const { fail, badInput } = require("./errors");
const { oneLine, lines } = require("./text");
const { readDay, readTime, MIN_YEAR, MAX_YEAR } = require("./dates");

// Titles and memos as the app limits them (DetailPanel.js, SubtaskList.js, CategoryPopups.js),
// counted the way a text field counts, in UTF-16 units.
const TITLE = 500, MEMO = 10000, NAME = 40, QUERY = 200, REASON = 200, TOTAL = 60000;
const TASKS = 20, SUBTASKS = 30, CATEGORIES = 8, ORDER = 300, PAGE = 50, PAGE_MAX = 100, CHANGES = 20, CHANGES_MAX = 50;
const ID = /^[A-Za-z0-9_-]{1,100}$/;

const text = (max, { min = 1, read = oneLine } = {}) => (v, at) => {
  if (typeof v !== "string") throw badInput(at, "must be text.");
  const out = read(v);
  if (out.length < min) throw badInput(at, "must not be empty.");
  if (out.length > max) throw badInput(at, `must be ${max} characters or fewer, this has ${out.length}.`);
  return out;
};
const memo = text(MEMO, { min: 0, read: lines });
const id = (v, at) => { if (typeof v !== "string" || !ID.test(v)) throw badInput(at, "is not an id. Use the ids from the answers."); return v; };
const flag = (v, at) => { if (typeof v !== "boolean") throw badInput(at, "must be true or false."); return v; };
const one = (...choices) => (v, at) => { if (!choices.includes(v)) throw badInput(at, `must be one of ${choices.join(", ")}.`); return v; };
const date = (v, at) => {
  if (typeof v !== "string" || !readDay(v)) throw badInput(at, `must be a real date as YYYY-MM-DD, ${MIN_YEAR} to ${MAX_YEAR}.`);
  return v;
};
const time = (v, at) => { if (typeof v !== "string" || readTime(v) === null) throw badInput(at, "must be a time as HH:MM, 00:00 to 23:59."); return v; };
const color = (v, at) => { if (typeof v !== "string" || !/^#[0-9a-fA-F]{6}$/.test(v)) throw badInput(at, "must be a color as #rrggbb."); return v.toLowerCase(); };
const count = (min, max) => (v, at) => { if (!Number.isInteger(v) || v < min || v > max) throw badInput(at, `must be a whole number from ${min} to ${max}.`); return v; };
const cursor = (v, at) => { if (typeof v !== "string" || !/^[A-Za-z0-9_.-]{1,500}$/.test(v)) throw badInput(at, "is not a next_cursor."); return v; };
const orNull = (check) => (v, at) => (v === null ? null : check(v, at));
const list = (check, max, min = 1) => (v, at) => {
  if (!Array.isArray(v) || v.length < min || v.length > max) throw badInput(at, `must be a list of ${min} to ${max}.`);
  return v.map((item, i) => check(item, `${at}[${i}]`));
};
// Twice in one call could finish two rounds of a repeating task, or set two titles.
const once = (check, key = (v) => v) => (v, at) => {
  const out = check(v, at), seen = new Set();
  out.forEach((item, i) => { if (seen.has(key(item))) throw badInput(`${at}[${i}]`, "is in the list twice."); seen.add(key(item)); });
  return out;
};
const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
// An object with exactly these fields; `rule` checks the fields against each other.
const shape = (fields, need = [], rule = null) => (v, at) => {
  const name = (key) => (at ? `${at}.${key}` : key);
  if (!plain(v)) throw badInput(at || "input", "must be an object.");
  for (const key of Object.keys(v)) if (!Object.hasOwn(fields, key)) throw badInput(name(oneLine(key).slice(0, 40)), "is not a field of this tool.");
  for (const key of need) if (v[key] === undefined) throw badInput(name(key), "is required.");
  const out = {};
  for (const key of Object.keys(fields)) if (v[key] !== undefined) out[key] = fields[key](v[key], name(key));
  rule?.(out, name);
  return out;
};

const REPEAT = one("day", "week", "month", "year"), REMIND = one("default", "on", "off");
const needs = (v, name, key, other) => { if (v[key] && !v[other]) throw badInput(name(key), `needs a ${other}.`); };
const newTask = shape({
  title: text(TITLE), memo, due_date: date, due_time: time, start_date: date, start_time: time, repeat: REPEAT, remind: REMIND,
  important: flag, category_ids: once(list(id, CATEGORIES, 0)), subtasks: list(text(TITLE), SUBTASKS, 0),
}, ["title"], (v, name) => {
  for (const key of ["due_time", "start_date", "repeat"]) needs(v, name, key, "due_date");
  needs(v, name, "start_time", "start_date");
});
const editedTask = shape({
  task_id: id, title: text(TITLE), memo, append_memo: memo, due_date: orNull(date), due_time: orNull(time), start_date: orNull(date),
  start_time: orNull(time), repeat: orNull(REPEAT), remind: REMIND, important: flag,
  add_category_ids: once(list(id, CATEGORIES, 0)), remove_category_ids: once(list(id, CATEGORIES, 0)),
}, ["task_id"], (v, name) => {
  if (Object.keys(v).length < 2) throw badInput(name("task_id"), "comes with nothing to change.");
  if (v.memo !== undefined && v.append_memo !== undefined) throw badInput(name("append_memo"), "cannot be used together with memo.");
  // Without a due there is no time, start or repeat; the app clears them with it.
  if (v.due_date === null) for (const key of ["due_time", "start_date", "start_time", "repeat"]) if (v[key]) throw badInput(name(key), "needs a due_date, and this clears it.");
  if (v.start_date === null && v.start_time) throw badInput(name("start_time"), "needs a start_date, and this clears it.");
  for (const cid of v.add_category_ids ?? []) if (v.remove_category_ids?.includes(cid)) throw badInput(name("add_category_ids"), "has a category that is also in remove_category_ids.");
});
const span = (v, name, from, to) => { if (v[from] && v[to] && v[from] > v[to]) throw badInput(name(to), `is before ${from}.`); };

// permission: what the connection must be allowed (allow). Reading and asking change nothing.
const READ = ["read"], ADD = ["write"], EDIT = ["read", "write"], DELETE = ["read", "delete"];
const TOOLS = {
  list_tasks: { needs: READ, input: shape({
    view: one("all", "today", "overdue", "next_7_days", "important", "no_date"), status: one("open", "done", "any"), category_id: id,
    query: text(QUERY, { min: 0 }), due_from: date, due_to: date, done_from: date, done_to: date, limit: count(1, PAGE_MAX), cursor,
  }, [], (v, name) => {
    span(v, name, "due_from", "due_to");
    span(v, name, "done_from", "done_to");
    if (v.status === "open" && (v.done_from || v.done_to)) throw badInput(name("status"), "must be done or any when done_from or done_to is used.");
  }) },
  get_task: { needs: READ, input: shape({ task_id: id }, ["task_id"]) },
  list_categories: { needs: READ, input: shape({}) },
  request_secret_access: { needs: READ, input: shape({ reason: text(REASON, { min: 0 }) }) },
  list_changes: { needs: READ, input: shape({ limit: count(1, CHANGES_MAX), cursor }) },
  create_tasks: { needs: ADD, input: shape({ tasks: list(newTask, TASKS) }, ["tasks"]) },
  update_tasks: { needs: EDIT, input: shape({ tasks: once(list(editedTask, TASKS), (t) => t.task_id) }, ["tasks"]) },
  complete_tasks: { needs: EDIT, input: shape({
    tasks: once(list(shape({ task_id: id, expected_due_date: date }, ["task_id"]), TASKS), (t) => t.task_id), done: flag,
  }, ["tasks"]) },
  update_subtasks: { needs: EDIT, input: shape({
    task_id: id, add: list(text(TITLE), SUBTASKS, 0),
    change: once(list(shape({ subtask_id: id, title: text(TITLE), done: flag }, ["subtask_id"], (v, name) => {
      if (Object.keys(v).length < 2) throw badInput(name("subtask_id"), "comes with nothing to change.");
    }), SUBTASKS, 0), (s) => s.subtask_id),
    order: once(list(id, ORDER, 0)),
  }, ["task_id"], (v, name) => { if (!v.add?.length && !v.change?.length && !v.order?.length) throw badInput(name("add"), "or change or order is required."); }) },
  create_category: { needs: ADD, input: shape({ name: text(NAME), color }, ["name"]) },
  update_category: { needs: EDIT, input: shape({ category_id: id, name: text(NAME), color }, ["category_id"], (v, name) => {
    if (Object.keys(v).length < 2) throw badInput(name("name"), "or color is required.");
  }) },
  reorder_categories: { needs: EDIT, input: shape({ category_ids: once(list(id, ORDER)) }, ["category_ids"]) },
  undo_change: { needs: EDIT, input: shape({ change_id: id }, ["change_id"]) },
  delete_tasks: { needs: DELETE, input: shape({ task_ids: once(list(id, TASKS)) }, ["task_ids"]) },
  delete_subtasks: { needs: DELETE, input: shape({ task_id: id, subtask_ids: once(list(id, SUBTASKS)) }, ["task_id", "subtask_ids"]) },
  delete_category: { needs: DELETE, input: shape({ category_id: id }, ["category_id"]) },
};
const toolOf = (name) => { if (!Object.hasOwn(TOOLS, name)) throw fail("unknown_tool", "Thread has no such tool."); return TOOLS[name]; };

// The characters of every text in a call, field names too; stops counting once it is too many.
function characters(value, depth = 0) {
  if (typeof value === "string") return value.length;
  if (!value || typeof value !== "object") return 0;
  if (depth > 6) return Infinity;
  let n = 0;
  for (const key of Object.keys(value)) {
    n += (Array.isArray(value) ? 0 : key.length) + characters(value[key], depth + 1);
    if (n > TOTAL) return n;
  }
  return n;
}
// A call's arguments, checked and cleaned; throws what refusal() answers.
function check(name, args) {
  const tool = toolOf(name), input = args ?? {};
  if (characters(input) > TOTAL) throw badInput("input", `one call may have ${TOTAL} characters in all. Send fewer at a time.`);
  return tool.input(input, "");
}

module.exports = { ORDER, TOOLS, check, toolOf, PAGE, CHANGES, MEMO };
