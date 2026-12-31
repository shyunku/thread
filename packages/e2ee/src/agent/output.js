// What the read tools answer. Fields are picked one by one, in one order, so a field a newer app
// adds to a row (or a photo key) never goes out by itself. Empty ones are left out.
const { rowPhotos } = require("../model/photos");
const { oneLine, lines, cut, fold, utf8Length } = require("./text");
const { parts, taskStart, dayStart, addDays, dayDifference, dateText, timeText, weekday, readDay } = require("./dates");
const { PLACE, badInput, notFound } = require("./errors");
const { isSecret, byAge } = require("./view");
const { PAGE } = require("./input");

// An answer has to fit one message of the helper (256 KB), Korean at three bytes a character.
const LINE = 200, MEMO_OUT = 40000, SUBTASK_OUT = 300, SUBTASK_BYTES = 80 * 1024;

function when(side, ms) {
  if (!ms) return {};
  const { date, time } = parts(side, ms);
  return { [side + "_date"]: date, ...(time ? { [side + "_time"]: time } : {}) };
}
// One choice for both alerts of a task: "mixed" when the user set the start and the end apart.
function remindOf(f) {
  const choice = (v) => (v === "on" || v === "off" ? v : "default"), end = choice(f.alert_end);
  return taskStart(f) === null || choice(f.alert_start) === end ? end : "mixed";
}
// The user's clock, for "today" and "an hour ago".
const clock = (now) => ({ today: dateText(now), weekday: weekday(now), time: timeText(now), time_zone: zone() });
const REPEATS = ["day", "week", "month", "year"];
function fieldsOf(view, row, title) {
  const f = row.fields, remind = remindOf(f), categories = view.categoriesOf(row.entityId).map((c) => c.entityId);
  return {
    task_id: row.entityId,
    title,
    ...when("due", f.due_date),
    ...when("start", taskStart(f)),
    ...(f.due_date && REPEATS.includes(f.repeat_period) ? { repeat: f.repeat_period } : {}),
    ...(remind !== "default" ? { remind } : {}),
    ...(f.important === true ? { important: true } : {}),
    ...(f.done ? { done: true, ...(f.done_at ? { done_at: `${dateText(f.done_at)} ${timeText(f.done_at)}` } : {}) } : {}),
    ...(categories.length ? { category_ids: categories } : {}),
  };
}
// The short line of a list: no memo, only that there is one.
function line(view, row) {
  const subtasks = view.subtasks.get(row.entityId) ?? [], f = row.fields;
  return {
    ...fieldsOf(view, row, cut(oneLine(f.title), LINE)),
    ...(subtasks.length ? { subtasks: `${subtasks.filter((s) => s.fields.done).length}/${subtasks.length}` } : {}),
    ...(lines(f.memo) ? { memo: true } : {}),
  };
}
const subtaskOf = (row) => ({ subtask_id: row.entityId, title: oneLine(row.fields.title), ...(row.fields.done ? { done: true } : {}) });
// A task's subtasks in the user's order, as many as fit, and how many did not.
function subtasksOut(view, tid) {
  const all = view.subtasksOf(tid), out = [];
  let room = SUBTASK_BYTES;
  for (const row of all.slice(0, SUBTASK_OUT)) {
    const item = subtaskOf(row);
    room -= utf8Length(JSON.stringify(item)) + 1;
    if (room < 0) break;
    out.push(item);
  }
  return { ...(all.length ? { subtasks: out } : {}), ...(all.length > out.length ? { subtasks_left_out: all.length - out.length } : {}) };
}
const categoryOf = (row) => ({
  category_id: row.entityId, name: oneLine(row.fields.title),
  ...(/^#[0-9a-f]{6}$/i.test(row.fields.color ?? "") ? { color: row.fields.color.toLowerCase() } : {}),
  // Shown only to a connection the user allowed: it may use the category but not change it.
  ...(isSecret(row) ? { secret: true } : {}),
});

// The lists of the app's side bar (apps/desktop menuFilters.js inMenu, isOverdue). today has every
// running period, the app's default; its view option 진행 중인 할 일 (#122) is not known here.
const IN_VIEW = {
  all: () => true,
  today: (f, now) => !!f.due_date && (dayDifference(f.due_date, now) <= 0 ||
    (!f.done && taskStart(f) !== null && dayDifference(taskStart(f), now) <= 0 && f.due_date >= now)),
  overdue: (f, now) => !f.done && !!f.due_date && f.due_date < now,
  // An open period that has not started counts by its start (#122).
  next_7_days: (f, now) => !!f.due_date && dayDifference(!f.done && taskStart(f) > now ? taskStart(f) : f.due_date, now) < 7,
  important: (f) => f.important === true,
  no_date: (f) => !f.due_date,
};
const inDays = (ms, from, to) =>
  (!from && !to) || (!!ms && (!from || ms >= dayStart(readDay(from)).getTime()) && (!to || ms < addDays(readDay(to), 1).getTime()));

// The place of a task in a list: open ones by due (none last), done ones by the latest first; then
// the oldest.
const NO_DUE = 9e15;
const placeOf = ({ entityId, fields: f }) => [f.done ? 1 : 0, (f.done ? -f.done_at : f.due_date || NO_DUE) || 0, f.created_at || 0, entityId];
function comparePlaces(a, b) {
  const i = a.findIndex((v, n) => v !== b[n]);
  return i < 0 ? 0 : a[i] < b[i] ? -1 : 1;
}
// A next_cursor holds the place of the last line this connection was given and which filters it was
// for. All of it is about that one task, which it has seen, so it tells nothing of any other. Lines go
// on with the first task that comes after that place now: the AI app may have moved, finished or
// deleted every task of a page before it asks for the next one, and none may be skipped then.
function filterMark(filters) {
  let h = 2166136261;
  for (const c of JSON.stringify(filters)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return (h >>> 0).toString(36);
}
function pageStart(cursor, mark, found) {
  if (cursor === undefined) return 0;
  const m = /^([01])\.(-?\d{1,16})\.(\d{1,16})\.([0-9a-z]+)\.([A-Za-z0-9_-]+)$/.exec(cursor);
  if (!m || m[4] !== mark) throw badInput("cursor", "does not belong to these filters. Start again without it.");
  const last = [+m[1], +m[2], +m[3], m[5]], at = found.findIndex((row) => comparePlaces(placeOf(row), last) > 0);
  return at < 0 ? found.length : at;
}
function cursorAfter(row, mark) {
  const [done, day, made, id] = placeOf(row);
  return [done, day, made, mark, id].join(".");
}

function zone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; } }

function listTasks(view, input, now) {
  const { limit = PAGE, cursor, ...filters } = input;
  const { view: menu = "all", category_id: cid, query = "", due_from, due_to, done_from, done_to } = input;
  const status = input.status ?? (done_from || done_to ? "done" : "open"), words = fold(query).split(/\s+/).filter(Boolean);
  if (cid !== undefined && !view.categories.has(cid)) throw notFound("category", "category_id");
  // Every word somewhere in the task: "milk eggs" is meant for one that says "eggs and milk".
  const says = (tid, f) => {
    const texts = [f.title, f.memo, ...(view.subtasks.get(tid) ?? []).map((s) => s.fields.title)].map(fold);
    return words.every((word) => texts.some((text) => text.includes(word)));
  };
  const found = [...view.tasks.values()].filter(({ entityId: tid, fields: f }) =>
    (status === "any" || !!f.done === (status === "done")) &&
    IN_VIEW[menu](f, now) && inDays(f.due_date, due_from, due_to) &&
    ((!done_from && !done_to) || (!!f.done && inDays(f.done_at, done_from, done_to))) &&
    (cid === undefined || !!view.find("taskCategory", cid, tid)) &&
    (!words.length || says(tid, f)));
  found.sort((a, b) => comparePlaces(placeOf(a), placeOf(b)));
  const mark = filterMark(filters), start = pageStart(cursor, mark, found), page = found.slice(start, start + limit);
  const used = new Set(page.flatMap((row) => view.categoriesOf(row.entityId))), next = start + page.length;
  return {
    reply: {
      ...clock(now), total: found.length,
      tasks: page.map((row) => line(view, row)),
      ...(used.size ? { categories: Object.fromEntries([...used].sort(byAge).map((c) => [c.entityId, cut(oneLine(c.fields.title), LINE)])) } : {}),
      ...(next < found.length && page.length ? { next_cursor: cursorAfter(page[page.length - 1], mark) } : {}),
    },
    seen: { tasks: page.map((row) => row.entityId), memos: [] },
  };
}

function getTask(view, { task_id: tid }) {
  const row = view.tasks.get(tid);
  if (!row) throw notFound("task", "task_id");
  const f = row.fields, memo = lines(f.memo), photos = rowPhotos(f).length;
  return {
    reply: {
      ...fieldsOf(view, row, oneLine(f.title)),
      ...(memo ? { memo: cut(memo, MEMO_OUT) } : {}),
      // Longer than this only from an older version. Nobody may replace what was not shown (change.js).
      ...(memo.length > MEMO_OUT ? { memo_cut: "The memo is longer than this. Only the user can edit it, in Thread." } : {}),
      ...subtasksOut(view, tid),
      ...(photos ? { photos } : {}),
    },
    seen: { tasks: [tid], memos: memo ? [tid] : [] },
  };
}

function listCategories(view) {
  const open = (cid) => (view.uses.get(cid) ?? []).filter((r) => !view.tasks.get(r.parentId).fields.done).length;
  return {
    reply: { categories: view.inOrder().map((row) => ({ ...categoryOf(row), open_tasks: open(row.entityId) })) },
    seen: { tasks: [], memos: [] },
  };
}

// Always the same words, whether there is a secret category, what the user chose or whether they were asked.
const requestSecret = () => ({
  reply: { message: `Thread asked the user, unless they answered or closed an earlier request not long ago or turned requests off; this answer does not tell which, nor what they chose. Read the lists again now: what they allowed is in them. If what you need is not there, tell the user: Thread may still be asking them at the bottom right of the screen, and they can allow a category themselves in ${PLACE}. Do not repeat the request on your own.` },
  seen: { tasks: [], memos: [] },
});

const READS = { list_tasks: listTasks, get_task: getTask, list_categories: listCategories, request_secret_access: requestSecret };
module.exports = { READS, MEMO_OUT, LINE, line, subtasksOut, categoryOf, when, clock };
