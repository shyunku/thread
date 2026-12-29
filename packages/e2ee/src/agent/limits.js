// How much one connection may change in a while, as plain functions of the times it did. The
// caller keeps one list of times per connection and kind (shared lists would tell one connection
// what another did), adds to it only after a change is saved, and may keep it in memory only.
const WINDOW = 10 * 60000, CHANGES = 200, DELETIONS = 40;

// What a call counts as, from what was asked for, never from the rows it touched.
function cost(tool, input) {
  const deletions = { delete_tasks: input.task_ids, delete_subtasks: input.subtask_ids, delete_category: [0] }[tool];
  if (deletions) return { changes: 0, deletions: deletions.length };
  const changes = { create_tasks: input.tasks, update_tasks: input.tasks, complete_tasks: input.tasks, update_subtasks: [0], create_category: [0], update_category: [0], reorder_categories: [0], undo_change: [0] }[tool];
  return { changes: changes?.length ?? 0, deletions: 0 };
}
// The times that still count. One from the future (the clock was set back) counts for no longer
// than the others.
const recent = (times, now) => times.filter((t) => Math.abs(now - t) < WINDOW).sort((a, b) => a - b);
// Whether `count` more fit: 0, or the time from which they do.
function waitUntil(times, count, max, now) {
  const list = recent(times, now), over = list.length + count - max;
  if (over <= 0) return 0;
  return over > list.length ? now + WINDOW : Math.max(now, list[over - 1] + WINDOW);
}
const remember = (times, count, now) => [...recent(times, now), ...Array(count).fill(now)];

// times: { changes: [ms], deletions: [ms] } -> the same with this call, or when to try again.
function take(times, tool, input, now) {
  const { changes, deletions } = cost(tool, input), before = { changes: times.changes ?? [], deletions: times.deletions ?? [] };
  const until = Math.max(waitUntil(before.changes, changes, CHANGES, now), waitUntil(before.deletions, deletions, DELETIONS, now));
  if (until) return { until };
  return { until: 0, times: { changes: remember(before.changes, changes, now), deletions: remember(before.deletions, deletions, now) } };
}

module.exports = { WINDOW, CHANGES, DELETIONS, cost, waitUntil, remember, take };
