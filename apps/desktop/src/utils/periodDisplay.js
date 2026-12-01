// Texts for task periods (#109, docs/designs/pc-2.6.0-period-mock.html): the list row, the detail,
// the quick-add chip and the views. Pure functions; tasks are renderer Task objects.
import { hasStartTime, periodStatus, taskPeriod } from "./taskPeriod";
import { normalRepeat, repeatName } from "./repeatRule";
import { dayDifference, formatClock, formatClockShort, formatDueDetail, formatSpan, hasDueTime } from "./timeDisplay";
import { numericDate, rangeEndDate, rangeHasYear, shortDate, shortRangeText } from "./dateFormat";

const WEEKDAYS = "일월화수목금토";

// Two clocks of one day: "오후 2시 ~ 5시" (the second leaves out a 오전/오후 it shares), or
// "14:00 ~ 17:00". `long` uses the detail clock ("오후 2:00 ~ 5:00").
export function clockRange(start, end, timeFormat = "12", long = false) {
  const fmt = long ? formatClock : formatClockShort;
  const a = fmt(new Date(start), timeFormat), b = fmt(new Date(end), timeFormat);
  return timeFormat !== "24" && a.slice(0, 2) === b.slice(0, 2) ? `${a} ~ ${b.slice(3)}` : `${a} ~ ${b}`;
}

// The clocks of a period inside one day: "오후 2시 ~ 5시", "오후 2시 ~ 하루 끝"; "" when its start
// has no time.
function dayClocks(p, timeFormat) {
  if (!hasStartTime(p.start)) return "";
  if (!hasDueTime(p.end)) return `${formatClockShort(new Date(p.start), timeFormat)} ~ 하루 끝`;
  return clockRange(p.start, p.end, timeFormat);
}

// The period of a row (#111): "11.09 ~ 11.12" (dates as the setting writes them, the year on both
// ends when either is not this year; 년 월 일 "11월 9일 ~ 12일", #113); inside one day the clocks with the day as a due row says it: today the clocks
// only, "내일 오후 7시 ~ 9시", "수 오후 7시 ~ 9시" within a week, else "11.24 오후 7시 ~ 9시". A
// one-day period whose start has no time is its date. "" without a period. `dateFormat`: the
// numeric date prefs (utils/dateFormat).
export function periodText(task, timeFormat = "12", now = Date.now(), dateFormat) {
  const p = taskPeriod(task);
  if (!p) return "";
  if (dayDifference(p.end, p.start) !== 0) return shortRangeText(p.start, p.end, now, dateFormat);
  const clocks = dayClocks(p, timeFormat);
  if (!clocks) return shortDate(p.end, now, dateFormat);
  const days = dayDifference(p.start, now);
  if (days === 0) return clocks;
  if (days === 1) return `내일 ${clocks}`;
  if (days === -1) return `어제 ${clocks}`;
  if (days > 1 && days < 7) return `${WEEKDAYS[new Date(p.start).getDay()]} ${clocks}`;
  return `${shortDate(p.start, now, dateFormat)} ${clocks}`;
}

// Where a day is already shown (the timeline's block heads): a period inside one day is its clocks
// only; otherwise as periodText.
export function periodClockText(task, timeFormat = "12", now = Date.now(), dateFormat) {
  const p = taskPeriod(task);
  if (p && dayDifference(p.end, p.start) === 0 && hasStartTime(p.start)) return dayClocks(p, timeFormat);
  return periodText(task, timeFormat, now, dateFormat);
}

// The line under it: "N 뒤 시작" before the start (tone "soon"), "N 뒤 종료" while it runs, "N 지남"
// after the end (counted from the end, tone "over"). null without a period.
export function periodLeft(task, now, remainFormat = "normal") {
  const st = periodStatus(task, now);
  if (!st) return null;
  if (st.state === "ended") return { text: `${formatSpan(st.sinceEnd, remainFormat)} 지남`, tone: "over" };
  if (st.state === "before") return { text: `${formatSpan(st.untilStart, remainFormat)} 뒤 시작`, tone: "soon" };
  return { text: `${formatSpan(st.untilEnd, remainFormat)} 뒤 종료`, tone: "" };
}

// The detail's 진행 row: { progress 0..1, label, over }. Inside one day "35% · 2시간 뒤 종료",
// over several days "4일 중 2일째". null without a period.
export function periodProgress(task, now, done = false) {
  const st = periodStatus(task, now);
  if (!st) return null;
  if (done) return { progress: 1, label: "완료", over: false };
  if (st.state === "before") return { progress: 0, label: `${formatSpan(st.untilStart)} 뒤 시작`, over: false };
  if (st.state === "ended") return { progress: 1, label: `${formatSpan(st.sinceEnd)} 지남`, over: true };
  const days = dayDifference(st.end, st.start);
  const label = days === 0
    ? `${Math.round(st.progress * 100)}% · ${formatSpan(st.untilEnd)} 뒤 종료`
    : `${days + 1}일 중 ${dayDifference(now, st.start) + 1}일째`;
  return { progress: st.progress, label, over: false };
}

// The detail's 시작 row: "26.11.09 오후 2:00", or "26.11.09 · 하루 시작" without a time (the date with
// its year as the date setting writes it, #113).
export function startDetailText(start, timeFormat = "12", dateFormat) {
  if (hasStartTime(start)) return formatDueDetail(start, timeFormat, dateFormat);
  return `${numericDate(start, true, dateFormat)} · 하루 시작`;
}

// The repeat of a period: a weekly one names its weekdays ("매주 · 월 ~ 금"); the others as before.
export function periodRepeatName(period, task, anchor) {
  const p = taskPeriod(task);
  if (p && normalRepeat(period) === "week" && dayDifference(p.end, p.start) !== 0)
    return `매주 · ${WEEKDAYS[new Date(p.start).getDay()]} ~ ${WEEKDAYS[new Date(p.end).getDay()]}`;
  return repeatName(period, anchor);
}

// The quick-add chip of a period: "11.20 ~ 11.23", "11.20 오후 2시 ~ 오후 5시", "11.20 오후 2시 ~ 11.21 오전 9시"
// (dates as periodText, #111; the end shortened under 년 월 일, "12월 7일 ~ 9일", #113).
export function periodChipText(start, end, timeFormat = "12", now = Date.now(), dateFormat) {
  const withYear = rangeHasYear(start, end, now), endDay = rangeEndDate(start, end, withYear, dateFormat);
  const day = numericDate(start, withYear, dateFormat);
  const s = hasStartTime(start) ? `${day} ${formatClockShort(new Date(start), timeFormat)}` : day;
  const sameDay = dayDifference(end, start) === 0;
  // Inside one day without an end time: the day alone, or the start's clock "~ 하루 끝" (as dayClocks).
  if (sameDay && !hasDueTime(end)) return hasStartTime(start) ? `${s} ~ 하루 끝` : day;
  const e = hasDueTime(end) ? `${sameDay ? "" : `${endDay} `}${formatClockShort(new Date(end), timeFormat)}` : endDay;
  return `${s} ~ ${e}`;
}
