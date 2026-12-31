import "./TaskTimelineView.scss";
import { Fragment, memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useSelector } from "react-redux";
import { usePickedDay } from "components/panel/pickedDay";
import { useTaskSelection } from "components/list/taskSelection";
import useTaskCompletion from "components/list/useTaskCompletion";
import { hideTooltip } from "components/Tooltip";
import useClock from "hooks/UseClock";
import { RepeatIcon } from "molecules/pickers/icons";
import MiniMonth from "molecules/pickers/MiniMonth";
import Popover from "molecules/pickers/Popover";
import Toast from "molecules/Toast";
import { prefsSelector } from "store/prefsSlice";
import { categoryColor } from "utils/categoryColors";
import { shortDate } from "utils/dateFormat";
import { isOverdue } from "utils/menuFilters";
import { periodRepeatName, periodText } from "utils/periodDisplay";
import { normalRepeat } from "utils/repeatRule";
import { taskStart } from "utils/taskPeriod";
import { dayDifference, dueMs, formatClockShort, hasDueTime } from "utils/timeDisplay";
import { JumpTitle, ViewHeader, ViewNav, WEEKDAYS, addDays, dayStart, markCategory, taskCategories, useElementSize } from "./viewParts";

// The timeline (#113, docs/designs/pc-2.6.3-timeline-mock.html "waterfall"; sizes from #114,
// docs/designs/pc-2.7.0-timeline-size-mock.html): time runs across the pane, every task with a due
// is a bar on a 36px lane, dragged to move and wheeled to zoom.

const HOUR = 3600000;
const DAY = 24 * HOUR;
// The axis is 47px tall with its rule, a lane 36px (a 24px bar 6px from its top); a name outside
// its bar keeps GAP from it, a name inside NAME_PAD from the bar's ends.
export const AXIS_HEIGHT = 47;
export const ROW = 36;
export const GAP = 9;
export const NAME_PAD = 9;
// The least of a name worth showing when it is cut (#122).
export const NAME_MIN = 26;
// The narrowest a bar gets, a period's or a due's (#122: thin, so a short one does not look like
// days when zoomed out).
export const BAR_MIN = 6;
// The repeat mark (12px) and the "하루" chip (11px, 4px each side) after the name, 4px apart.
const ICON = 12, CHIP_PAD = 4, NAME_GAP = 4;
// Zoom limits in px per hour: 4 weeks (#122) … under 2 hours across a 765px plot.
export const MIN_PPH = 765 / (28 * 24);
export const MAX_PPH = 400;
// A task without a category.
const PLAIN_COLOR = "#7f8a9c";
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const round1 = (n) => Math.round(n * 10) / 10;

// Text widths for the layout (mock tw): canvas widths, cached; a rough estimate without a canvas.
// A new measurer (with an empty cache) is made when fonts finish loading.
const LABEL_FONT = '500 12.5px Oxanium, "Noto Sans KR", Pretendard, sans-serif';
const CHIP_FONT = '500 11px Oxanium, "Noto Sans KR", Pretendard, sans-serif';
// A day on the axis: its month and weekday, its date, 오늘.
const AXIS_TEXT_FONT = '400 12.5px Oxanium, "Noto Sans KR", Pretendard, sans-serif';
const AXIS_DATE_FONT = '600 15px Oxanium, "Noto Sans KR", Pretendard, sans-serif';
const AXIS_PILL_FONT = '600 11px Oxanium, "Noto Sans KR", Pretendard, sans-serif';
const AXIS_MONTH_FONT = '600 14px Oxanium, "Noto Sans KR", Pretendard, sans-serif';
export function textMeasure() {
  const cache = new Map();
  let ctx;
  return (text, font = LABEL_FONT) => {
    const key = `${font}|${text}`;
    let width = cache.get(key);
    if (width === undefined) {
      if (ctx === undefined) ctx = document.createElement("canvas").getContext("2d") ?? null;
      if (ctx) {
        ctx.font = font;
        width = ctx.measureText(text).width;
      } else width = text.length * parseFloat(font.split(" ")[1]) * 0.6;
      cache.set(key, width);
    }
    return width;
  };
}

// How a task is drawn (mock geom): a period from its start to its end; a due without a time (the
// date only) as a soft bar over its day; a due with a time as a period (#115) from an hour before
// it (due). null without a due.
export function barOf(task) {
  const due = dueMs(task?.dueDate);
  if (due === null) return null;
  const start = taskStart(task);
  if (start !== null) return { kind: "bar", a: start, b: due, dateOnly: false };
  if (!hasDueTime(due)) return { kind: "bar", a: dayStart(due), b: addDays(due, 1), dateOnly: true };
  return { kind: "bar", a: due - HOUR, b: due, dateOnly: false, due: true };
}

// A chart item: { id, task, g (barOf), labelW, repeatW, chipW, color, repeat }. labelW is the width
// of its name line (mock labelW): the name, the repeat mark (repeatW) and, for a date-only due,
// "하루" (chipW), each mark with its gap.
export function chartItem(task, measure, color = PLAIN_COLOR) {
  const g = barOf(task), repeat = !!normalRepeat(task.repeatPeriod);
  const repeatW = repeat ? NAME_GAP + ICON : 0, chipW = g.dateOnly ? NAME_GAP + measure("하루", CHIP_FONT) + 2 * CHIP_PAD : 0;
  return { id: task.id, task, g, labelW: measure(task.title ?? "") + repeatW + chipW, repeatW, chipW, color, repeat };
}

// The first range (#113): yesterday to 5 days on, a week across the plot.
export function defaultView(width, today) {
  const span = 7 * DAY;
  return { t0: addDays(today, -1), span, pph: width / (span / HOUR) };
}

const byStart = (p, q) => p.g.a - q.g.a || p.g.b - q.g.b;
// Items on a lane keep an hour apart.
const fits = (spans, [a, b]) => spans.every(([x, y]) => b + HOUR <= x || a >= y + HOUR);

// The time an item takes on its lane at the first zoom, its name included, so the lanes stay the
// same while zooming (mock roomOf). p0: px per ms at the first zoom.
function roomOf(item, p0) {
  const { a, b, kind } = item.g;
  if (kind === "bar" && (b - a) * p0 >= item.labelW + 24) return [a, b];
  return [a, b + (item.labelW + 30) / p0];
}

// 빈 자리에 채우기: each item on the first lane where it fits. `room(item)` gives its [from, to].
export function fillLanes(items, room) {
  const lanes = [];
  for (const item of items) {
    const span = room(item);
    let k = lanes.findIndex((lane) => fits(lane.spans, span));
    if (k < 0) {
      k = lanes.length;
      lanes.push({ spans: [], items: [] });
    }
    lanes[k].spans.push(span);
    lanes[k].items.push(item);
  }
  return lanes.map((lane) => lane.items);
}

// 계단 반복: `count` lanes (as many as the chart shows); each item goes one lane below the one
// before it and back to the top after the last; a lane still taken (a long period) is skipped,
// and a lane is added when none is free.
export function stairLanes(items, count, room) {
  const lanes = Array.from({ length: count }, () => ({ spans: [], items: [] }));
  let prev = -1;
  for (const item of items) {
    const span = room(item);
    let k = prev + 1 >= count ? 0 : prev + 1, tries = 0;
    while (tries < lanes.length && !fits(lanes[k].spans, span)) {
      k = (k + 1) % lanes.length;
      tries++;
    }
    if (tries >= lanes.length) {
      lanes.push({ spans: [], items: [] });
      k = lanes.length - 1;
    }
    lanes[k].spans.push(span);
    lanes[k].items.push(item);
    prev = k;
  }
  while (lanes.length && !lanes[lanes.length - 1].items.length) lanes.pop();
  return lanes.map((lane) => lane.items);
}

// The lanes 계단 반복 uses: as many as fit under the axis, at least 6.
export const stairCount = (height) => Math.max(6, Math.floor((height - 8) / ROW));

// The chart's rows: items (chartItem) by start on lanes, 계단 반복 ("stair") or 빈 자리에 채우기
// ("fill"), for a plot `width` wide and `height` tall under the axis. [{ key, y, items }]
export function timelineLayout(items, { flow = "stair", width, height }) {
  const p0 = defaultView(width, 0).pph / HOUR;
  const room = (item) => roomOf(item, p0);
  const sorted = [...items].sort(byStart);
  const lanes = flow === "fill" ? fillLanes(sorted, room) : stairLanes(sorted, stairCount(height), room);
  return lanes.map((list, k) => ({ key: `${flow}${k}`, y: k * ROW, items: list }));
}

// The marks a name line keeps in `room` px (#122): 2 = the repeat mark and "하루", 1 = the repeat mark
// alone, 0 = none. Marks go before the name is cut; null when not even NAME_MIN px of it would show.
const lineW = ({ labelW, repeatW = 0, chipW = 0 }, marks) => labelW - (marks < 2 ? chipW : 0) - (marks < 1 ? repeatW : 0);
const marksIn = (item, room) => [2, 1, 0].find((marks) => lineW(item, marks) <= room) ?? (room >= NAME_MIN ? 0 : null);

// Where an item goes in a frame (mock itemHtml): `x` maps a time to the plot, `width` is the
// plot's, `next` the x where the next item on the lane starts and `prev` the x where what is drawn
// before it ends (a name outside stays 8px from both). The bar: left, width, clipL / clipR (cut by
// the plot's edge, square there), inner (the name inside), glyph (◂ before an inner name cut on the
// left); label: the name outside, GAP after the bar or GAP before it (before); marks: what the name
// line keeps (marksIn). null when the item is off the plot.
// The whole line goes inside, else after the bar, else before it; a bar at the right edge keeps its
// name inside as long as it can be read there. Without room for the whole line anywhere, the name is
// where it has the most room, its own bar included (#122), or left out.
export function itemFrame(item, x, width, next = Infinity, prev = -Infinity) {
  const { g, labelW } = item;
  const R = x(g.b), L = g.due ? Math.min(x(g.a), R - BAR_MIN) : x(g.a);
  if (R < 0 || L > width + 2) return null;
  const left = Math.max(L, -1), right = Math.min(Math.max(R, L + BAR_MIN), width + 1);
  const clipL = L < -1, clipR = R > width + 1;
  const shown = Math.min(right, width) - Math.max(left, 0);
  // The room for the line in each place; outside with 4px to spare.
  const inside = shown - 2 * NAME_PAD - (clipL ? 12 : 0);
  const after = Math.min(width - 6, next - 8) - right - GAP - 4, before = left - GAP - Math.max(6, prev + 8) - 4;
  let at = null;
  if (labelW <= inside || (right >= width - 30 && marksIn(item, inside) !== null)) at = "in";
  else if (shown >= 2) {
    if (after >= labelW) at = "after";
    else if (before >= labelW) at = "before";
    else at = inside >= Math.max(after, before) ? "in" : after >= before ? "after" : "before";
  }
  const marks = at && marksIn(item, at === "in" ? inside : at === "after" ? after : before);
  if (marks === null) at = null;
  const inner = at === "in";
  let label = null;
  if (at === "after") label = { left: right + GAP, maxWidth: after + 4, before: false };
  else if (at === "before") {
    const w = Math.min(lineW(item, marks), before) + 4;
    label = { left: left - GAP - w, maxWidth: w, before: true };
  }
  return { left, width: right - left, clipL, clipR, inner, glyph: inner && clipL, label, marks };
}

// The frames of a lane's items (null for one off the plot), each clear of the one before it.
export function rowFrames(items, x, width) {
  let prev = -Infinity;
  return items.map((item, k) => {
    const f = itemFrame(item, x, width, items[k + 1] ? x(items[k + 1].g.a) : Infinity, prev);
    if (f) prev = Math.max(prev, f.left + f.width, f.label && !f.label.before ? f.label.left + Math.min(lineW(item, f.marks) + 4, f.label.maxWidth) : -Infinity);
    return f;
  });
}

// A bar's look (#118, mock paint): a soft fill in the category colour and a 1px line in one colour
// on all four sides; a date-only due is softer. A side the plot cuts lies 1px outside the plot
// (itemFrame), so its line does not show.
export function barPaint(color, dateOnly) {
  return { background: color + (dateOnly ? "14" : "38"), boxShadow: `inset 0 0 0 1px ${color}${dateOnly ? "66" : "99"}` };
}

// Hour ticks at least 54px apart.
const hourStep = (pph) => [0.25, 0.5, 1, 2, 3, 6, 12].find((h) => h * pph >= 54);

// The label of a day on the axis (#115, mock r270.axis): it starts 8px after the day's start (or
// the plot's left edge) and ends 8px before the next day at the latest; the first of these that
// fits is shown, (+ 오늘) on today:
//   month + date + weekday (+ 오늘)   the month only where it is wanted: the 1st of a month, the
//                                     first day shown, and every day from 220px a day
//   date + weekday (+ 오늘)
//   date + 오늘                        today only
//   date                              today's date filled (tight)
// The full weekday ("화요일") is tried before the short one from 150px a day. Widths are measured in
// the label's fonts (month and weekday 12.5px, date 600 15px, 오늘 600 11px with 6px each side, the
// tight date 4px each side, 5px between the parts). Only the first day shown can be narrower than
// the shortest: it then ends 8px before the next day, sliding out with its day. fit: the variant.
export function dayLabel({ date, L, R, isToday, first, pxDay, year, measure }) {
  const wantMonth = date.getDate() === 1 || first || pxDay >= 220, wantLong = pxDay >= 150;
  const month = `${date.getFullYear() !== year && (date.getDate() === 1 || first) ? `${date.getFullYear()}년 ` : ""}${date.getMonth() + 1}월`;
  const short = WEEKDAYS[date.getDay()], long = `${short}요일`, variants = [];
  const add = (withMonth, weekday, pill, tight = false) => variants.push({ withMonth, weekday, pill, tight });
  if (wantMonth && wantLong) add(true, long, isToday);
  if (wantMonth) add(true, short, isToday);
  if (wantLong) add(false, long, isToday);
  add(false, short, isToday);
  if (isToday) add(false, "", true);
  add(false, "", false, isToday);
  const widthOf = (v) => {
    const parts = [v.withMonth && measure(month, AXIS_TEXT_FONT), measure(String(date.getDate()), AXIS_DATE_FONT) + (v.tight ? 8 : 0),
      v.weekday && measure(v.weekday, AXIS_TEXT_FONT), v.pill && measure("오늘", AXIS_PILL_FONT) + 12].filter(Boolean);
    return parts.reduce((a, b) => a + b, 0) + 5 * (parts.length - 1);
  };
  const left0 = Math.max(L, 0) + 8;
  let fit = variants.findIndex((v) => widthOf(v) <= R - 8 - left0), left = left0;
  if (fit < 0) {
    fit = variants.length - 1;
    left = R - 8 - widthOf(variants[fit]);
  }
  const v = variants[fit];
  return { left, fit, month: v.withMonth ? month : "", weekday: v.weekday, pill: v.pill, tight: v.tight };
}

// The axis of a frame (mock axisHtml). From 48px a day: each day's label (dayLabel) and the hours
// between; below that the months and the day numbers (only Sundays and today under 15px a day).
// Plus 지금 at now.
export function axisMarks({ t0, pph, width, today, now, timeFormat, measure }) {
  const ppm = pph / HOUR, x = (t) => (t - t0) * ppm, t1 = t0 + width / ppm, pxDay = DAY * ppm;
  const year = new Date(today).getFullYear(), d0 = dayStart(t0);
  const marks = { days: [], hours: [], months: [], nums: [], now: null };
  if (pxDay >= 48) {
    for (let d = d0; d < t1; d = addDays(d, 1)) {
      const date = new Date(d), isToday = d === today;
      const label = dayLabel({ date, L: x(d), R: x(addDays(d, 1)), isToday, first: d === d0, pxDay, year, measure });
      marks.days.push({ key: d, today: isToday, weekdayIndex: date.getDay(), date: date.getDate(), ...label });
    }
    const step = hourStep(pph);
    if (step) {
      for (let t = d0; t < t1; t += step * HOUR) {
        const h = new Date(t);
        if (t < t0 - step * HOUR || (h.getHours() === 0 && h.getMinutes() === 0)) continue;
        marks.hours.push({ key: t, left: x(t), text: formatClockShort(h, timeFormat) });
      }
    }
  } else {
    for (let m = new Date(d0).setDate(1); m < t1;) {
      const date = new Date(m), next = new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime();
      const text = `${date.getFullYear() !== year ? `${date.getFullYear()}년 ` : ""}${date.getMonth() + 1}월`;
      const w = measure(text, AXIS_MONTH_FONT) + 6;
      let left = Math.max(x(m), 0) + 8;
      if (left + w > x(next) - 4) left = x(next) - 4 - w;
      marks.months.push({ key: m, left, text });
      m = next;
    }
    for (let d = d0; d < t1; d = addDays(d, 1)) {
      const date = new Date(d), wd = date.getDay();
      if (pxDay < 15 && wd !== 0 && d !== today) continue;
      marks.nums.push({ key: d, left: x(d) + pxDay / 2, today: d === today, weekdayIndex: wd, date: date.getDate() });
    }
  }
  const nx = x(now);
  if (nx > -40 && nx < width + 40) marks.now = { left: nx, text: `지금 ${formatClockShort(new Date(now), timeFormat)}` };
  return marks;
}

// Today's column in a frame, on whole pixels (so its 1px side lines stay crisp, on the day lines):
// { left, width }, or null when it is off the plot.
export function todayColumn({ t0, pph, width, today }) {
  const ppm = pph / HOUR, tl = (today - t0) * ppm, tr = (addDays(today, 1) - t0) * ppm;
  return tr > 0 && tl < width ? { left: Math.round(tl), width: Math.max(0, Math.round(tr) - Math.round(tl)) } : null;
}

// The grid of a frame (mock gridHtml), on whole pixels: today's column tinted; the day lines and,
// from 48px a day, the hour lines of the axis; below that the 1st of a month stronger and Sundays
// plain, the other days softer.
export function gridLines({ t0, pph, width, today }) {
  const ppm = pph / HOUR, x = (t) => Math.round((t - t0) * ppm), t1 = t0 + width / ppm, pxDay = DAY * ppm, d0 = dayStart(t0);
  const lines = [];
  const column = todayColumn({ t0, pph, width, today });
  if (column) lines.push({ key: "today", cls: "gt", ...column });
  if (pxDay >= 48) {
    const step = hourStep(pph);
    if (step) {
      for (let t = d0; t < t1; t += step * HOUR) {
        const h = new Date(t);
        if (h.getHours() || h.getMinutes()) lines.push({ key: `h${t}`, cls: "gh", left: x(t) });
      }
    }
    for (let d = d0; d < t1; d = addDays(d, 1)) lines.push({ key: `d${d}`, cls: "gd", left: x(d) });
  } else {
    for (let d = d0; d < t1; d = addDays(d, 1)) {
      const date = new Date(d);
      lines.push({ key: `d${d}`, cls: date.getDate() === 1 ? "gm" : date.getDay() === 0 ? "gd" : "gd soft", left: x(d) });
    }
  }
  return lines;
}

// The span a frame shows: "18시간", "7일", "6주".
export const spanName = (ms) => (ms < 36 * HOUR ? `${Math.round(ms / HOUR)}시간` : ms < 21 * DAY ? `${Math.round(ms / DAY)}일` : `${Math.round(ms / DAY / 7)}주`);

// The head of a frame from t0 to t1 (mock headerUpdate): the first and last day it shows, its
// span, the open tasks due in it and the overdue ones.
export function viewHead(tasks, t0, t1, now) {
  let open = 0, over = 0;
  for (const task of tasks) {
    const due = dueMs(task?.dueDate);
    if (due === null || task.done) continue;
    if (isOverdue(task, now)) over++;
    if (due >= t0 && due < t1) open++;
  }
  return { first: dayStart(t0 + 1), last: dayStart(t1 - 1), span: spanName(t1 - t0), open, over };
}

// The range stays in the middle of the head row while it keeps 12px from ‹ 오늘 › and from the
// buttons on the right (mock fitHead); otherwise it goes right after ‹ 오늘 ›. row, nav and
// controls are rects, title the range button's width.
export function headerCentered({ row, nav, controls, title }) {
  const mid = row.left + row.width / 2;
  return mid - title / 2 >= nav.right + 12 && mid + title / 2 <= controls.left - 12;
}

// "10월 21일 – 25일", "10월 30일 – 11월 3일"; the year when it is not this year.
function rangeTitle(first, last, today) {
  const a = new Date(first), b = new Date(last), year = new Date(today).getFullYear();
  const head = `${a.getFullYear() !== year ? `${a.getFullYear()}년 ` : ""}${a.getMonth() + 1}월 ${a.getDate()}일`;
  if (first === last) return head;
  const tail = (b.getFullYear() !== a.getFullYear() ? `${b.getFullYear()}년 ` : "") +
    (b.getFullYear() !== a.getFullYear() || b.getMonth() !== a.getMonth() ? `${b.getMonth() + 1}월 ` : "") + `${b.getDate()}일`;
  return `${head} – ${tail}`;
}

// A due in the tooltip (mock whenTxt): the clock today, 어제 / 내일 / the weekday within the week,
// else the date as the setting writes it; 하루 끝 without a time.
function dueText(due, timeFormat, now, dateFormat) {
  const days = dayDifference(due, now), clock = hasDueTime(due) ? formatClockShort(new Date(due), timeFormat) : "하루 끝";
  const day = days === 0 ? "" : days === 1 ? "내일" : days === -1 ? "어제"
    : days > 1 && days < 7 ? WEEKDAYS[new Date(due).getDay()] : shortDate(due, now, dateFormat);
  return day ? `${day} ${clock}` : clock;
}

// A bar's tooltip (mock tipOf): "디자인 리뷰 · 오후 2시 ~ 5시", "분리수거 · 목 하루 끝 · 매주 목요일 · 중요".
export function taskTip(task, timeFormat = "12", now = Date.now(), dateFormat) {
  const due = dueMs(task.dueDate), repeat = normalRepeat(task.repeatPeriod);
  const when = taskStart(task) !== null ? periodText(task, timeFormat, now, dateFormat) : dueText(due, timeFormat, now, dateFormat);
  return `${task.title} · ${when}${repeat ? ` · ${periodRepeatName(repeat, task, due)}` : ""}${task.important ? " · 중요" : ""}`;
}

// The title's jump popup (mock jumpPop, timeline): the month calendar of the pickers with the
// picked day picked; ‹ › change the month. A day (or 오늘로) becomes the picked day, the timeline
// goes there, and the popup closes. Arrow keys only move the pick inside the popup; Enter takes it.
export function DayJump({ anchor, first, today, weekStart, onPick, onClose }) {
  const [cursor, setCursor] = useState(first);
  const [shown, setShown] = useState(() => ({ year: new Date(first).getFullYear(), month: new Date(first).getMonth() }));
  const rootRef = useRef(null);
  const byKey = useRef(false);
  const [initial] = useState(() => ({ get current() { return rootRef.current?.querySelector('.tp-mm-c[tabindex="0"]'); } }));
  return (
    <Popover anchor={anchor} placement="bottom-start" gap={12} className="tc-jump-pop tl" label="날짜로 가기" initialFocus={initial} returnFocus={anchor} onClose={onClose}>
      <div ref={rootRef} onKeyDownCapture={(event) => { byKey.current = event.key.startsWith("Arrow"); }}>
        <MiniMonth
          year={shown.year}
          month={shown.month}
          picked={cursor}
          today={today}
          weekStart={weekStart}
          arrowTips
          onPick={(date) => {
            const day = dayStart(date);
            if (!byKey.current) { onPick(day); return; }
            byKey.current = false;
            setCursor(day);
            setShown({ year: date.getFullYear(), month: date.getMonth() });
          }}
          onMonth={(delta) => setShown(({ year, month }) => {
            const d = new Date(year, month + delta, 1);
            return { year: d.getFullYear(), month: d.getMonth() };
          })}
        />
      </div>
      <div className="jp-foot">
        <button type="button" className="jp-btn" onClick={() => onPick(today)}>오늘로</button>
      </div>
    </Popover>
  );
}

// The moving parts of the chart (mock view, anim, tick and the pointer handlers): the view (t0 the
// time at the left edge, pph px per hour, y the lanes' scroll) changes every animation frame and
// redraw() renders the chart for it. Wheel zooms around the mouse with easing (a sideways wheel
// moves in time); a drag moves in time and over the lanes and flings on a quick release; ‹ ›,
// 오늘 and a picked day glide there. The chart keeps s up to date on each render.
const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const ARROWS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
function chartEngine(redraw) {
  const s = { v: null, w: 0, bodyH: 0, rows: [], order: [], H: 0, today: 0, lo: -Infinity, hi: Infinity, anim: {}, raf: 0, dirty: false, drag: null, blockClick: false, focus: null, head: "" };
  const ppm = () => s.v.pph / HOUR;
  const span = () => s.w / ppm();
  const clampT = (t) => clamp(t, s.lo, s.hi);
  const clampY = (y) => clamp(y, 0, Math.max(0, s.H + 14 - s.bodyH));

  function tick() {
    s.raf = 0;
    if (!s.v) {
      s.anim = {};
      return;
    }
    const now = performance.now();
    const { zoom, move, fling } = s.anim;
    const moving = !!(zoom || move || fling);
    let more = false;
    if (zoom) {
      const dt = Math.min(48, now - zoom.prev);
      zoom.prev = now;
      const lp = Math.log(s.v.pph), lt = Math.log(zoom.target);
      const nl = Math.abs(lt - lp) < 0.002 ? lt : lp + (lt - lp) * (1 - Math.exp(-dt / 85));
      s.v.pph = Math.exp(nl);
      s.v.t0 = clampT(zoom.at - zoom.ax / ppm());
      if (nl === lt) s.anim.zoom = null;
      else more = true;
    }
    if (move) {
      const p = Math.min(1, (now - move.start) / move.dur), e = ease(p);
      s.v.pph = Math.exp(move.lp0 + (move.lp1 - move.lp0) * e);
      s.v.t0 = clampT(move.c0 + (move.c1 - move.c0) * e - s.w / 2 / ppm());
      if (move.y1 != null) s.v.y = move.y0 + (move.y1 - move.y0) * e;
      if (p >= 1) s.anim.move = null;
      else more = true;
    }
    if (fling) {
      const dt = Math.min(48, now - fling.last);
      fling.last = now;
      s.v.t0 = clampT(s.v.t0 - (fling.vx * dt) / ppm());
      s.v.y = clampY(s.v.y - fling.vy * dt);
      const k = Math.exp(-dt / 260);
      fling.vx *= k;
      fling.vy *= k;
      if (Math.abs(fling.vx) < 0.015 && Math.abs(fling.vy) < 0.015) s.anim.fling = null;
      else more = true;
    }
    s.v.y = clampY(s.v.y);
    if (s.dirty || moving) {
      s.dirty = false;
      redraw();
    }
    if (more && !s.raf) s.raf = requestAnimationFrame(tick);
  }
  const kick = () => {
    s.dirty = true;
    if (!s.raf) s.raf = requestAnimationFrame(tick);
  };

  function animateTo({ center, pph = s.v.pph, y = null }, dur = 420) {
    s.anim = { move: { start: performance.now(), dur, c0: s.v.t0 + span() / 2, c1: center, lp0: Math.log(s.v.pph), lp1: Math.log(clamp(pph, MIN_PPH, MAX_PPH)), y0: s.v.y, y1: y == null ? null : clampY(y) } };
    kick();
  }
  // ‹ ›: a day (a week with Shift) before or after, from where a glide under way ends (quick
  // presses add up).
  const step = (dir, week) => s.v && animateTo({ center: (s.anim.move ? s.anim.move.c1 : s.v.t0 + span() / 2) + dir * (week ? 7 : 1) * DAY }, 380);
  // 오늘: now back where the first range has it, at the current zoom.
  function goToday() {
    if (!s.v) return;
    const now = Date.now(), d = defaultView(s.w, s.today), sp = span();
    animateTo({ center: now - ((now - d.t0) / d.span) * sp + sp / 2 });
  }
  // A picked day goes where the first range has today.
  function goToDay(day) {
    if (!s.v) return;
    const d = defaultView(s.w, s.today), sp = span();
    animateTo({ center: day - ((s.today - d.t0) / d.span) * sp + sp / 2 });
  }
  // A task into view (mock goToTask): a short one in the middle, a long one from a third in; its
  // lane into the middle when it is out of view.
  function goToTask(id) {
    const row = s.rows.find((r) => r.items.some((i) => i.id === id)), item = row?.items.find((i) => i.id === id);
    if (!item || !s.v) return;
    const sp = span(), len = item.g.b - item.g.a;
    const center = len < sp * 0.7 ? (item.g.a + item.g.b) / 2 : item.g.a + sp * 0.35;
    const y = row.y < s.v.y || row.y + ROW > s.v.y + s.bodyH ? row.y - s.bodyH / 2 : null;
    animateTo({ center, y });
  }
  // The task next to one for the arrow keys: ←/→ the one before or after by start, ↑/↓ the one on
  // the lane above or below nearest in time. undefined for other keys, null when there is none.
  function neighbour(id, key) {
    if (!ARROWS.includes(key)) return undefined;
    const r = s.rows.findIndex((row) => row.items.some((i) => i.id === id));
    if (r < 0) return null;
    const item = s.rows[r].items.find((i) => i.id === id);
    if (key === "ArrowLeft" || key === "ArrowRight") return s.order[s.order.indexOf(item) + (key === "ArrowRight" ? 1 : -1)]?.id ?? null;
    let best = null;
    for (const other of s.rows[r + (key === "ArrowDown" ? 1 : -1)]?.items ?? []) {
      if (!best || Math.abs(other.g.a - item.g.a) < Math.abs(best.g.a - item.g.a)) best = other;
    }
    return best?.id ?? null;
  }

  function wheel(event, plotLeft) {
    if (!s.v) return;
    event.preventDefault();
    let dy = event.deltaY, dx = event.deltaX;
    if (event.deltaMode === 1) { dy *= 16; dx *= 16; } else if (event.deltaMode === 2) { dy *= 400; dx *= 400; }
    s.anim.move = s.anim.fling = null;
    if (Math.abs(dx) > Math.abs(dy)) {
      s.v.t0 = clampT(s.v.t0 + dx / ppm());
      // A zoom still easing keeps the time under the mouse: move that time too.
      if (s.anim.zoom) s.anim.zoom.at += dx / ppm();
      kick();
      return;
    }
    const ax = clamp(event.clientX - plotLeft, 0, s.w);
    const zoom = s.anim.zoom || { target: s.v.pph, prev: performance.now() - 16 };
    zoom.target = clamp(zoom.target * Math.exp(-clamp(dy, -400, 400) * 0.0016), MIN_PPH, MAX_PPH);
    zoom.ax = ax;
    zoom.at = s.v.t0 + ax / ppm();
    s.anim.zoom = zoom;
    kick();
  }

  // A press on the plot: a move of 4px drags (the scroll thumb moves the lanes only), a quick
  // release flings; a press without a move stays a click.
  function press(event) {
    if (event.button !== 0 || !s.v) return;
    s.anim = {};
    s.blockClick = false;
    s.drag = { mode: event.target.closest?.(".wf-vbar") ? "vbar" : "pan", x0: event.clientX, y0: event.clientY, t0: s.v.t0, vy: s.v.y, moved: false, hist: [[performance.now(), event.clientX, event.clientY]] };
    window.addEventListener("pointermove", drag);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
  }
  function drag(event) {
    const d = s.drag;
    if (!d || !s.v) return;
    const dx = event.clientX - d.x0, dy = event.clientY - d.y0;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) {
      d.moved = true;
      hideTooltip();
    }
    if (d.mode === "vbar") {
      const total = s.H + 14, H = s.bodyH, th = Math.max(28, (H * H) / total);
      s.v.y = clampY(d.vy + (dy * (total - H)) / (H - 8 - th));
    } else {
      s.v.t0 = clampT(d.t0 - dx / ppm());
      s.v.y = clampY(d.vy - dy);
    }
    d.hist.push([performance.now(), event.clientX, event.clientY]);
    if (d.hist.length > 6) d.hist.shift();
    kick();
  }
  const unlisten = () => {
    window.removeEventListener("pointermove", drag);
    window.removeEventListener("pointerup", release);
    window.removeEventListener("pointercancel", release);
  };
  function release() {
    unlisten();
    const d = s.drag;
    s.drag = null;
    if (!d?.moved) return;
    // The click that ends a drag neither opens a task nor clears the selection.
    s.blockClick = true;
    const h = d.hist, a = h[0], b = h[h.length - 1], dt = b[0] - a[0];
    if (d.mode !== "vbar" && dt > 0 && performance.now() - b[0] < 90) {
      s.anim.fling = { vx: (b[1] - a[1]) / dt, vy: (b[2] - a[2]) / dt, last: performance.now() };
    }
    kick();
  }
  function dispose() {
    unlisten();
    if (s.raf) cancelAnimationFrame(s.raf);
    s.raf = 0;
    s.drag = null;
    s.anim = {};
  }

  return { s, kick, clampY, step, goToday, goToDay, goToTask, neighbour, wheel, press, dispose };
}

// The name line of a bar (mock labelIn): the name (yellow when 중요), the repeat mark and "하루"
// for a date-only due, as far as its room keeps them (marksIn).
const nameLine = (item, marks) => (
  <>
    <span className={"wf-t" + (item.task.important ? " imp" : "")}>{item.task.title}</span>
    {item.repeat && marks > 0 && <i className="wf-ic"><RepeatIcon size={ICON} strokeWidth={2} /></i>}
    {item.g.dateOnly && marks > 1 && <span className="wf-day">하루</span>}
  </>
);

// The chart (mock .wf): the grid (today's column in it), the axis, the lanes, today's edges and the 지금 line. Only this
// part renders on every frame. A press without a move on a bar or its name opens the task, a right
// click its menu; a bar takes focus (Enter opens, Space completes, the arrows go to the next task).
// apiRef gets { step, goToday, goToDay } for the head; onHead(viewHead) runs when the head changes.
const Waterfall = memo(function Waterfall({ apiRef, tasks, flow, colorOf, today, startDay = today, now, selectedId, timeFormat, dateFormat, onOpen, onMenu, onToggle, onHead }) {
  const wfRef = useRef(null);
  const plotRef = useRef(null);
  const { width, height } = useElementSize(plotRef);
  const bodyHeight = Math.max(0, height - AXIS_HEIGHT);
  const [, setFrame] = useState(0);
  const [chart] = useState(() => chartEngine(() => flushSync(() => setFrame((n) => n + 1))));
  const s = chart.s;
  // Measured again whenever fonts finish loading (Noto Sans KR comes in slices, as text needs them).
  const [measure, setMeasure] = useState(() => textMeasure());
  useEffect(() => {
    const fonts = document.fonts;
    let live = true;
    const renew = () => { if (live) setMeasure(() => textMeasure()); };
    fonts?.ready?.then(renew);
    fonts?.addEventListener?.("loadingdone", renew);
    return () => {
      live = false;
      fonts?.removeEventListener?.("loadingdone", renew);
    };
  }, []);

  const items = useMemo(() => tasks.map((task) => chartItem(task, measure, colorOf(task))), [tasks, measure, colorOf]);
  const tips = useMemo(() => new Map(tasks.map((task) => [task.id, taskTip(task, timeFormat, now, dateFormat)])), [tasks, timeFormat, now, dateFormat]);
  const rows = useMemo(() => (width > 0 ? timelineLayout(items, { flow, width, height: bodyHeight }) : []), [items, flow, width, bodyHeight]);
  const order = useMemo(() => rows.flatMap((row) => row.items).sort(byStart), [rows]);
  // How far the view moves: four months back and a year on, or a week past the tasks and the
  // picked day.
  const bounds = useMemo(() => {
    let lo = Math.min(addDays(today, -120), addDays(startDay, -7)), hi = Math.max(addDays(today, 365), addDays(startDay, 7));
    for (const item of items) {
      lo = Math.min(lo, item.g.a - 7 * DAY);
      hi = Math.max(hi, item.g.b + 7 * DAY);
    }
    return [lo, hi];
  }, [items, today, startDay]);

  // The view starts on the first range (from the day before the picked day, as goToDay puts it); a
  // new plot width keeps the span shown, within the zoom limits (#122).
  if (width > 0 && s.w !== width) {
    if (!s.v) {
      const d = defaultView(width, startDay);
      s.v = { t0: d.t0, pph: d.pph, y: 0 };
    } else if (s.w) s.v.pph = clamp(s.v.pph * width / s.w, MIN_PPH, MAX_PPH);
    s.w = width;
  }
  Object.assign(s, { rows, order, H: rows.length * ROW, bodyH: bodyHeight, today, lo: bounds[0], hi: bounds[1] });
  if (s.v) s.v.y = chart.clampY(s.v.y);

  useEffect(() => {
    apiRef.current = chart;
    return () => {
      apiRef.current = null;
      chart.dispose();
    };
  }, [apiRef, chart]);
  useEffect(() => {
    const plot = plotRef.current;
    const onWheel = (event) => chart.wheel(event, plot.getBoundingClientRect().left);
    plot.addEventListener("wheel", onWheel, { passive: false });
    return () => plot.removeEventListener("wheel", onWheel);
  }, [chart]);
  // After each frame: the head when it changed, and the task the arrow keys went to once it is
  // drawn.
  useLayoutEffect(() => {
    if (!s.v || !s.w) return;
    const head = viewHead(tasks, s.v.t0, s.v.t0 + s.w / (s.v.pph / HOUR), now);
    const key = `${head.first}|${head.last}|${head.span}|${head.open}|${head.over}`;
    if (key !== s.head) {
      s.head = key;
      onHead(head);
    }
    if (s.focus) {
      const el = [...wfRef.current.querySelectorAll(".wf-item")].find((node) => node.dataset.taskId === s.focus);
      if (el) {
        s.focus = null;
        el.focus({ preventScroll: true });
      }
    }
  });

  const barOfTask = (id) => [...(wfRef.current?.querySelectorAll(".wf-item") ?? [])].find((node) => node.dataset.taskId === id);
  const onClick = (event) => {
    if (s.blockClick) {
      s.blockClick = false;
      event.stopPropagation();
      return;
    }
    const id = event.target.closest?.("[data-task-id]")?.dataset.taskId;
    if (id) onOpen?.(id);
  };
  const onContextMenu = (event) => {
    event.preventDefault();
    const id = event.target.closest?.("[data-task-id]")?.dataset.taskId;
    if (id && onMenu) onMenu(event, id, barOfTask(id) ?? null);
  };
  const onKeyDown = (event) => {
    const el = event.target;
    if (!el.classList?.contains("wf-item")) return;
    const id = el.dataset.taskId;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (event.repeat) return;
      if (event.key === "Enter") onOpen?.(id);
      else onToggle?.(id);
      return;
    }
    const target = chart.neighbour(id, event.key);
    if (target === undefined) return;
    event.preventDefault();
    if (!target) return;
    const node = barOfTask(target), plot = plotRef.current.getBoundingClientRect(), r = node?.getBoundingClientRect();
    if (node) node.focus({ preventScroll: true });
    else s.focus = target;
    if (!r || r.left < plot.left || r.right > plot.right || r.top < plot.top + AXIS_HEIGHT || r.bottom > plot.bottom) chart.goToTask(target);
  };

  const v = s.v, ready = !!v && width > 0;
  const W = width, H = bodyHeight;
  const ppm = ready ? v.pph / HOUR : 0;
  const x = (t) => (t - v.t0) * ppm;
  const dragging = !!s.drag?.moved;
  const frame = ready ? { t0: v.t0, pph: v.pph, width: W, today } : null;
  const marks = ready ? axisMarks({ ...frame, now, timeFormat, measure }) : null;
  const total = s.H + 14, thumb = ready && total > H ? Math.max(28, (H * H) / total) : 0;
  const nx = ready ? x(now) : 0, column = ready ? todayColumn(frame) : null;
  const dayClass = (wd) => (wd === 0 ? " sun" : wd === 6 ? " sat" : "");

  const drawItem = (item, f) => {
    const { task, g } = item, tip = tips.get(item.id);
    const selected = item.id === selectedId, tone = (task.done ? " dim wf-done" : "") + (selected ? " sel" : "");
    // An overdue due's name is red, inside its bar or out.
    const over = g.due && isOverdue(task, now) ? " over" : "";
    return (
      <Fragment key={item.id}>
        <div
          className={"wf-bar" + (f.inner ? "" : " bare") + (g.dateOnly ? " donly" : "") + (g.due ? " due" : "") + over + (f.clipL ? " cl" : "") + (f.clipR ? " cr" : "") + " wf-item" + tone}
          style={{ left: round1(f.left), width: round1(f.width), ...barPaint(item.color, g.dateOnly) }}
          data-task-id={item.id}
          data-tip={dragging ? undefined : tip}
          role="button"
          tabIndex={0}
          aria-label={tip}
        >
          {f.glyph && <span className="gl">◂</span>}
          {f.inner && nameLine(item, f.marks)}
        </div>
        {/* A done bar's own outline would fade with it (#118): its selection and focus ring. */}
        {task.done && <i className={"wf-ring" + (selected ? " on" : "")} style={{ left: round1(f.left), width: round1(f.width) }} />}
        {f.label && (
          <div
            className={"wf-lbl" + (f.label.before ? " end" : "") + tone + over}
            style={{ left: round1(f.label.left), maxWidth: round1(f.label.maxWidth) }}
            data-task-id={item.id}
            data-tip={dragging ? undefined : tip}
            aria-hidden="true"
          >
            {nameLine(item, f.marks)}
          </div>
        )}
      </Fragment>
    );
  };

  return (
    <div
      ref={wfRef}
      className={"wf" + (dragging ? " dragging" : "") + (dragging && s.drag.mode === "vbar" ? " vdrag" : "")}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      <div className="wf-plot" ref={plotRef} onPointerDown={(event) => chart.press(event)}>
        <div className="wf-grid">
          {ready && gridLines(frame).map((line) => (
            <i key={line.key} className={line.cls} style={line.width == null ? { left: round1(line.left) } : { left: round1(line.left), width: round1(line.width) }} />
          ))}
        </div>
        <div className="wf-axis">
          {marks?.days.map((d) => (
            <div key={`d${d.key}`} className={"ax-d" + (d.today ? " today" : "") + (d.tight ? " tight" : "") + dayClass(d.weekdayIndex)} style={{ left: round1(d.left) }}>
              {d.month && <span className="m">{d.month}</span>}
              <b>{d.date}</b>
              {d.weekday && <span className="wd">{d.weekday}</span>}
              {d.pill && <em>오늘</em>}
            </div>
          ))}
          {marks?.hours.map((h) => <span key={`h${h.key}`} className="ax-h" style={{ left: round1(h.left) }}>{h.text}</span>)}
          {marks?.months.map((m) => <div key={`m${m.key}`} className="ax-d" style={{ left: round1(m.left) }}><b>{m.text}</b></div>)}
          {marks?.nums.map((n) => (
            <span key={`n${n.key}`} className={"ax-n" + (n.today ? " today" : "") + dayClass(n.weekdayIndex)} style={{ left: round1(n.left) }}>{n.date}</span>
          ))}
          {marks?.now && <span className="ax-now" style={{ left: round1(marks.now.left) }}>{marks.now.text}</span>}
        </div>
        <div className="wf-body">
          <div className="wf-rows" style={ready ? { transform: `translateY(${round1(-v.y)}px)` } : undefined}>
            {ready && rows.map((row) => {
              if (row.y + ROW < v.y - 2 || row.y > v.y + H + 2) return null;
              return (
                <div key={row.key} className={"wf-row" + (row.items.some((item) => item.id === selectedId) ? " sel" : "")} style={{ top: row.y, height: ROW }}>
                  {rowFrames(row.items, x, W).map((f, k) => f && drawItem(row.items[k], f))}
                </div>
              );
            })}
          </div>
          <i className="wf-fade l" />
          <i className="wf-fade r" />
          <div className="wf-vbar" style={{ display: thumb ? "block" : "none" }}>
            <i style={thumb ? { top: (v.y / (total - H)) * (H - 8 - thumb), height: thumb } : undefined} />
          </div>
        </div>
        <div className="wf-todayedge" style={column ?? { display: "none" }} />
        <div className="wf-nowline" style={ready && nx >= 0 && nx <= W ? { left: round1(nx) } : { display: "none" }} />
      </div>
    </div>
  );
});

// The timeline view (#113 mock waterfall): the head with ‹ 오늘 › first and the range it shows
// in the middle (the title opens the day popup), the chart, and the quick add for the picked day.
// It starts on yesterday to 5 days on; the panel's month tints the days it shows, and a day picked
// there (or in the title's popup) moves it there. Tasks without a due are left out, done ones are
// dimmed (or hidden with 완료한 할 일 숨기기). 타임라인 줄 배치 (view options) lays the lanes out.
// Props from TodoContent: filteredTaskMap, categories, catsOf?, header?, renderQuickAdd(day)?,
// onTaskContextMenu(event, taskId, returnEl)?, onOpenTask(taskId)?, onToggleDone(task, row, done,
// stays)?, searchNote? (in search: "검색 결과 N개", put before the summary).
const TaskTimelineView = ({ filteredTaskMap, categories, catsOf, header, renderQuickAdd, onTaskContextMenu, onOpenTask, onToggleDone, searchNote }) => {
  const prefs = useSelector(prefsSelector);
  const timeFormat = prefs.timeFormat === "24" ? "24" : "12";
  const { pickedDay, setPickedDay, picks = 0, setShownRange } = usePickedDay();
  const { selectedTaskId, openTask, actions } = useTaskSelection();
  const today = useClock((t) => dayStart(t));
  const now = useClock((t) => Math.floor(t / 60000) * 60000);
  const day = pickedDay ?? today;
  const chart = useRef(null);
  const rootRef = useRef(null);

  const tasks = useMemo(
    () => Object.values(filteredTaskMap ?? {}).filter((t) => dueMs(t?.dueDate) !== null && !(prefs.hideDone && t.done)),
    [filteredTaskMap, prefs.hideDone]
  );
  const colorOf = useCallback((task) => {
    const mark = markCategory(taskCategories(task, categories, catsOf));
    return mark ? categoryColor(mark) : PLAIN_COLOR;
  }, [categories, catsOf]);

  // Completion (Space on a bar) as the list's; TodoContent's when given. Done tasks stay dimmed
  // where they are, so nothing falls.
  const ownComplete = useTaskCompletion((task, done, onFailed) =>
    actions?.setDone?.(task.id, done, ({ success } = {}) => {
      if (success !== false) return;
      Toast.error(done ? "완료하지 못했어요." : "완료를 취소하지 못했어요.");
      onFailed?.();
    }));
  const complete = onToggleDone ?? ownComplete;
  const open = onOpenTask ?? openTask;
  const taskMap = useRef(filteredTaskMap);
  taskMap.current = filteredTaskMap;
  const onToggle = useCallback((id) => {
    const task = taskMap.current?.[id];
    if (task) complete(task, null, !task.done, !prefs.hideDone);
  }, [complete, prefs.hideDone]);

  // The head follows the chart: its days, span and counts (the first range until it is measured).
  const [head, setHead] = useState(null);
  const shown = head ?? viewHead(tasks, addDays(day, -1), addDays(day, 6), now);
  const title = rangeTitle(shown.first, shown.last, today);
  const summary = (
    <>
      {searchNote && `${searchNote} · `}{shown.span} · {shown.open ? `남은 할 일 ${shown.open}개` : "남은 할 일이 없어요"}
      {shown.over > 0 && <> · <b>기한 지난 할 일 {shown.over}개</b></>}
    </>
  );

  // The panel's month tints the days shown (not urgent while the chart moves).
  const first = head?.first, last = head?.last;
  useEffect(() => {
    if (first === undefined) return;
    startTransition(() => setShownRange?.([first, last]));
  }, [first, last, setShownRange]);
  useEffect(() => () => setShownRange?.(null), [setShownRange]);
  // A day picked in the panel or the title's popup: the chart goes there. 오늘 also picks today
  // (as before #113) but the chart goes to now (goToday) instead.
  const seenPicks = useRef(picks);
  const todayPick = useRef(false);
  useEffect(() => {
    if (picks === seenPicks.current) return;
    seenPicks.current = picks;
    if (todayPick.current) todayPick.current = false;
    else chart.current?.goToDay(day);
  }, [picks, day]);
  const goToday = () => {
    if (day !== today) {
      todayPick.current = true;
      setPickedDay(today);
    }
    chart.current?.goToday();
  };

  // The range in the middle of the head row, or after ‹ 오늘 › when it would come near the buttons.
  const { width: paneWidth } = useElementSize(rootRef);
  const [centered, setCentered] = useState(true);
  const hasExtra = !!header?.extra;
  useLayoutEffect(() => {
    const el = rootRef.current?.querySelector(".tc-head");
    const row = el?.querySelector(".tc-row1"), nav = el?.querySelector(".tc-nav"), jump = el?.querySelector(".tc-jump");
    if (!row || !nav || !jump) return;
    const text = jump.querySelector(".tc-jump-t"), seg = el.querySelector(".tc-seg"), rowRect = row.getBoundingClientRect();
    setCentered(headerCentered({
      row: rowRect,
      nav: nav.getBoundingClientRect(),
      controls: seg ? seg.getBoundingClientRect() : { left: rowRect.right },
      // The button's own width, also while it is squeezed.
      title: jump.offsetWidth + (text ? text.scrollWidth - text.clientWidth : 0),
    }));
  }, [title, paneWidth, hasExtra]);

  const quickAdd = useMemo(() => renderQuickAdd?.(day), [renderQuickAdd, day]);

  return (
    <div className="task-timeline-view" ref={rootRef}>
      <ViewHeader
        header={header}
        title={title}
        summary={summary}
        navFirst
        centerTitle={centered}
        heading={(
          <JumpTitle
            title={title}
            tip="날짜로 가기"
            renderPopup={({ anchor, close }) => (
              <DayJump
                anchor={anchor}
                first={day}
                today={today}
                weekStart={prefs.weekStart === 1 ? 1 : 0}
                onPick={(picked) => { setPickedDay(picked); close(); }}
                onClose={close}
              />
            )}
          />
        )}
        nav={(
          <ViewNav
            prevLabel="하루 전"
            nextLabel="하루 뒤"
            prevTip="하루 전 · Shift 한 주 전"
            nextTip="하루 뒤 · Shift 한 주 뒤"
            todayTip="지금으로"
            onPrev={(event) => chart.current?.step(-1, !!event?.shiftKey)}
            onNext={(event) => chart.current?.step(1, !!event?.shiftKey)}
            onToday={goToday}
          />
        )}
      />
      <Waterfall
        apiRef={chart}
        tasks={tasks}
        flow={prefs.timelineFlow === "fill" ? "fill" : "stair"}
        colorOf={colorOf}
        today={today}
        startDay={day}
        now={now}
        selectedId={selectedTaskId}
        timeFormat={timeFormat}
        dateFormat={prefs}
        onOpen={open}
        onMenu={onTaskContextMenu}
        onToggle={onToggle}
        onHead={setHead}
      />
      {quickAdd}
    </div>
  );
};

export default TaskTimelineView;
