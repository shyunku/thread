// Calendar dates and times of an AI app (YYYY-MM-DD, HH:mm, this device's time zone) and the times
// the app stores. The meaning is the app's own (apps/desktop DatePicker.js composeDue and
// composeStart, model/reminders.js hasChosenTime and hasStartTime):
// - a due without a time is 23:59:59, so 23:59 cannot be told from "no time" and means it;
// - a start is kept as start_offset, ms before the due. Without a time it is the first moment of
//   the day; a chosen 00:00 is 00:00:00.001.
const { hasChosenTime, hasStartTime, taskStart } = require("../model/reminders");
const { badInput } = require("./errors");

const MIN_YEAR = 1971, MAX_YEAR = 2200, DAY = 86400000, LAST_MINUTE = 1439;
const pad = (n) => String(n).padStart(2, "0");
const dayStart = (value) => { const d = new Date(value); d.setHours(0, 0, 0, 0); return d; };
const addDays = (value, n) => { const d = dayStart(value); d.setDate(d.getDate() + n); return d; };
// Calendar days from b to a; days with a clock change are not 24 hours long.
const dayDifference = (a, b) => Math.round((dayStart(a).getTime() - dayStart(b).getTime()) / DAY);

const dateText = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timeText = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const weekday = (ms) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(ms).getDay()];
// Where a day has no 00:00 (the clocks go forward at midnight) its first moment is 01:00.
const timed = { due: hasChosenTime, start: (ms) => hasStartTime(ms) && ms !== dayStart(ms).getTime() };
const minutesOf = (side, ms) => { const d = new Date(ms); return timed[side](ms) ? d.getHours() * 60 + d.getMinutes() : null; };
// A stored due or start as { date, time }; time null when none was chosen.
const parts = (side, ms) => ({ date: dateText(ms), time: timed[side](ms) ? timeText(ms) : null });

// The day as a Date, or null for one that does not exist or is out of range.
function readDay(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m || +m[1] < MIN_YEAR || +m[1] > MAX_YEAR) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return dateText(d) === text ? d : null;
}
function readTime(text) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  return m ? +m[1] * 60 + +m[2] : null;
}
// The stored time of a side, or null when that clock time does not exist on that day.
function compose(side, day, minutes) {
  const d = dayStart(day), h = Math.floor(minutes / 60), m = minutes % 60;
  if (minutes === null) { if (side === "due") d.setHours(23, 59, 59, 0); return d.getTime(); }
  if (side === "due" && minutes === LAST_MINUTE) d.setHours(23, 59, 59, 0);
  else d.setHours(h, m, 0, side === "start" && !minutes ? 1 : 0);
  return d.getHours() === h && d.getMinutes() === m && dateText(d) === dateText(day) ? d.getTime() : null;
}

// The new { due, start } (ms, 0 for none) of a task. ask: due_date, due_time, start_date and
// start_time as sent; undefined leaves a part as it is, null clears it. As in the app, a new due
// day keeps its time of day, a start moves along by the same days, and no due means no start.
function schedule(current, ask, at) {
  const has = (key) => ask[key] !== undefined;
  const old = { due: current.due || 0, start: current.start || 0 };
  const side = (name, was) => {
    const date = ask[name + "_date"], time = ask[name + "_time"];
    if (date === null) return 0;
    if (date === undefined && !was) {
      if (time) throw badInput(`${at}.${name}_time`, `needs a ${name}_date, the task has none.`);
      return 0;
    }
    const day = date ? readDay(date) : dayStart(was);
    const minutes = time === undefined ? (was ? minutesOf(name, was) : null) : time === null ? null : readTime(time);
    // Unchanged parts keep the exact stored time, also one an older app wrote (23:59:59.999).
    if (was && dateText(day) === dateText(was) && minutes === minutesOf(name, was)) return was;
    const ms = compose(name, day, minutes);
    if (ms === null) throw badInput(`${at}.${name}_time`, "this time does not exist on that day, the clocks change then.");
    return ms;
  };
  const due = side("due", old.due);
  if (!due) {
    if (ask.start_date || ask.start_time) throw badInput(`${at}.start_date`, "a start needs a due date.");
    return { due: 0, start: 0 };
  }
  let moved = old.start;
  if (moved && dayDifference(due, old.due)) {
    const day = addDays(moved, dayDifference(due, old.due));
    moved = compose("start", day, minutesOf("start", moved)) ?? compose("start", day, null);
  }
  const start = has("start_date") || has("start_time") ? side("start", moved) : moved;
  if (start && start >= due) throw badInput(`${at}.start_date`, "the start must be before the due.");
  return { due, start };
}

module.exports = { MIN_YEAR, MAX_YEAR, dayStart, addDays, dayDifference, dateText, timeText, weekday, parts, readDay, readTime, schedule, taskStart };
