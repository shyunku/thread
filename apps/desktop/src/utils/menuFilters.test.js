import { TODO_MENU_ORDER, TODO_MENU_TYPE, inMenu, isSecretTask, isTimedMenu, sidebarCounts } from "./menuFilters";
import { contrastRatio, hexToHsv, hsvToHex, isLowContrast, nextPaletteColor, normalizeHex } from "./categoryColors";

const NOW = new Date(2026, 9, 21, 14, 30).getTime();
const day = (days, hour = 12) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d;
};
const t = (dueDate, extra = {}) => ({ dueDate, categories: {}, done: false, important: false, ...extra });

test("오늘 includes overdue, 다음 7일 is under 7 days with overdue, none without a due", () => {
  expect(inMenu(TODO_MENU_TYPE.TODAY, t(day(-3)), NOW)).toBe(true);
  expect(inMenu(TODO_MENU_TYPE.TODAY, t(day(0, 23)), NOW)).toBe(true);
  expect(inMenu(TODO_MENU_TYPE.TODAY, t(day(1, 0)), NOW)).toBe(false);
  expect(inMenu(TODO_MENU_TYPE.TODAY, t(null), NOW)).toBe(false);
  expect(inMenu(TODO_MENU_TYPE.NEXT_7_DAYS, t(day(-10)), NOW)).toBe(true);
  expect(inMenu(TODO_MENU_TYPE.NEXT_7_DAYS, t(day(6, 23)), NOW)).toBe(true);
  expect(inMenu(TODO_MENU_TYPE.NEXT_7_DAYS, t(day(7, 0)), NOW)).toBe(false);
  expect(inMenu(TODO_MENU_TYPE.IMPORTANT, t(null, { important: true }), NOW)).toBe(true);
  expect(inMenu(TODO_MENU_TYPE.ALL, t(null), NOW)).toBe(true);
});

test("a task is secret when any category is secret; counts skip it unless the eye is on", () => {
  const categories = { a: { secret: false }, s: { secret: true } };
  const mixed = t(day(0), { categories: { a: true, s: true } });
  expect(isSecretTask(mixed, categories)).toBe(true);
  const plain = t(day(-1), { categories: { a: true } });
  const done = t(day(0), { categories: { a: true }, done: true });
  const tasks = { mixed, plain, done };
  let { counts, overdue } = sidebarCounts(tasks, categories, { now: NOW });
  expect(counts[TODO_MENU_TYPE.ALL]).toBe(1);
  expect(counts[TODO_MENU_TYPE.TODAY]).toBe(1);
  expect(counts.a).toBe(1);
  expect(counts.s).toBeUndefined();
  expect(overdue).toBe(true);
  ({ counts } = sidebarCounts(tasks, categories, { now: NOW, showSecret: true }));
  expect(counts[TODO_MENU_TYPE.ALL]).toBe(2);
  expect(counts.a).toBe(2);
  // A hidden overdue secret task does not turn 오늘 red.
  ({ overdue } = sidebarCounts({ x: t(day(-1), { categories: { s: true } }) }, categories, { now: NOW }));
  expect(overdue).toBe(false);
});

test("palette helpers: next unused colour, hex and HSV, contrast", () => {
  expect(nextPaletteColor({})).toBe("#6294ff");
  expect(nextPaletteColor({ a: { color: "#6294FF" }, b: { color: "#4fc3d9" } })).toBe("#44c98b");
  expect(normalizeHex("ABC")).toBe("#aabbcc");
  expect(normalizeHex("nope")).toBeNull();
  const { h, s, v } = hexToHsv("#6294ff");
  expect(hsvToHex(h, s, v)).toBe("#6294ff");
  expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21);
  expect(isLowContrast("#202020")).toBe(true);
  expect(isLowContrast("#6294ff")).toBe(false);
});

test("오늘 also takes a period that has started and not ended (#109)", () => {
  const period = (startDays, endDays) => { const due = day(endDays, 18); return t(due, { startOffset: due.getTime() - day(startDays, 9).getTime() }); };
  expect(inMenu(TODO_MENU_TYPE.TODAY, period(-1, 3), NOW)).toBe(true);
  expect(inMenu(TODO_MENU_TYPE.TODAY, period(1, 3), NOW)).toBe(false);
  expect(inMenu(TODO_MENU_TYPE.TODAY, period(0, 3), NOW)).toBe(true); // starts later today
  expect(inMenu(TODO_MENU_TYPE.TODAY, period(-1, 3), day(4).getTime())).toBe(true); // over: overdue anyway
  expect(sidebarCounts({ a: period(-1, 3), b: period(1, 3) }, {}, { now: NOW }).counts[TODO_MENU_TYPE.TODAY]).toBe(1);
});

test("진행 중 takes the periods on now; 오늘 follows 진행 중인 할 일, 다음 7일 the start of what has not begun (#122)", () => {
  const period = (startDays, endDays, extra) => { const due = day(endDays, 18); return t(due, { startOffset: due.getTime() - day(startDays, 9).getTime(), ...extra }); };
  const { RUNNING, TODAY, NEXT_7_DAYS } = TODO_MENU_TYPE;
  const on = period(-1, 9), endsToday = period(-1, 0), later = period(3, 20), over = period(-4, -1), done = period(-1, 9, { done: true }), due = t(day(0, 18));
  const all = [on, endsToday, later, over, done, due];
  const menu = (id, place) => all.map((task) => inMenu(id, task, NOW, place));
  for (const place of ["today", "end", "apart"]) expect(menu(RUNNING, place)).toEqual([true, true, false, false, false, false]);
  expect(menu(TODAY, "today")).toEqual([true, true, false, true, false, true]);
  // Under the other two only what ends today.
  for (const place of ["end", "apart"]) expect(menu(TODAY, place)).toEqual([false, true, false, true, false, true]);
  expect(menu(NEXT_7_DAYS)).toEqual([false, true, true, true, false, true]);
  const { counts } = sidebarCounts(Object.assign({}, all), {}, { now: NOW, runningPlace: "end" });
  expect([counts[RUNNING], counts[TODAY], counts[NEXT_7_DAYS]]).toEqual([2, 3, 4]);
  expect(TODO_MENU_ORDER.filter(isTimedMenu)).toEqual([RUNNING, TODAY, NEXT_7_DAYS]);
});

test("a running period completed early leaves 오늘 (#109 review)", () => {
  const due = day(3, 18), done = t(due, { startOffset: due.getTime() - day(-1, 9).getTime(), done: true });
  expect(inMenu(TODO_MENU_TYPE.TODAY, done, NOW)).toBe(false);
  expect(inMenu(TODO_MENU_TYPE.TODAY, { ...done, done: false }, NOW)).toBe(true);
});
