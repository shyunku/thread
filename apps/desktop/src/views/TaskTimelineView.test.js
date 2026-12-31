import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { Provider } from "react-redux";
import { PickedDayContext, startOfDay } from "components/panel/pickedDay";
import { TaskSelectionContext } from "components/list/taskSelection";
import prefsReducer, { setPrefs } from "store/prefsSlice";
import TaskTimelineView, {
  AXIS_HEIGHT, BAR_MIN, GAP, MIN_PPH, ROW, axisMarks, barOf, barPaint, chartItem, defaultView, fillLanes, gridLines, headerCentered, itemFrame, rowFrames, spanName,
  stairCount, stairLanes, taskTip, timelineLayout, todayColumn, viewHead,
} from "./TaskTimelineView";

const NOW = new Date(2026, 9, 21, 14, 30); // Wednesday
const HOUR = 3600000, DAY = 24 * HOUR;
const at = (days, h, m = 0) => { const d = new Date(NOW); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d.getTime(); };
const endOf = (days) => at(days, 23, 59) + 59000;
const task = (id, title, dueDate, extra = {}) => ({ id, title, dueDate, done: false, categories: {}, subtasks: {}, ...extra });
const period = (id, title, start, due, extra = {}) => task(id, title, due, { startOffset: due - start, ...extra });
// 7px a character: the canvas stub below.
const measure = (text) => text.length * 7;

// The plot (840 × 600: a week at 5px an hour, 15 lanes of 36px) and the pane the view measures.
const PLOT = { width: 840, height: 600 };
let paneWidth = 1100;
const realRect = Element.prototype.getBoundingClientRect;
const realContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  Element.prototype.getBoundingClientRect = function rect() {
    if (this.classList?.contains("wf-plot")) return { ...PLOT, left: 0, top: 0, right: PLOT.width, bottom: PLOT.height };
    if (this.classList?.contains("task-timeline-view")) return { width: paneWidth, height: 800, left: 0, top: 0, right: paneWidth, bottom: 800 };
    return realRect.call(this);
  };
  HTMLCanvasElement.prototype.getContext = () => ({ font: "", measureText: (text) => ({ width: measure(text) }) });
  // jsdom has no PointerEvent; the mouse fields are what the chart reads.
  if (!window.PointerEvent) window.PointerEvent = class PointerEvent extends MouseEvent {};
});
afterAll(() => {
  Element.prototype.getBoundingClientRect = realRect;
  HTMLCanvasElement.prototype.getContext = realContext;
});

const setDone = jest.fn();
const setShownRange = jest.fn();
let picked, pick;
function Harness({ selectedTaskId = null, initialDay = NOW, ...props }) {
  const [state, setState] = useState(() => ({ day: startOfDay(initialDay), picks: 0 }));
  picked = state.day;
  pick = (d) => setState((s) => ({ day: startOfDay(d), picks: s.picks + 1 }));
  return (
    <TaskSelectionContext.Provider value={{ selectedTaskId, setSelectedTaskId: () => {}, openTask: jest.fn(), actions: { setDone } }}>
      <PickedDayContext.Provider value={{ pickedDay: state.day, setPickedDay: pick, picks: state.picks, setShownRange }}>
        <TaskTimelineView filteredTaskMap={{}} categories={{}} {...props} />
      </PickedDayContext.Provider>
    </TaskSelectionContext.Provider>
  );
}
function setup(props = {}, prefs) {
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  if (prefs) store.dispatch(setPrefs(prefs));
  return render(<Provider store={store}><Harness {...props} /></Provider>);
}
const heading = () => document.querySelector(".tc-title").textContent;
const finding = () => document.querySelector(".tc-finding").textContent;
const bar = (id) => document.querySelector(`.wf-item[data-task-id="${id}"]`);
const label = (id) => document.querySelector(`.wf-lbl[data-task-id="${id}"]`);
const frames = (ms = 1000) => act(() => { jest.advanceTimersByTime(ms); });

beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(NOW); paneWidth = 1100; setDone.mockClear(); setShownRange.mockClear(); });
afterEach(() => { jest.useRealTimers(); });

describe("bars and lanes", () => {
  test("a period, a date-only due and a due with a time (a period from an hour before it); nothing without a due", () => {
    expect(barOf(period("p", "", at(0, 9), at(1, 18)))).toEqual({ kind: "bar", a: at(0, 9), b: at(1, 18), dateOnly: false });
    expect(barOf(task("d", "", endOf(2)))).toEqual({ kind: "bar", a: at(2, 0), b: at(3, 0), dateOnly: true });
    expect(barOf(task("t", "", at(0, 16)))).toEqual({ kind: "bar", a: at(0, 15), b: at(0, 16), dateOnly: false, due: true });
    expect(barOf(task("n", "", null))).toBeNull();
    // A chosen 0:00 start (stored .001) is a period too.
    expect(barOf(period("z", "", at(1, 0) + 1, at(1, 3))).kind).toBe("bar");
  });

  test("the first range is yesterday to 5 days on across the plot", () => {
    expect(defaultView(840, startOfDay(NOW))).toEqual({ t0: at(-1, 0), span: 7 * DAY, pph: 5 });
    expect(stairCount(PLOT.height - AXIS_HEIGHT)).toBe(15);
    expect(stairCount(100)).toBe(6);
  });

  const item = (id, a, b) => ({ id, g: { kind: "bar", a: a * HOUR, b: b * HOUR } });
  const room = (i) => [i.g.a, i.g.b];
  const ids = (lanes) => lanes.map((lane) => lane.map((i) => i.id));

  test("계단 반복: each next item one lane lower, back to the top after the last", () => {
    const list = [item("a", 0, 1), item("b", 3, 4), item("c", 6, 7), item("d", 9, 10), item("e", 12, 13)];
    expect(ids(stairLanes(list, 3, room))).toEqual([["a", "d"], ["b", "e"], ["c"]]);
    // Fewer items than lanes: the empty lanes at the bottom go.
    expect(ids(stairLanes(list.slice(0, 2), 6, room))).toEqual([["a"], ["b"]]);
  });

  test("계단 반복: a lane still taken is skipped; with none free a lane is added", () => {
    const long = item("long", 0, 100);
    expect(ids(stairLanes([long, item("a", 2, 3), item("b", 5, 6), item("c", 8, 9)], 3, room))).toEqual([["long"], ["a", "c"], ["b"]]);
    // Items on a lane keep an hour apart: these three overlap, so a third lane comes.
    expect(ids(stairLanes([item("x", 0, 2), item("y", 1, 3), item("z", 2.5, 4)], 2, room))).toEqual([["x"], ["y"], ["z"]]);
  });

  test("빈 자리에 채우기: each item on the first lane where it fits", () => {
    const list = [item("a", 0, 1), item("b", 0, 1), item("c", 3, 4), item("d", 1.5, 2.5), item("e", 2, 5)];
    expect(ids(fillLanes(list, room))).toEqual([["a", "c"], ["b", "e"], ["d"]]);
  });

  test("the layout keeps room for a name outside a short bar, at the first zoom", () => {
    const tasks = [task("a", "아주 긴 이름의 할 일입니다", at(0, 9)), task("b", "다음", at(0, 12)), task("c", "그다음", at(1, 12))];
    const items = tasks.map((t) => chartItem(t, measure));
    // 5px an hour: a's name (15 characters, 105px) needs 27 hours after its due.
    const fill = timelineLayout(items, { flow: "fill", width: 840, height: 553 });
    expect(fill.map((row) => [row.key, row.y, row.items.map((i) => i.id)])).toEqual([["fill0", 0, ["a"]], ["fill1", ROW, ["b", "c"]]]);
    const stair = timelineLayout(items, { flow: "stair", width: 840, height: 553 });
    expect(stair.map((row) => row.items.map((i) => i.id))).toEqual([["a"], ["b"], ["c"]]);
  });

  test("chart items: the name's width with the repeat mark and 하루", () => {
    expect(chartItem(task("a", "회의", at(0, 9)), measure, "#4fc3d9")).toMatchObject({ labelW: 14, color: "#4fc3d9", repeat: false });
    // + the repeat mark (4px apart, 12px) + 하루 (4px apart, its text and 4px each side).
    expect(chartItem(task("b", "회의", endOf(0), { repeatPeriod: "week" }), measure).labelW).toBe(14 + (4 + 12) + (4 + 14 + 8));
  });
});

describe("a bar in a frame", () => {
  const x = (t) => t; // times in px here
  const bar = (a, b, labelW = 50) => ({ g: { kind: "bar", a, b }, labelW });
  const due = (a, b, labelW = 50) => ({ g: { kind: "bar", a, b, due: true }, labelW });

  test("the name inside when it fits, else 9px after the bar, or 9px before it without room after", () => {
    expect(itemFrame(bar(100, 300), x, 800)).toEqual({ left: 100, width: 200, clipL: false, clipR: false, inner: true, glyph: false, label: null, marks: 2 });
    expect(itemFrame(bar(100, 130), x, 800)).toMatchObject({ inner: false, label: { left: 139, maxWidth: 655, before: false } });
    // The lane's next item starts at 160: the name stops 8px before it, so it goes in front.
    expect(itemFrame(bar(100, 130), x, 800, 160)).toMatchObject({ label: { left: 37, maxWidth: 54, before: true } });
    // A bar touching the right edge has its name in front of it.
    expect(itemFrame(bar(700, 760), x, 800)).toMatchObject({ inner: false, label: { left: 637, maxWidth: 54, before: true } });
  });

  test("a side the plot cuts is square (clipped); a cut name inside starts with ◂; off the plot nothing", () => {
    expect(itemFrame(bar(700, 900), x, 800)).toMatchObject({ left: 700, width: 101, clipL: false, clipR: true, inner: true, label: null });
    expect(itemFrame(bar(-100, 150), x, 800)).toMatchObject({ left: -1, width: 151, clipL: true, clipR: false, inner: true, glyph: true });
    expect(itemFrame(bar(-500, 1500), x, 800)).toMatchObject({ clipL: true, clipR: true });
    expect(itemFrame(bar(900, 950), x, 800)).toBeNull();
    expect(itemFrame(bar(-200, -10), x, 800)).toBeNull();
    // A bar with less than 2px in view leaves its name out.
    expect(itemFrame(bar(-200, 1), x, 800)).toMatchObject({ inner: false, label: null });
    expect(itemFrame(bar(-200, 2), x, 800)).toMatchObject({ inner: false, label: { left: 11, before: false } });
  });

  test("#122 short bars are 6px; a name has the room its lane leaves, on the side with more, and none under 26px", () => {
    expect(itemFrame(bar(400, 401), x, 800)).toMatchObject({ left: 400, width: 6, label: { left: 415 } });
    // Next to both neighbours: 40px after it, 20px before it, so it is cut after it.
    expect(itemFrame(bar(100, 110), x, 800, 167, 63)).toMatchObject({ label: { left: 119, maxWidth: 40, before: false } });
    // More room before it: cut there, 8px after the neighbour.
    expect(itemFrame(bar(100, 110), x, 800, 140, 43)).toMatchObject({ label: { left: 51, maxWidth: 40, before: true } });
    expect(itemFrame(bar(100, 110), x, 800, 140, 75)).toMatchObject({ label: null });
  });

  test("#122 a lane's names never run into each other's bars or names", () => {
    // Four items close together, as when zoomed out.
    const items = [due(100, 102, 80), bar(150, 160, 120), due(230, 232, 60), bar(238, 500, 40), bar(520, 526, 90)];
    const frames = rowFrames(items, x, 600);
    const boxes = frames.flatMap((f, k) => [
      [f.left, f.left + f.width],
      ...(f.label ? [[f.label.left, f.label.left + Math.min(items[k].labelW + 4, f.label.maxWidth)]] : []),
    ]).sort((a, b) => a[0] - b[0]);
    for (let k = 1; k < boxes.length; k++) expect(boxes[k][0]).toBeGreaterThanOrEqual(boxes[k - 1][1]);
    expect(frames.filter((f) => f.label || f.inner).length).toBeGreaterThan(2);
    // Off the plot: null, and it takes no room.
    expect(rowFrames([bar(-50, -10), bar(20, 30)], x, 600)[0]).toBeNull();
  });

  test("#122 a name that fits nowhere whole is cut inside its own bar when that has the most room", () => {
    // Back to back, 86px bars: 68px inside, next to nothing on either side.
    expect(itemFrame(bar(200, 286, 100), x, 800, 300, 190)).toMatchObject({ inner: true, glyph: false, label: null, marks: 0 });
    // More room after it than inside: cut there.
    expect(itemFrame(bar(200, 250, 100), x, 800, 340, 190)).toMatchObject({ inner: false, label: { left: 259, maxWidth: 73, before: false } });
    // The whole name before it still comes first.
    expect(itemFrame(bar(200, 286, 100), x, 800, 300, 60)).toMatchObject({ inner: false, label: { left: 87, maxWidth: 104, before: true } });
  });

  test("#122 the marks give way before the name does: 하루 first, then the repeat mark", () => {
    const item = { ...bar(100, 106, 40 + 16 + 30), repeatW: 16, chipW: 30 };
    const at = (next) => itemFrame(item, x, 800, next, 90);
    expect(at(300)).toMatchObject({ marks: 2, label: { left: 115 } });
    expect(at(115 + 60 + 8)).toMatchObject({ marks: 1, label: { left: 115, maxWidth: 60 } });
    expect(at(115 + 44 + 8)).toMatchObject({ marks: 0, label: { maxWidth: 44 } });
    expect(at(115 + 32 + 8)).toMatchObject({ marks: 0, label: { maxWidth: 32 } });
    expect(at(115 + 29 + 8)).toMatchObject({ marks: null, label: null });
    // In front of its bar the line without its marks still ends at the bar.
    expect(itemFrame(item, x, 800, 110, 28)).toMatchObject({ marks: 0, label: { left: 47, maxWidth: 44, before: true } });
    // A short name shows whole or not at all.
    expect(itemFrame(bar(100, 106, 20), x, 800, 115 + 24 + 8, 90)).toMatchObject({ label: { maxWidth: 24 } });
    expect(itemFrame(bar(100, 106, 20), x, 800, 115 + 23 + 8, 90)).toMatchObject({ label: null });
  });

  test("#115 a bar cut by the right edge keeps its name inside while it can be read there (#122), else has it in front", () => {
    expect(itemFrame(bar(750, 900), x, 800)).toMatchObject({ left: 750, width: 51, clipR: true, inner: true, label: null });
    // A date-only due a day wide, zoomed out: 9px inside are no name.
    expect(itemFrame(bar(772, 799), x, 800)).toMatchObject({ inner: false, label: { left: 709, before: true } });
    expect(itemFrame(bar(790, 900), x, 800)).toEqual({ left: 790, width: 11, clipL: false, clipR: true, inner: false, glyph: false, label: { left: 727, maxWidth: 54, before: true }, marks: 2 });
  });

  test("#115 a due: a period bar ending at it (6px at least), its name inside, after it or, at the right edge, before it", () => {
    expect(itemFrame(due(340, 400), x, 800)).toEqual({ left: 340, width: 60, clipL: false, clipR: false, inner: false, glyph: false, label: { left: 409, maxWidth: 385, before: false }, marks: 2 });
    expect(itemFrame(due(395, 400), x, 800)).toMatchObject({ left: 394, width: 6 });
    expect(itemFrame(due(700, 760), x, 800)).toMatchObject({ inner: false, label: { left: 637, maxWidth: 54, before: true } });
    // Within 30px of the right edge with room to read it: the name inside (cut), as a period's.
    expect(itemFrame(due(720, 780), x, 800)).toMatchObject({ inner: true, label: null });
    // Zoomed in, its name fits inside.
    expect(itemFrame(due(100, 300), x, 800)).toMatchObject({ left: 100, width: 200, inner: true, label: null });
    // Mostly cut by the right edge: the name in front of it.
    expect(itemFrame(due(785, 845), x, 800)).toMatchObject({ left: 785, width: 16, clipR: true, inner: false, label: { left: 722, maxWidth: 54, before: true } });
    expect(itemFrame(due(795, 815), x, 800)).toMatchObject({ left: 795, width: 6, clipR: true, label: { left: 732, before: true } });
    expect(itemFrame(due(-80, -1), x, 800)).toBeNull();
  });

  test("#118 paint: soft fill and a 1px line in one colour on all four sides; a date-only due softer", () => {
    const c = "#4fc3d9";
    expect(barPaint(c, false)).toEqual({ background: `${c}38`, boxShadow: `inset 0 0 0 1px ${c}99` });
    expect(barPaint(c, true)).toEqual({ background: `${c}14`, boxShadow: `inset 0 0 0 1px ${c}66` });
  });
});

describe("axis and head", () => {
  const today = startOfDay(NOW);

  test("the axis at the first zoom: dates with short weekdays, 오늘 as a pill, the month on the first day, 12-hour ticks, 지금", () => {
    const marks = axisMarks({ t0: at(-1, 0), pph: 5, width: 840, today, now: NOW.getTime(), timeFormat: "12", measure });
    expect(marks.days.map((d) => `${d.month}|${d.date}|${d.weekday}|${d.pill ? "오늘" : ""}`)).toEqual([
      "10월|20|화|", "|21|수|오늘", "|22|목|", "|23|금|", "|24|토|", "|25|일|", "|26|월|",
    ]);
    expect(marks.days[0].left).toBe(8);
    expect(marks.hours.map((h) => h.text)).toEqual(Array(7).fill("오후 12시"));
    expect(marks.now).toEqual({ left: 192.5, text: "지금 오후 2:30" });
    const h24 = axisMarks({ t0: at(-1, 0), pph: 5, width: 840, today, now: NOW.getTime(), timeFormat: "24", measure });
    expect(h24.hours[0].text).toBe("12:00");
    expect(h24.now.text).toBe("지금 14:30");
  });

  // #115: a day's label is the first of month + date + weekday (+ 오늘), date + weekday (+ 오늘),
  // date + 오늘, the date alone (today's filled) that keeps 8px from both ends of its day. Today is
  // the 1st of December here; 7px a character, 오늘 12px wider, a filled date 8px, 5px between.
  describe("#115 the day labels fit their days", () => {
    const dec1 = new Date(2026, 11, 1).getTime();
    const days = (t0, pxDay) => axisMarks({ t0, pph: pxDay / 24, width: 840, today: dec1, now: dec1, timeFormat: "12", measure }).days;
    const text = (d) => `${d.month ? `${d.month} ` : ""}${d.date}${d.weekday ? ` ${d.weekday}` : ""}${d.pill ? " 오늘" : ""}${d.tight ? " (filled)" : ""}`;
    const labels = (t0, pxDay, n = 3) => days(t0, pxDay).slice(0, n).map(text);
    const nov30 = new Date(2026, 10, 30).getTime(), dec1At = (h) => new Date(2026, 11, 1, h).getTime();

    test("today on the 1st: its month while it fits (110px), dropped first (90px), full weekdays from 150px", () => {
      expect(labels(nov30, 110, 8)).toEqual(["11월 30 월", "12월 1 화 오늘", "2 수", "3 목", "4 금", "5 토", "6 일", "7 월"]);
      // 21 + 7 + 7 + 26 + 15 = 76px in 110 − 16: it fits.
      expect(days(nov30, 110)[1]).toMatchObject({ left: 118, fit: 0 });
      expect(labels(nov30, 90)).toEqual(["11월 30 월", "1 화 오늘", "2 수"]);
      expect(days(nov30, 90)[1].fit).toBe(1);
      expect(labels(nov30, 160)).toEqual(["11월 30 월요일", "12월 1 화요일 오늘", "2 수요일"]);
      // The month on every day from 220px a day.
      expect(labels(nov30, 220)).toEqual(["11월 30 월요일", "12월 1 화요일 오늘", "12월 2 수요일"]);
    });

    test("the 1st partly shown (the first day): shorter labels from 8px in, the filled date last", () => {
      expect(labels(dec1At(10), 160, 2)).toEqual(["12월 1 화 오늘", "2 수요일"]);
      expect(labels(dec1At(10), 110, 2)).toEqual(["1 오늘", "2 수"]);
      expect(days(dec1At(10), 110)[0]).toMatchObject({ left: 8, fit: 2 });
      expect(labels(dec1At(10), 90, 2)).toEqual(["1 (filled)", "2 수"]);
      // Even that too wide: it ends 8px before the next day, sliding out with its day.
      const out = days(dec1At(20), 110);
      expect(text(out[0])).toBe("1 (filled)");
      expect(out[0].left).toBeCloseTo(110 / 6 - 8 - 15, 5);
      expect(out[1].left).toBeCloseTo(110 / 6 + 8, 5);
    });

    test("a new year: its 1st with the year while it fits", () => {
      const dec30 = new Date(2026, 11, 30).getTime();
      expect(labels(dec30, 110)).toEqual(["12월 30 수", "31 목", "2027년 1월 1 금"]);
      expect(labels(dec30, 90)).toEqual(["12월 30 수", "31 목", "1 금"]);
    });
  });

  test("#115 today's column and the grid lines on whole pixels", () => {
    // 7 minutes past yesterday 0:00 at 5px an hour: today from 119.4px to 239.4px.
    const frame = { t0: at(-1, 0, 7), pph: 5, width: 840, today };
    expect(todayColumn(frame)).toEqual({ left: 119, width: 120 });
    const lines = gridLines(frame);
    expect(lines.find((l) => l.cls === "gt")).toMatchObject({ left: 119, width: 120 });
    expect(lines.filter((l) => l.cls === "gd").slice(0, 3).map((l) => l.left)).toEqual([-1, 119, 239]);
    expect(lines.filter((l) => l.cls === "gh")[0].left).toBe(59);
    expect(lines.every((l) => Number.isInteger(l.left))).toBe(true);
    expect(gridLines({ ...frame, pph: 0.6 }).every((l) => Number.isInteger(l.left))).toBe(true);
    expect(todayColumn({ ...frame, t0: at(1, 0) })).toBeNull();
  });

  test("zoomed out (under 15px a day) the axis has months and the Sundays' numbers; in close the hours", () => {
    const wide = axisMarks({ t0: at(-1, 0), pph: 0.6, width: 840, today, now: NOW.getTime(), timeFormat: "12", measure });
    expect(wide.days).toEqual([]);
    expect(wide.months.map((m) => m.text)).toEqual(["10월", "11월", "12월"]);
    expect(wide.nums.map((n) => n.date)).toEqual([21, 25, 1, 8, 15, 22, 29, 6, 13]);
    const close = axisMarks({ t0: at(0, 12), pph: 400, width: 840, today, now: NOW.getTime(), timeFormat: "12", measure });
    expect(close.days.map((d) => `${d.month} ${d.date} ${d.weekday}`)).toEqual(["10월 21 수요일"]);
    expect(close.hours.slice(0, 4).map((h) => h.text)).toEqual(["오전 11:45", "오후 12시", "오후 12:15", "오후 12:30"]);
  });

  test("the head: the days shown, the span, open tasks due in it and overdue ones", () => {
    const tasks = [task("a", "", at(-2, 9)), task("b", "", at(0, 16)), task("c", "", at(3, 9), { done: true }), task("d", "", at(9, 9))];
    expect(viewHead(tasks, at(-1, 0), at(6, 0), NOW.getTime())).toEqual({ first: at(-1, 0), last: at(5, 0), span: "7일", open: 1, over: 1 });
    expect([spanName(18 * HOUR), spanName(36 * HOUR), spanName(20 * DAY), spanName(42 * DAY)]).toEqual(["18시간", "2일", "20일", "6주"]);
  });

  test("the range stays in the middle while it keeps 12px from ‹ 오늘 › and the buttons", () => {
    const head = (rowWidth, controls, title) => headerCentered({ row: { left: 0, width: rowWidth }, nav: { right: 120 }, controls: { left: controls }, title });
    expect(head(1000, 880, 300)).toBe(true);
    expect(head(1000, 880, 760)).toBe(false);
    expect(head(700, 520, 300)).toBe(true);
    expect(head(700, 520, 320)).toBe(false);
  });

  test("the tooltip: the name, the time as the settings write it, the repeat and 중요", () => {
    const now = NOW.getTime();
    expect(taskTip(period("p", "디자인 리뷰", at(0, 14), at(0, 17)), "12", now)).toBe("디자인 리뷰 · 오후 2시 ~ 5시");
    expect(taskTip(task("t", "보고서", at(1, 9), { important: true }), "24", now)).toBe("보고서 · 내일 09:00 · 중요");
    expect(taskTip(task("w", "분리수거", endOf(2), { repeatPeriod: "week" }), "12", now)).toBe("분리수거 · 금 하루 끝 · 매주 금요일");
    expect(taskTip(task("f", "시험", at(12, 9)), "12", now, { dateSep: "ymd" })).toBe("시험 · 11월 2일 오전 9시");
  });
});

describe("the view", () => {
  const tasks = () => ({
    p: period("p", "학회", at(0, 9), at(1, 18), { categories: { c1: true } }),
    d: task("d", "보고서", at(0, 16), { important: true }),
    o: task("o", "세금 납부", endOf(2)),
    late: task("late", "회신", at(0, 9)),
    done: task("done", "끝난 일", at(1, 10), { done: true }),
    none: task("none", "기한 없음", null),
  });
  const categories = { c1: { id: "c1", title: "업무", color: "#4fc3d9" } };

  test("head: ‹ 오늘 › first, the first range and its summary; the panel's month gets the days", () => {
    const { container } = setup({ filteredTaskMap: tasks(), categories });
    const row = container.querySelector(".tc-row1");
    expect(row.firstElementChild).toHaveClass("tc-nav");
    expect(heading()).toBe("10월 20일 – 26일");
    expect(finding()).toBe("7일 · 남은 할 일 4개 · 기한 지난 할 일 1개");
    expect(screen.getByRole("button", { name: "오늘" })).toHaveAttribute("data-tip", "지금으로");
    expect(screen.getByRole("button", { name: "하루 전" })).toHaveAttribute("data-tip", "하루 전 · Shift 한 주 전");
    expect(setShownRange).toHaveBeenLastCalledWith([at(-1, 0), at(5, 0)]);
  });

  test("bars: a period, a due drawn as a period, a date-only day with 하루; 중요 in yellow, done dimmed, no due left out", () => {
    setup({ filteredTaskMap: tasks(), categories });
    // 5px an hour from yesterday 0:00.
    expect(bar("p")).toHaveClass("wf-bar");
    expect(bar("p").style.left).toBe("165px");
    expect(bar("p").style.width).toBe("165px");
    expect(bar("p")).toHaveTextContent("학회");
    expect(bar("p").style.boxShadow).toBe("inset 0 0 0 1px #4fc3d999");
    // A due: a period's bar (the same line, 4px corners) 6px back from it, its name after it.
    expect(bar("d")).toHaveClass("wf-bar", "due", "bare");
    expect([bar("d").style.left, bar("d").style.width]).toEqual(["194px", "6px"]);
    expect(bar("d").style.boxShadow).toBe("inset 0 0 0 1px #7f8a9c99");
    expect(label("d").style.left).toBe("209px");
    expect(label("d").querySelector(".wf-t")).toHaveClass("imp");
    // An overdue one's name stays red.
    expect(label("late")).toHaveClass("over");
    expect(bar("late")).toHaveClass("over");
    expect(label("d")).not.toHaveClass("over");
    expect(bar("o")).toHaveClass("wf-bar", "donly");
    expect(bar("o")).toHaveTextContent("세금 납부하루");
    expect(bar("done")).toHaveClass("dim");
    expect(bar("none")).toBeNull();
    expect(bar("p")).toHaveAttribute("data-tip", "학회 · 10.21 ~ 10.22");
  });

  test("#114 sizes: 36px lanes, a 12px repeat mark; #115 today's column under the bars and its edges over them", () => {
    expect([ROW, GAP, BAR_MIN]).toEqual([36, 9, 6]);
    // #122: zoomed out as far as it goes, a 765px plot shows 4 weeks.
    expect(765 / MIN_PPH / 24).toBeCloseTo(28);
    setup({ filteredTaskMap: { ...tasks(), r: task("r", "분리수거", endOf(1), { repeatPeriod: "week" }) }, categories });
    const rows = [...document.querySelectorAll(".wf-row")];
    expect(rows.length).toBeGreaterThan(2);
    for (const row of rows) {
      expect(row.style.height).toBe("36px");
      expect(parseFloat(row.style.top) % 36).toBe(0);
    }
    expect(bar("r").querySelector(".wf-ic svg")).toHaveAttribute("width", "12");
    // Today (5px an hour from yesterday 0:00): 120px from the left, a day wide, the fill under the
    // bars and the edges (with the lighter fill) over them.
    const today = document.querySelector(".wf-grid .gt"), edges = document.querySelector(".wf-plot > .wf-todayedge");
    expect([today.style.left, today.style.width]).toEqual(["120px", "120px"]);
    expect([edges.style.left, edges.style.width, edges.style.display]).toEqual(["120px", "120px", ""]);
    // A week on, today is off the plot.
    fireEvent.click(screen.getByRole("button", { name: "하루 뒤" }), { shiftKey: true });
    frames();
    expect(document.querySelector(".wf-grid .gt")).toBeNull();
    expect(document.querySelector(".wf-todayedge").style.display).toBe("none");
  });

  test("완료한 할 일 숨기기 leaves the done tasks out", () => {
    setup({ filteredTaskMap: tasks(), categories }, { hideDone: true });
    expect(bar("done")).toBeNull();
    expect(bar("d")).not.toBeNull();
  });

  test("lanes: 계단 반복 by default, 빈 자리에 채우기 from the view options", () => {
    const map = { a: task("a", "가", at(0, 9)), b: task("b", "나", at(2, 9)), c: task("c", "다", at(4, 9)) };
    const lanes = () => [...document.querySelectorAll(".wf-row")].map((row) => [...row.querySelectorAll(".wf-item")].map((el) => el.dataset.taskId));
    const { unmount } = setup({ filteredTaskMap: map });
    expect(lanes()).toEqual([["a"], ["b"], ["c"]]);
    unmount();
    setup({ filteredTaskMap: map }, { timelineFlow: "fill" });
    expect(lanes()).toEqual([["a", "b", "c"]]);
  });

  test("a click opens the task, a right click its menu, the selected one is outlined", () => {
    const onOpenTask = jest.fn(), onTaskContextMenu = jest.fn();
    setup({ filteredTaskMap: tasks(), categories, onOpenTask, onTaskContextMenu, selectedTaskId: "d" });
    expect(bar("d")).toHaveClass("sel");
    expect(bar("d").closest(".wf-row")).toHaveClass("sel");
    fireEvent.click(label("d"));
    expect(onOpenTask).toHaveBeenCalledWith("d");
    // Focus goes back to the bar after the menu.
    fireEvent.contextMenu(label("d"), { clientX: 10, clientY: 20 });
    expect(onTaskContextMenu).toHaveBeenCalledWith(expect.anything(), "d", bar("d"));
  });

  test("#118 a done task fades without its selection ring: the ring is an element of its own", () => {
    const { unmount } = setup({ filteredTaskMap: tasks(), categories, selectedTaskId: "done" });
    const ring = bar("done").nextElementSibling;
    expect(bar("done")).toHaveClass("dim", "sel");
    expect(ring).toHaveClass("wf-ring", "on");
    expect([ring.style.left, ring.style.width]).toEqual([bar("done").style.left, bar("done").style.width]);
    // Only done bars have one.
    expect(document.querySelectorAll(".wf-ring")).toHaveLength(1);
    unmount();
    setup({ filteredTaskMap: tasks(), categories, selectedTaskId: "d" });
    expect(bar("done").nextElementSibling).toHaveClass("wf-ring");
    expect(bar("done").nextElementSibling).not.toHaveClass("on");
  });

  test("keys on a bar: Enter opens, Space completes (it stays), the arrows go to the next task", () => {
    const onOpenTask = jest.fn(), onToggleDone = jest.fn();
    const map = tasks();
    setup({ filteredTaskMap: map, categories, onOpenTask, onToggleDone });
    bar("p").focus();
    fireEvent.keyDown(bar("p"), { key: "Enter" });
    expect(onOpenTask).toHaveBeenCalledWith("p");
    fireEvent.keyDown(bar("p"), { key: " " });
    expect(onToggleDone).toHaveBeenCalledWith(map.p, null, true, true);
    fireEvent.keyDown(bar("done"), { key: " " });
    expect(onToggleDone).toHaveBeenLastCalledWith(map.done, null, false, true);
    // By start: late (8:00 ~ 9:00), p (9:00), d (15:00 ~ 16:00).
    bar("late").focus();
    fireEvent.keyDown(bar("late"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(bar("p"));
    fireEvent.keyDown(bar("p"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(bar("d"));
    fireEvent.keyDown(bar("d"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(bar("p"));
  });

  test("without onToggleDone the view completes through the selection actions", () => {
    setup({ filteredTaskMap: { a: task("a", "보고서", at(0, 16)) } });
    fireEvent.keyDown(bar("a"), { key: " " });
    act(() => { jest.advanceTimersByTime(1000); });
    expect(setDone).toHaveBeenCalledWith("a", true, expect.any(Function));
  });

  test("a drag moves in time; the click ending it opens nothing", () => {
    const onOpenTask = jest.fn();
    setup({ filteredTaskMap: tasks(), categories, onOpenTask });
    fireEvent.pointerDown(bar("p"), { button: 0, clientX: 300, clientY: 100 });
    act(() => { window.dispatchEvent(new PointerEvent("pointermove", { clientX: 180, clientY: 100 })); });
    frames(50);
    expect(document.querySelector(".wf")).toHaveClass("dragging");
    act(() => { window.dispatchEvent(new PointerEvent("pointerup", { clientX: 180, clientY: 100 })); });
    fireEvent.click(bar("p"));
    expect(onOpenTask).not.toHaveBeenCalled();
    frames();
    // 120px is a day at 5px an hour.
    expect(heading()).toBe("10월 21일 – 27일");
    expect(bar("p").style.left).toBe("45px");
    expect(document.querySelector(".wf")).not.toHaveClass("dragging");
    // A press without a move is a click.
    fireEvent.pointerDown(bar("p"), { button: 0, clientX: 100, clientY: 100 });
    act(() => { window.dispatchEvent(new PointerEvent("pointerup", { clientX: 101, clientY: 100 })); });
    fireEvent.click(bar("p"));
    expect(onOpenTask).toHaveBeenCalledWith("p");
  });

  test("the wheel zooms around the mouse with easing", () => {
    setup({ filteredTaskMap: tasks(), categories });
    fireEvent.wheel(document.querySelector(".wf-plot"), { deltaY: -400, clientX: 420 });
    frames(40);
    const mid = parseFloat(bar("p").style.width);
    expect(mid).toBeGreaterThan(165);
    frames(1000);
    // 5px × e^0.64 an hour; the time under the mouse (10/23 12:00) stays put.
    expect(heading()).toBe("10월 21일 – 25일");
    expect(finding()).toMatch(/^4일 · /);
    expect(parseFloat(bar("p").style.width)).toBeGreaterThan(mid);
  });

  test("‹ › move a day (a week with Shift) and 오늘 goes back, easing there", () => {
    setup({ filteredTaskMap: tasks(), categories });
    fireEvent.click(screen.getByRole("button", { name: "하루 뒤" }));
    frames();
    expect(heading()).toBe("10월 21일 – 27일");
    fireEvent.click(screen.getByRole("button", { name: "하루 전" }), { shiftKey: true });
    frames();
    expect(heading()).toBe("10월 14일 – 20일");
    expect(setShownRange).toHaveBeenLastCalledWith([at(-7, 0), at(-1, 0)]);
    fireEvent.click(screen.getByRole("button", { name: "오늘" }));
    frames();
    expect(heading()).toBe("10월 20일 – 26일");
    // Quick presses add up: the next step starts where the glide under way ends.
    fireEvent.click(screen.getByRole("button", { name: "하루 뒤" }));
    frames(100);
    fireEvent.click(screen.getByRole("button", { name: "하루 뒤" }));
    frames();
    expect(heading()).toBe("10월 22일 – 28일");
  });

  test("a day picked in the panel or the title's popup: the chart goes there, also for the same day again", () => {
    setup({ filteredTaskMap: tasks(), categories }, { weekStart: 1 });
    act(() => pick(at(10, 0)));
    frames();
    expect(heading()).toBe("10월 30일 – 11월 5일");
    fireEvent.click(screen.getByRole("button", { name: "하루 뒤" }));
    frames();
    act(() => pick(at(10, 0)));
    frames();
    expect(heading()).toBe("10월 30일 – 11월 5일");
    // The title opens the month with the picked day; a day there is picked.
    const title = screen.getByRole("button", { name: "10월 30일 – 11월 5일" });
    expect(title).toHaveAttribute("data-tip", "날짜로 가기");
    fireEvent.click(title);
    const pop = screen.getByRole("dialog", { name: "날짜로 가기" });
    expect(within(pop).getByRole("button", { name: "10월 31일 토요일" })).toHaveClass("picked");
    fireEvent.click(within(pop).getByRole("button", { name: "10월 28일 수요일" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(picked).toBe(at(7, 0));
    frames();
    expect(heading()).toBe("10월 27일 – 11월 2일");
    fireEvent.click(screen.getByRole("button", { name: "10월 27일 – 11월 2일" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "오늘로" }));
    frames();
    expect(picked).toBe(startOfDay(NOW));
    expect(heading()).toBe("10월 20일 – 26일");
  });

  test("a day picked more than a year on is still reached", () => {
    setup({ filteredTaskMap: tasks(), categories });
    act(() => pick(at(500, 0)));
    frames();
    expect(heading()).toBe("2028년 3월 3일 – 9일");
  });

  test("the view opens on a day picked before; 오늘 picks today again and goes to now", () => {
    setup({ filteredTaskMap: tasks(), categories, initialDay: at(10, 0) });
    expect(heading()).toBe("10월 30일 – 11월 5일");
    fireEvent.click(screen.getByRole("button", { name: "오늘" }));
    frames();
    expect(picked).toBe(startOfDay(NOW));
    expect(heading()).toBe("10월 20일 – 26일");
  });

  test("the quick add gets the picked day; in search the summary says it shows the results", () => {
    const renderQuickAdd = jest.fn((day) => <div data-testid="qa">{day}</div>);
    setup({ renderQuickAdd, searchNote: "검색 결과 2개", filteredTaskMap: { a: task("a", "보고서", at(0, 18)) } });
    expect(screen.getByTestId("qa")).toHaveTextContent(String(startOfDay(NOW)));
    expect(finding()).toMatch(/^검색 결과 2개 · 7일 · 남은 할 일 1개$/);
    act(() => pick(at(3, 0)));
    expect(screen.getByTestId("qa")).toHaveTextContent(String(at(3, 0)));
  });

  test("leaving the view clears the panel's tint", () => {
    const { unmount } = setup();
    unmount();
    expect(setShownRange).toHaveBeenLastCalledWith(null);
  });
});
