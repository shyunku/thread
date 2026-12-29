// The tools that change something, as steps of the shared model on a row map: all of them or none.
// Permission, grants and what is secret are checked here, on the rows given, so the caller runs
// this inside the transaction that stores the result (index.js).
const { v4 } = require("../uuid");
const { command, expand } = require("../model/entities");
const { optimistic, identity } = require("../model/optimistic");
const { completeRecurring, occurrenceID } = require("../recurrence");
const { toolOf, MEMO, ORDER } = require("./input");
const { indexRows, visible, isSecret } = require("./view");
const { READS, MEMO_OUT, line, subtasksOut, categoryOf } = require("./output");
const { lines } = require("./text");
const { schedule, dateText, taskStart } = require("./dates");
const { record, nextSeq, bytesUsed, current, standing, entriesOf, HISTORY_BYTES } = require("./record");
const { Lists, arrange } = require("./order");
const { Names, decide, states, perform } = require("./undo");
const { viewFor, planFor, listChanges } = require("./history");
const { PLACE, fail, badInput, notFound, userOnly } = require("./errors");

const reads = (tool) => tool === "list_changes" || Object.hasOwn(READS, tool);

// The palette of the app's side bar (apps/desktop utils/categoryColors.js).
const PALETTE = ["#6294ff", "#4fc3d9", "#44c98b", "#9ccc65", "#f2c14e", "#ff9f5a", "#f0838b", "#f06292", "#e57ad6", "#b58cff", "#8a93a3"];
// The most items of an undo that are listed: a category can have been on every task.
const ITEMS = 100;
const WORDS = { read: "reading tasks", write: "adding and editing", delete: "deleting" };

// Throws unless the user turned on everything this tool needs. Without reading, only adding is
// possible: an edit needs to know what is there, and its answer would tell.
const missing = (tool, connection) => toolOf(tool).needs.filter((right) => connection?.[right] !== true);
function allow(tool, connection) {
  const lacks = missing(tool, connection);
  if (lacks.length) throw fail("not_allowed", `The user has not allowed ${lacks.map((right) => WORDS[right]).join(" and ")} for this connection. They can turn it on in ${PLACE}, and it works at once. Nothing was changed.`);
}

// The next colour no category uses, of those this connection sees: skipping one would tell of a
// category it does not.
function freeColor(view) {
  const used = new Set([...view.categories.values()].map((c) => String(c.fields.color ?? "").toLowerCase()));
  return PALETTE.find((color) => !used.has(color)) ?? PALETTE[0];
}
const alerts = (remind) => (remind === "default" ? null : remind);

// A new order names every row of its list once, so that nobody has to guess where the others go.
function wholeOrder(type, ids, rows, at, source) {
  const there = new Set(rows.map((row) => row.entityId)), named = new Set(ids);
  ids.forEach((id, i) => { if (!there.has(id)) throw notFound(type, `${at}[${i}]`); });
  const missing = [...there].filter((id) => !named.has(id));
  if (missing.length) throw badInput(at, `must name every ${type} of ${source} once, in the new order. Missing: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? ` and ${missing.length - 10} more` : ""}.`);
}

// Each gets { input, seen, all, now, id, step } and returns the answer from the view after it.
const CHANGES = {
  create_tasks({ input, seen, now, id, step }) {
    const made = input.tasks.map((t, i) => {
      const at = `tasks[${i}]`, tid = id(), { due, start } = schedule({}, t, at);
      t.category_ids?.forEach((cid, k) => { if (!seen.categories.has(cid)) throw notFound("category", `${at}.category_ids[${k}]`); });
      const remind = t.remind && alerts(t.remind);
      step("task/addTask", [{
        // Increasing times keep their order, as in the app's own copies (entities.js duplicateTask).
        tid, title: t.title, memo: t.memo ?? "", categories: t.category_ids ?? [], created_at: now + i,
        ...(due ? { due_date: due } : {}), ...(start ? { start_offset: due - start } : {}),
        ...(t.repeat ? { repeat_period: t.repeat, repeat_start_at: due } : {}),
        ...(remind ? { alert_end: remind, ...(start ? { alert_start: remind } : {}) } : {}), ...(t.important ? { important: true } : {}),
      }]);
      t.subtasks?.forEach((title, k) => step("task/createSubtask", [{ sid: id(), title, created_at: now + k }, tid]));
      return tid;
    });
    return (after) => ({ tasks: made.map((tid) => line(after, after.tasks.get(tid))) });
  },
  update_tasks({ input, seen, step }) {
    input.tasks.forEach((t, i) => {
      const at = `tasks[${i}]`, tid = t.task_id, f = seen.tasks.get(tid).fields, has = (key) => t[key] !== undefined;
      if (has("title")) step("task/updateTaskTitle", [tid, t.title]);
      if (has("memo")) {
        if (lines(f.memo).length > MEMO_OUT) throw userOnly(`${at}.memo: this memo is longer than get_task shows.`);
        step("task/updateTaskMemo", [tid, t.memo]);
      }
      if (t.append_memo) {
        const old = f.memo ?? "", memo = old.trim() ? `${old.replace(/\n+$/, "")}\n${t.append_memo}` : t.append_memo;
        if (memo.length > MEMO) throw badInput(`${at}.append_memo`, `the memo would have ${memo.length} characters, ${MEMO} is the most.`);
        step("task/updateTaskMemo", [tid, memo]);
      }
      if (has("due_date") || has("due_time") || has("start_date") || has("start_time")) {
        const old = { due: f.due_date || 0, start: taskStart(f) ?? 0 }, next = schedule(old, t, at);
        if (next.due !== old.due || next.start !== old.start)
          if (old.start || next.start) step("task/updateTaskPeriod", [tid, next]);
          else step("task/updateTaskDueDate", [tid, next.due]);
        if (t.repeat && !next.due) throw badInput(`${at}.repeat`, "needs a due_date, the task has none.");
      } else if (t.repeat && !f.due_date) throw badInput(`${at}.repeat`, "needs a due_date, the task has none.");
      if (has("repeat") && (t.repeat ?? "") !== (f.repeat_period ?? "")) step("task/updateTaskRepeatPeriod", [tid, t.repeat ?? ""]);
      if (has("important") && t.important !== (f.important === true)) step("task/updateTaskImportant", [tid, t.important]);
      if (has("remind")) for (const side of ["end", "start"]) {
        // The start's own choice only matters with a start, and stays unset without one.
        const period = side === "end" || step.row(tid).start_offset || f.alert_start;
        if (period && (f["alert_" + side] ?? null) !== alerts(t.remind)) step("task/updateTaskAlert", [tid, side, alerts(t.remind)]);
      }
      t.add_category_ids?.forEach((cid, k) => {
        if (!seen.categories.has(cid)) throw notFound("category", `${at}.add_category_ids[${k}]`);
        if (!seen.find("taskCategory", cid, tid)) step("task/addTaskCategory", [tid, cid]);
      });
      t.remove_category_ids?.forEach((cid, k) => {
        const category = seen.categories.get(cid);
        if (!category) throw notFound("category", `${at}.remove_category_ids[${k}]`);
        // It would put a secret task on the screen.
        if (isSecret(category)) throw userOnly(`${at}.remove_category_ids[${k}] is a secret category.`);
        if (seen.find("taskCategory", cid, tid)) step("task/deleteTaskCategory", [tid, cid]);
      });
    });
    return (after) => ({ tasks: input.tasks.map((t) => line(after, after.tasks.get(t.task_id))) });
  },
  complete_tasks({ input, seen, now, step }) {
    const done = input.done !== false, rounds = new Set();
    input.tasks.forEach((t, i) => {
      const at = `tasks[${i}]`, f = seen.tasks.get(t.task_id).fields, due = f.due_date ? dateText(f.due_date) : null;
      if (t.expected_due_date !== undefined && t.expected_due_date !== due)
        throw fail("changed_since", `${at}: ${due ? `its due date is ${due} now` : "it has no due date now"}, not ${t.expected_due_date}. Read it again before you go on. Nothing was changed.`);
      if (!!f.done === done) return;
      if (done && f.repeat_period && f.due_date) {
        // Without it a second try, or an old list, would finish the next round too.
        if (t.expected_due_date === undefined) throw badInput(`${at}.expected_due_date`, "is required, this task repeats.");
        rounds.add(t.task_id);
      }
      step("task/updateTaskDone", [t.task_id, done, now]);
    });
    return (after) => ({ tasks: input.tasks.map((t) => ({ ...line(after, after.tasks.get(t.task_id)), ...(rounds.has(t.task_id) ? { round_done: true } : {}) })) });
  },
  update_subtasks({ input, seen, now, id, step }) {
    const tid = input.task_id;
    input.change?.forEach((s, i) => {
      const row = seen.find("subtask", s.subtask_id, tid);
      if (!row) throw notFound("subtask", `change[${i}].subtask_id`);
      if (s.title !== undefined) step("task/updateSubtaskTitle", [tid, s.subtask_id, s.title]);
      if (s.done !== undefined && s.done !== !!row.fields.done) step("task/updateSubtaskDone", [tid, s.subtask_id, s.done, now]);
    });
    if (input.order?.length) {
      if (subtasksOut(seen, tid).subtasks_left_out) throw userOnly("order: this task has more subtasks than get_task shows.");
      wholeOrder("subtask", input.order, seen.subtasksOf(tid), "order", "get_task");
      step.arrange(input.order, tid);
    }
    input.add?.forEach((title, k) => step("task/createSubtask", [{ sid: id(), title, created_at: now + k }, tid]));
    return (after) => ({ task_id: tid, ...subtasksOut(after, tid) });
  },
  create_category({ input, seen, id, step }) {
    const cid = id();
    step("category/createCategory", [{ cid, title: input.name, color: input.color ?? freeColor(seen) }]);
    return (after) => ({ category: categoryOf(after.categories.get(cid)) });
  },
  update_category({ input, step }) {
    const cid = input.category_id;
    if (input.name !== undefined) step("category/updateCategoryTitle", [cid, input.name]);
    if (input.color !== undefined) step("category/updateCategoryColor", [cid, input.color]);
    return (after) => ({ category: categoryOf(after.categories.get(cid)) });
  },
  // Categories it cannot see keep their places, and nothing is said of them.
  reorder_categories({ input, seen, step }) {
    if (seen.categories.size > ORDER) throw userOnly("category_ids: there are more categories than one call can order.");
    wholeOrder("category", input.category_ids, seen.inOrder(), "category_ids", "list_categories");
    step.arrange(input.category_ids);
    return (after) => ({ categories: after.inOrder().map(categoryOf) });
  },
  delete_tasks({ input, step }) {
    for (const tid of input.task_ids) step("task/deleteTask", [tid]);
    return () => ({ deleted: input.task_ids.length });
  },
  delete_subtasks({ input, seen, step }) {
    input.subtask_ids.forEach((sid, i) => { if (!seen.find("subtask", sid, input.task_id)) throw notFound("subtask", `subtask_ids[${i}]`); });
    for (const sid of input.subtask_ids) step("task/deleteSubtask", [input.task_id, sid]);
    return () => ({ deleted: input.subtask_ids.length });
  },
  // Its tasks stay. It also goes off tasks this connection cannot see: refusing would tell of
  // them, so only the user is told (activity.js).
  delete_category({ input, seen, rows, step }) {
    const cid = input.category_id, tasks = (seen.uses.get(cid) ?? []).length;
    for (const [topic, args] of expand("category/deleteCategoryInUse", [cid], { rows: [...rows.values()] })) step(topic, args);
    return () => ({ deleted: 1, tasks_that_had_it: tasks });
  },
};
// The tasks and the category a call names must be there for this connection, before anything else
// of the data is looked at. All tasks that are not are named at once.
function known(tool, input, seen) {
  const asked = input.task_ids ? input.task_ids.map((tid, i) => [tid, `task_ids[${i}]`])
    : input.tasks && tool !== "create_tasks" ? input.tasks.map((t, i) => [t.task_id, `tasks[${i}].task_id`])
    : input.task_id ? [[input.task_id, "task_id"]] : [];
  const missing = asked.filter(([tid]) => !seen.tasks.has(tid));
  if (missing.length) throw notFound("task", missing.map(([, at]) => at).join(", "));
  if (input.category_id === undefined) return;
  const category = seen.categories.get(input.category_id);
  if (!category) throw notFound("category", "category_id");
  if (isSecret(category)) throw userOnly("This is a secret category.");
}

// ctx: see index.js. Returns { reply, rows, record }: record is null (and rows are the same map)
// when nothing changed, else the record to store. Throws what refusal() answers.
function change(tool, input, ctx) {
  allow(tool, ctx.connection);
  if (reads(tool)) throw fail("unknown_tool", "This tool changes nothing.");
  if (tool === "undo_change") return undoForAgent(input.change_id, ctx);
  const { rows, connection, now, accountId, newId = v4 } = ctx, history = ctx.history ?? [];
  const all = indexRows(rows), seen = visible(all, connection.grants), next = new Map(rows), rounds = [];
  known(tool, input, seen);
  const step = (topic, args) => {
    const m = command(topic, args, { get rows() { return [...next.values()]; } });
    if (m.operation !== "completeRecurringTask") return optimistic(next, { ...m, localTime: now });
    // It fills in a missing repeat anchor on the row it is given; ours are shared with the lists.
    const key = identity(m), task = JSON.parse(JSON.stringify(next.get(key))), f = task.fields;
    const copy = occurrenceID(accountId, m.entityId, f.recurrence_generation, "task", f.due_date), there = next.has(identity({ entityType: "task", entityId: copy }));
    next.set(key, task);
    completeRecurring(next, m, accountId, now);
    if (!there) rounds.push([m.entityId, copy]);
  };
  step.arrange = (ids, tid) => arrange(next, ids, tid, now);
  step.row = (tid) => next.get(identity({ entityType: "task", entityId: tid })).fields;
  const answer = CHANGES[tool]({ input, seen, all, rows, now, id: newId, step });
  const done = record(rows, next, {
    id: newId(), seq: nextSeq(history), at: now, by: { id: connection.id, name: connection.name ?? "" }, tool, ...(ctx.request ? { request: ctx.request } : {}), ...(rounds.length ? { rounds } : {}),
  }, (part) => part.type === "task" && all.tasks.has(part.id) && !seen.tasks.has(part.id), (cid) => seen.categories.has(cid));
  const after = done ? visible(indexRows(next), connection.grants) : seen;
  if (!done) return { reply: { change_id: null, message: "Nothing to change, it is like that already.", ...answer(after) }, rows, record: null };
  // Old records are not pushed out for new ones: they are what an undo needs.
  if (bytesUsed(current(history, now), connection.id) + done.bytes > HISTORY_BYTES) throw fail("history_full", `Thread's record of this connection's changes is full, so it cannot keep an undo for this. The user can clear it in ${PLACE}. Nothing was changed.`);
  return { reply: { change_id: done.id, ...answer(after) }, rows: next, record: done };
}

/* ------------------------------ Undo ------------------------------ */
// What came of an undo, one item per task or category: [{ type, id, result, why? }].
// result: "back", "part" (some of it) or "kept"; why: "changed", "done" or "gone" since. id is the
// row's id now. The finished copy of a repeating task is an item only when it was kept for itself,
// not when it stays because its task has moved on.
function resultOf(change, { acts, left }, idOf) {
  const did = new Set(acts.map((a) => a.e)), why = new Map(left.filter((l) => !l.round).map((l) => [l.e, l.why]));
  return change.parts.flatMap((part) => {
    const back = part.rows.some((e) => did.has(e)), kept = part.rows.filter((e) => why.has(e)).map((e) => why.get(e));
    if (!back && !kept.length) return [];
    if (!kept.length && change.tool === "complete_tasks" && part.rows.some((e) => e.type === "task" && e.kind === "created")) return [];
    const reason = ["gone", "done", "changed"].find((w) => kept.includes(w));
    return [{ type: part.type, id: idOf(part), result: !reason ? "back" : back ? "part" : "kept", ...(reason ? { why: reason } : {}) }];
  });
}
const doUndo = (acts, change, ctx, names, lists) => perform(ctx.rows, acts, names, { now: ctx.now, newId: ctx.newId ?? v4, since: change.at, lists });

// Tasks an undo would bring out of secrecy: secret before (or when they were deleted), not after.
function revealed(change, before, after, names) {
  const secret = (index, tid) => index.categoriesOf(tid).some(isSecret), out = new Set();
  for (const tid of before.tasks.keys()) if (after.tasks.has(tid) && secret(before, tid) && !secret(after, tid)) out.add(tid);
  for (const part of change.parts) if (part.type === "task" && part.secret.length && part.rows.some((e) => e.type === "task" && e.kind === "deleted")) {
    const tid = names.now(part.id);
    if (!before.tasks.has(tid) && after.tasks.has(tid) && !secret(after, tid)) out.add(tid);
  }
  return [...out];
}

// The user takes a change back in Thread: everything it recorded, whoever may see it. Returns
// { rows, record, result }; throws codes for the window: CHANGE_NOT_FOUND, CHANGE_UNDONE,
// CHANGE_LOCKED (with .first, the records to undo before it), CHANGE_FINISHED, or CHANGE_REVEALS
// (with .count) when secret tasks would become ordinary ones: ask, then call it with ctx.reveal.
function undo(changeId, ctx) {
  const history = current(ctx.history, ctx.now), whole = history.find((c) => c.id === changeId);
  if (!whole) throw Error("CHANGE_NOT_FOUND");
  const change = standing(whole), all = history.map(standing), names = new Names(history), index = indexRows(ctx.rows), lists = new Lists(names, { history: all, index }), { state, first } = states(all, index, names, lists).get(changeId);
  if (state === "locked") throw Object.assign(Error("CHANGE_LOCKED"), { first: first.map((c) => c.id) });
  if (state !== "open") throw Error(state === "undone" ? "CHANGE_UNDONE" : "CHANGE_FINISHED");
  const plan = decide(index, change, names, lists), done = doUndo(plan.acts, change, ctx, names, lists), result = resultOf(change, plan, (part) => done.names.now(part.id));
  const bare = ctx.reveal === true ? [] : revealed(change, index, indexRows(done.rows), done.names);
  if (bare.length) throw Object.assign(Error("CHANGE_REVEALS"), { count: bare.length });
  // Its AI app may have taken back the rest already.
  const was = whole.undone ?? { alias: [], result: [] };
  return { rows: done.rows, record: { ...whole, undone: { at: ctx.now, seq: nextSeq(history) - 1, by: null, alias: [...was.alias, ...done.alias], result: [...was.result, ...result] } }, result };
}

// The same for the AI app that made the change. Everything it is told is worked out from the rows
// and records it may see, as if the rest did not exist (history.js).
function undoForAgent(changeId, ctx) {
  const { connection, now } = ctx, view = viewFor(ctx), { history, names, all, seen, mayKnow, shown, lists } = view;
  const change = shown.find((c) => c.id === changeId && c.by.id === connection.id);
  if (!change) throw fail("not_found", "There is no such change of this connection from the last 14 days. Nothing was changed.");
  const plan = planFor(change, states(shown, seen, names, lists).get(changeId), view, connection), { restored } = plan;
  // Tasks this connection cannot see get a category back, or lose one it made, without a word:
  // leaving them out would show in its next list. The user is told (activity.js).
  const real = history.find((c) => c.id === changeId), unseen = (tid) => all.tasks.has(tid) && !seen.tasks.has(tid);
  const quiet = new Set(entriesOf(real, "deleted").filter((e) => e.type === "taskCategory" && restored.has("category:" + e.id) && unseen(names.now(e.parent))));
  const off = plan.acts.filter(({ e, act }) => act === "remove" && e.type === "category").flatMap(({ e }) => all.uses.get(names.now(e.id)) ?? [])
    .filter((r) => unseen(r.parentId)).map((r) => ({ type: "taskCategory", id: r.entityId, parent: r.parentId }));
  const acts = [...plan.acts, ...[...quiet].map((e) => ({ e, act: "restore" })), ...off.map((e) => ({ e, act: "remove" }))];
  const done = doUndo(acts, change, ctx, names, lists), idNow = (part) => done.names.now(part.id), after = indexRows(done.rows), then = visible(after, connection.grants);
  // The rest of the record, for the user: what this connection could not see still stands, as far as
  // it can be taken back, and is no part of the result.
  const did = new Set(acts.map(({ e }) => e)), map = (index, type) => (type === "task" ? index.tasks : index.categories);
  const blind = real.parts.filter((part) => !part.rows.some((e) => did.has(e)) && (!mayKnow(part) || (map(all, part.type).has(names.now(part.id)) && !map(seen, part.type).has(names.now(part.id)))));
  const rest = decide(after, { ...real, parts: blind }, done.names), open = new Set(blind.filter((part) => part.rows.some((e) => rest.acts.some((a) => a.e === e))));
  // A round of a repeating task stays together (undo.js decide).
  for (const [tid, copy] of real.rounds ?? []) if ([...open].some((part) => part.type === "task" && part.id === tid)) for (const part of real.parts) if (part.id === copy && !part.rows.some((e) => did.has(e))) open.add(part);
  // An order was taken back as this connection knows it (history.js).
  const mine = (part) => (part.type === "order" && change.parts.find((other) => other.type === "order")) || part;
  const closed = { ...real, parts: real.parts.filter((part) => !open.has(part)).map(mine) }, skipped = new Set(blind.flatMap((part) => part.rows));
  const result = resultOf(closed, { acts, left: [...plan.left.filter(({ e }) => !quiet.has(e) && !skipped.has(e)), ...rest.left] }, idNow);
  for (const e of off) result.push({ type: "task", id: e.parent, result: "back" });
  const record = { ...real, undone: { at: now, seq: nextSeq(history) - 1, by: { id: connection.id, name: connection.name ?? "" }, alias: done.alias, result, ...(open.size ? { open: real.parts.flatMap((part, i) => (open.has(part) ? [i] : [])) } : {}) } };
  const was = new Map(done.alias.map(([a, b]) => [b, a]));
  // What did not come back first, then categories. An id it has not seen is not told: a task that
  // turned secret can have a new one by now.
  const met = (part) => [then, seen].some((index) => map(index, part.type).has(idNow(part)));
  const told = resultOf(change, plan, (part) => (met(part) ? idNow(part) : part.id)), order = (r) => (r.result !== "back" ? 0 : r.type === "category" ? 1 : 2);
  const items = [...told].sort((a, b) => order(a) - order(b)).slice(0, ITEMS).map(({ type, id, ...rest }) => ({ ...(type === "order" ? { category_order: true } : { [type + "_id"]: id }), ...(was.has(id) ? { [`old_${type}_id`]: was.get(id) } : {}), ...rest }));
  return {
    reply: {
      change_id: changeId, undone: true, ...(told.some((r) => r.result !== "back") ? { message: "What was changed since is left as it is." } : {}),
      items, ...(told.length > items.length ? { items_left_out: told.length - items.length } : {}),
    },
    rows: done.rows, record,
  };
}

// A read tool's answer, with the tasks and memos it showed for the day's record of reading.
// history is only for list_changes.
function read(tool, input, { rows, connection, history, now }) {
  allow(tool, connection);
  if (!reads(tool)) throw fail("unknown_tool", "This tool does not read.");
  if (tool === "list_changes") return listChanges(input, { rows, connection, history, now });
  return READS[tool](visible(indexRows(rows), connection.grants), input, now);
}

module.exports = { allow, missing, reads, change, undo, read };
