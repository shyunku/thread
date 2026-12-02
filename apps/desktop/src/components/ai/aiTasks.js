import { composeDue, composeStart } from "molecules/pickers/DatePicker";
import { shortDate } from "utils/dateFormat";
import { normalRepeat } from "utils/repeatRule";
import { hasStartTime } from "utils/taskPeriod";
import { dueMs, formatClockShort, hasDueTime } from "utils/timeDisplay";

// The AI mode's answer as the quick add stores it (#114.5). Main sends checked tasks with dates as
// text ({ date: "2026-12-08", time: "15:00" | null }); here they become the app's due and period
// fields the way the date picker writes them (a day without a time is its end, 23:59:59; a start
// without one is 00:00), and the quick add's chips are applied.

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sorted = (ids) => [...(ids ?? [])].sort();
function dayOf(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
const minutesOf = (time) => {
  const m = /^(\d{2}):(\d{2})$/.exec(time ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
// { date, time } → the stored due (ms), or null.
export function dueFrom(part) {
  const day = dayOf(part?.date);
  if (!day) return null;
  const minutes = minutesOf(part.time);
  return composeDue(day, minutes !== null, minutes ?? 0);
}
// { date, time } → the stored start (ms), or null.
export function startFrom(part) {
  const day = dayOf(part?.date);
  if (!day) return null;
  const minutes = minutesOf(part.time);
  return composeStart(day, minutes !== null, minutes ?? 0);
}

let seq = 0;
// The confirm window's drafts. chips: the quick add when Enter was pressed, { draft, base } (the
// chips and the screen's defaults they started from). A chip the user changed from the default
// wins over the AI for every task; a default fills in where the AI found nothing (오늘's date, a
// category screen's category, 중요's star), so the task still shows on the screen it was added on.
// categoryIds: the categories that can be chosen (others are dropped).
export function aiDrafts(tasks, { draft = {}, base = {} } = {}, categoryIds = null) {
  const allowed = categoryIds ? new Set(categoryIds) : null;
  const dateChosen = !same(dueMs(draft.due), dueMs(base.due)) || !same(dueMs(draft.start), dueMs(base.start));
  const repeatChosen = (normalRepeat(draft.repeat) ?? null) !== (normalRepeat(base.repeat) ?? null);
  const catsChosen = !same(sorted(draft.categoryIds), sorted(base.categoryIds));
  const starChosen = !!draft.important !== !!base.important;
  return (Array.isArray(tasks) ? tasks : []).map((t) => {
    let due = dueFrom(t.due), start = due === null ? null : startFrom(t.start);
    if (dateChosen) {
      due = dueMs(draft.due);
      start = due === null ? null : dueMs(draft.start);
    } else if (due === null) {
      due = dueMs(base.due);
      start = due === null ? null : dueMs(base.start);
    }
    if (start !== null && (due === null || start >= due)) start = null;
    let repeat = repeatChosen ? normalRepeat(draft.repeat) : normalRepeat(t.repeat) ?? normalRepeat(base.repeat);
    if (due === null) repeat = null;
    const ids = catsChosen ? [...(draft.categoryIds ?? [])] : [...new Set([...(base.categoryIds ?? []), ...(t.categoryIds ?? [])])];
    return {
      key: `ai${++seq}`,
      on: true,
      title: typeof t.title === "string" ? t.title : "",
      due,
      start,
      repeat,
      categoryIds: allowed ? ids.filter((id) => allowed.has(id)) : ids,
      important: starChosen ? !!draft.important : !!t.important || !!base.important,
      memo: typeof t.memo === "string" ? t.memo : "",
      subtasks: Array.isArray(t.subtasks) ? t.subtasks.filter((s) => typeof s === "string") : [],
    };
  });
}

// The drafts to add: [{ task, subtasks: [title] }] for the included ones with a title. build: the
// quick add's buildQuickTask (title, chips) → Task.
export function entriesOf(drafts, build, canStar = true) {
  return drafts.filter((d) => d.on && d.title.trim()).map((d) => {
    const task = build(d.title.trim(), { due: d.due, start: d.start, repeat: d.repeat, categoryIds: d.categoryIds, important: canStar && d.important });
    task.memo = d.memo.trim() ? d.memo : "";
    return { task, subtasks: d.subtasks.map((s) => s.trim()).filter(Boolean) };
  });
}

const WD = "일월화수목금토";
// "12.08 (화) 오후 3시", "12.07 (월) ~ 12.09 (수)", "12.08 (화) 오전 10시 ~ 오후 12시".
export function aiDateText(due, start, tf = "12", df, now = Date.now()) {
  const end = dueMs(due);
  if (end === null) return "";
  const day = (ms) => `${shortDate(ms, now, df)} (${WD[new Date(ms).getDay()]})`;
  const endClock = hasDueTime(end) ? formatClockShort(new Date(end), tf) : "";
  const from = dueMs(start);
  if (from === null || from >= end) return [day(end), endClock].filter(Boolean).join(" ");
  const startClock = hasStartTime(from) ? formatClockShort(new Date(from), tf) : "";
  const sameDay = new Date(from).toDateString() === new Date(end).toDateString();
  const left = [day(from), startClock].filter(Boolean).join(" ");
  const right = sameDay ? endClock || "하루 끝" : [day(end), endClock].filter(Boolean).join(" ");
  return `${left} ~ ${right}`;
}
