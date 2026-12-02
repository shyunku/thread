import { buildQuickTask } from "../list/QuickAdd";
import { aiDateText, aiDrafts, dueFrom, entriesOf, startFrom } from "./aiTasks";

// The AI mode's answer as the quick add stores it (#114.5): dates, periods, repeats, categories and
// the chips the user picked.
const NOW = new Date(2026, 11, 2, 14, 30).getTime(); // Wednesday
const ms = (y, m, d, h = 23, mi = 59, s = 59) => new Date(y, m - 1, d, h, mi, s, 0).getTime();
const task = (extra = {}) => ({ title: "치과 정기 검진", due: null, start: null, repeat: null, categoryIds: [], important: false, memo: "", subtasks: [], ...extra });
const NONE = { due: null, start: null, repeat: null, categoryIds: [], important: false };

test("dates map to the stored fields: a day without a time is its end, a start without one 00:00, a chosen 00:00 start .001", () => {
  expect(dueFrom({ date: "2026-12-08", time: "15:00" })).toBe(ms(2026, 12, 8, 15, 0, 0));
  expect(dueFrom({ date: "2026-12-08", time: null })).toBe(ms(2026, 12, 8));
  expect(dueFrom(null)).toBeNull();
  expect(dueFrom({ date: "bad" })).toBeNull();
  expect(startFrom({ date: "2026-12-07", time: null })).toBe(new Date(2026, 11, 7).getTime());
  expect(startFrom({ date: "2026-12-07", time: "00:00" })).toBe(new Date(2026, 11, 7).getTime() + 1);
  expect(startFrom({ date: "2026-12-07", time: "09:30" })).toBe(new Date(2026, 11, 7, 9, 30).getTime());
});

test("the AI's values when no chip was changed; screen defaults fill in where it found nothing", () => {
  const ai = [
    task({ due: { date: "2026-12-08", time: "15:00" }, categoryIds: ["home"], memo: "보험증 챙기기", subtasks: ["접수", ""] }),
    task({ title: "독서", repeat: "week" }),
  ];
  const [one, two] = aiDrafts(ai, { draft: NONE, base: NONE }, ["home", "work"]);
  expect(one).toMatchObject({ on: true, title: "치과 정기 검진", due: ms(2026, 12, 8, 15, 0, 0), start: null, repeat: null, categoryIds: ["home"], important: false, memo: "보험증 챙기기", subtasks: ["접수", ""] });
  // A repeat needs a due.
  expect(two).toMatchObject({ due: null, repeat: null });
  // 오늘: today's date when the AI found none; a category screen's category stays with the AI's.
  const today = { ...NONE, due: ms(2026, 12, 2), categoryIds: ["work"], important: true };
  const [a, b] = aiDrafts(ai, { draft: today, base: today }, ["home", "work"]);
  expect([a.due, a.categoryIds, a.important]).toEqual([ms(2026, 12, 8, 15, 0, 0), ["work", "home"], true]);
  expect([b.due, b.repeat]).toEqual([ms(2026, 12, 2), "week"]);
  // A category that cannot be chosen (a secret one while locked) is dropped.
  expect(aiDrafts([task({ categoryIds: ["diary", "home"] })], { draft: NONE, base: NONE }, ["home"])[0].categoryIds).toEqual(["home"]);
});

test("chips the user changed win over the AI for every task", () => {
  const ai = [
    task({ due: { date: "2026-12-08", time: "15:00" }, start: { date: "2026-12-07", time: null }, repeat: "month", categoryIds: ["home"], important: false }),
    task({ title: "회식", due: { date: "2026-12-11", time: "12:00" }, categoryIds: ["work"], important: true }),
  ];
  const draft = { due: ms(2026, 12, 4, 10, 0, 0), start: null, repeat: "week", categoryIds: ["study"], important: false };
  const base = { ...NONE, important: true };
  const drafts = aiDrafts(ai, { draft, base }, ["home", "work", "study"]);
  for (const d of drafts) {
    expect(d).toMatchObject({ due: ms(2026, 12, 4, 10, 0, 0), start: null, repeat: "week", categoryIds: ["study"], important: false });
  }
  // A picked period wins as a whole.
  const period = { ...NONE, due: ms(2026, 12, 9), start: new Date(2026, 11, 7).getTime() };
  expect(aiDrafts(ai, { draft: period, base: NONE })[1]).toMatchObject({ due: ms(2026, 12, 9), start: new Date(2026, 11, 7).getTime() });
  // Unchanged chips leave the AI's period.
  expect(aiDrafts(ai, { draft: NONE, base: NONE })[0]).toMatchObject({ start: new Date(2026, 11, 7).getTime(), repeat: "month" });
});

test("entries: the included drafts as tasks with memo and subtasks; the star only where it can be stored", () => {
  const drafts = aiDrafts([
    task({ due: { date: "2026-12-08", time: "15:00" }, start: { date: "2026-12-08", time: "14:00" }, repeat: "week", categoryIds: ["home"], important: true, memo: "보험증", subtasks: [" 접수 ", "", "결제"] }),
    task({ title: "빼는 할 일" }),
    task({ title: "   " }),
  ], { draft: NONE, base: NONE });
  drafts[1].on = false;
  const entries = entriesOf(drafts, buildQuickTask, true);
  expect(entries).toHaveLength(1);
  expect(entries[0].subtasks).toEqual(["접수", "결제"]);
  expect(entries[0].task.toEntity()).toMatchObject({
    title: "치과 정기 검진", memo: "보험증", due_date: ms(2026, 12, 8, 15, 0, 0), start_offset: 3600000, repeat_period: "week",
    repeat_start_at: ms(2026, 12, 8, 15, 0, 0), categories: { home: true }, important: true,
  });
  expect(entriesOf(drafts, buildQuickTask, false)[0].task.important).toBe(false);
});

test("the confirm window's date text names the weekday", () => {
  expect(aiDateText(ms(2026, 12, 8, 15, 0, 0), null, "12", undefined, NOW)).toBe("12.08 (화) 오후 3시");
  expect(aiDateText(ms(2026, 12, 7), null, "12", undefined, NOW)).toBe("12.07 (월)");
  expect(aiDateText(ms(2026, 12, 9), new Date(2026, 11, 7).getTime(), "12", undefined, NOW)).toBe("12.07 (월) ~ 12.09 (수)");
  expect(aiDateText(ms(2026, 12, 8, 12, 0, 0), new Date(2026, 11, 8, 10).getTime(), "24", undefined, NOW)).toBe("12.08 (화) 10:00 ~ 12:00");
  expect(aiDateText(null, null)).toBe("");
});
