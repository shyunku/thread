import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Provider } from "react-redux";
import prefsReducer from "store/prefsSlice";
import Toast from "molecules/Toast";
import IpcSender from "utils/IpcSender";
import { setPhotoNoticeHandler } from "../photo/photoStore";
import { TODO_MENU_TYPE } from "utils/menuFilters";
import QuickAdd, { buildQuickTask, quickAddDefaults } from "./QuickAdd";

const NOW = new Date(2026, 9, 21, 14, 30); // Wednesday
const endOf = (d) => { const x = new Date(d); x.setHours(23, 59, 59, 0); return x.getTime(); };
const cats = [{ id: "work", title: "업무", color: "#6294ff" }, { id: "diary", title: "일기", color: "#e57ad6", secret: true }];

beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(NOW); });
afterEach(() => { jest.useRealTimers(); });

function setup(defaults, props = {}) {
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  const onAdd = jest.fn();
  const view = render(<Provider store={store}><QuickAdd defaults={defaults} categories={cats} onAdd={onAdd} {...props} /></Provider>);
  return { onAdd, ...view, input: screen.getByRole("textbox", { name: "새 할 일" }) };
}
const chipOf = (name) => screen.getByRole("button", { name }).closest(".qa-chip");
const type = (input, value) => { fireEvent.change(input, { target: { value } }); fireEvent.keyDown(input, { key: "Enter" }); };

test("defaults follow the screen", () => {
  const work = { id: "work", default: false, secret: false };
  const diary = { id: "diary", default: false, secret: true };
  expect(quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL, now: NOW })).toEqual({ due: null, start: null, repeat: null, categoryIds: [], important: false });
  expect(quickAddDefaults({ menuType: TODO_MENU_TYPE.TODAY, now: NOW }).due).toBe(endOf(NOW));
  expect(quickAddDefaults({ menuType: TODO_MENU_TYPE.IMPORTANT, now: NOW }).important).toBe(true);
  // 다음 7일 starts at today too; no star where it cannot be stored.
  expect(quickAddDefaults({ menuType: TODO_MENU_TYPE.NEXT_7_DAYS, now: NOW }).due).toBe(endOf(NOW));
  expect(quickAddDefaults({ menuType: TODO_MENU_TYPE.IMPORTANT, now: NOW, canStar: false }).important).toBe(false);
  expect(quickAddDefaults({ menuType: "work", category: work }).categoryIds).toEqual(["work"]);
  expect(quickAddDefaults({ menuType: "diary", category: diary }).categoryIds).toEqual([]);
  expect(quickAddDefaults({ menuType: "diary", category: diary, secretUnlocked: true }).categoryIds).toEqual(["diary"]);
  // Calendar / timeline: the picked day, also over 오늘's today.
  const picked = new Date(2026, 9, 30, 8);
  // 진행 중: a period over today, so the new task is in it; another picked day as it is (#122).
  const start = new Date(2026, 9, 21).getTime();
  expect(quickAddDefaults({ menuType: TODO_MENU_TYPE.RUNNING, now: NOW })).toMatchObject({ due: endOf(NOW), start });
  expect(quickAddDefaults({ menuType: TODO_MENU_TYPE.RUNNING, day: picked, now: NOW })).toMatchObject({ due: endOf(picked), start: null });
  expect(quickAddDefaults({ menuType: TODO_MENU_TYPE.TODAY, day: picked, now: NOW }).due).toBe(endOf(picked));
});

test("the task carries the due, the repeat with its anchor, the categories and the star in one entity", () => {
  const due = new Date(2026, 9, 25, 20).getTime();
  const entity = buildQuickTask("회의", { due, repeat: "week", categoryIds: ["work", "diary"], important: true }).toEntity();
  expect(entity).toMatchObject({ title: "회의", due_date: due, repeat_period: "week", repeat_start_at: due, categories: { work: true, diary: true }, important: true, done: false });
  // No due, no repeat.
  expect(buildQuickTask("x", { due: null, repeat: "day" }).toEntity()).toMatchObject({ due_date: null, repeat_period: null });
});

test("Enter adds (empty and IME composition ignored), then the chips go back to the defaults", () => {
  const { onAdd, input } = setup({ due: endOf(NOW), repeat: null, categoryIds: ["work"], important: false });
  expect(input).toHaveAttribute("placeholder", "할 일 추가");
  expect(chipOf("기한 10.21")).toHaveClass("on");
  expect(chipOf("카테고리 업무")).toHaveClass("on");
  type(input, "   ");
  expect(onAdd).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "운동" } });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
  expect(onAdd).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "중요" }));
  expect(screen.getByRole("button", { name: "중요" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onAdd).toHaveBeenCalledTimes(1);
  expect(onAdd.mock.calls[0][0].toEntity()).toMatchObject({ title: "운동", due_date: endOf(NOW), categories: { work: true }, important: true });
  expect(input).toHaveValue("");
  expect(screen.getByRole("button", { name: "중요" })).toHaveAttribute("aria-pressed", "false");
});

test("날짜 opens the date picker above the bar; 정하기 sets the chip", () => {
  const { onAdd, input } = setup(quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL }));
  fireEvent.click(screen.getByRole("button", { name: "기한 정하기" }));
  const picker = screen.getByRole("dialog", { name: "기한 정하기" });
  fireEvent.click(screen.getByRole("button", { name: "내일" }));
  fireEvent.click(screen.getByRole("switch", { name: "시간" }));
  fireEvent.change(screen.getByRole("textbox", { name: "시" }), { target: { value: "9" } }); // 오후 from 11:59
  fireEvent.change(screen.getByRole("textbox", { name: "분" }), { target: { value: "00" } });
  fireEvent.click(screen.getByRole("button", { name: "정하기" }));
  expect(picker).not.toBeInTheDocument();
  expect(chipOf("기한 10.22 오후 9시")).toHaveClass("on");
  type(input, "산책");
  expect(onAdd.mock.calls[0][0].toEntity().due_date).toBe(new Date(2026, 9, 22, 21).getTime());
});

test("a repeat chosen without a date makes today's end of day the due", () => {
  const { onAdd, input } = setup(quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL }));
  fireEvent.click(screen.getByRole("button", { name: "반복 정하기" }));
  fireEvent.click(screen.getByRole("radio", { name: /매월 21일/ }));
  expect(screen.getByRole("button", { name: "반복 매월 21일" })).toHaveClass("on");
  expect(screen.getByRole("button", { name: "기한 10.21" })).toBeInTheDocument();
  type(input, "관리비");
  expect(onAdd.mock.calls[0][0].toEntity()).toMatchObject({ due_date: endOf(NOW), repeat_period: "month", repeat_start_at: endOf(NOW) });
});

test("진행 중: a repeat chosen after the date was cleared brings the period back, so the task is in the menu (#122)", () => {
  const { onAdd, input } = setup(quickAddDefaults({ menuType: TODO_MENU_TYPE.RUNNING }));
  fireEvent.click(screen.getByRole("button", { name: "날짜 빼기" }));
  fireEvent.click(screen.getByRole("button", { name: "반복 정하기" }));
  fireEvent.click(screen.getByRole("radio", { name: /매월 21일/ }));
  type(input, "관리비");
  const entity = onAdd.mock.calls[0][0].toEntity();
  expect(entity).toMatchObject({ due_date: endOf(NOW), start_offset: endOf(NOW) - new Date(2026, 9, 21).getTime(), repeat_period: "month" });
});

test("categories: several at once from the picker", () => {
  const { onAdd, input } = setup(quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL }));
  fireEvent.click(screen.getByRole("button", { name: "카테고리 고르기" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /업무/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /일기/ }));
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(screen.getByRole("button", { name: "카테고리 업무" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "카테고리 일기" })).toBeInTheDocument();
  type(input, "정리");
  expect(onAdd.mock.calls[0][0].toEntity().categories).toEqual({ work: true, diary: true });
});

test("Ctrl+N focuses the field", () => {
  const { input } = setup(quickAddDefaults({}));
  expect(input).not.toHaveFocus();
  fireEvent.keyDown(window, { key: "n", ctrlKey: true });
  expect(input).toHaveFocus();
  input.blur();
  // The Korean layout reports "ㅜ"; the key's place is still KeyN.
  fireEvent.keyDown(window, { key: "ㅜ", code: "KeyN", ctrlKey: true });
  expect(input).toHaveFocus();
});

test("chip ×: the date goes (also the screen's default, and the repeat with it); each category goes", () => {
  const { onAdd, input } = setup({ due: endOf(NOW), repeat: "day", categoryIds: ["work", "diary"], important: false });
  expect(chipOf("기한 10.21")).toHaveClass("has-x");
  expect(screen.getByRole("button", { name: "날짜 빼기" })).toHaveAttribute("data-tip", "날짜 빼기");
  fireEvent.click(screen.getByRole("button", { name: "날짜 빼기" }));
  expect(screen.getByRole("button", { name: "기한 정하기" })).not.toHaveClass("on");
  expect(screen.getByRole("button", { name: "반복 정하기" })).not.toHaveClass("on");
  expect(screen.queryByRole("button", { name: "날짜 빼기" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "카테고리 빼기: 업무" }));
  expect(screen.queryByRole("button", { name: "카테고리 업무" })).toBeNull();
  expect(screen.getByRole("button", { name: "카테고리 일기" })).toBeInTheDocument();
  expect(input).toHaveFocus();
  type(input, "기한 없이");
  expect(onAdd.mock.calls[0][0].toEntity()).toMatchObject({ due_date: null, repeat_period: null, categories: { diary: true } });
  // Adding starts the chips over from the screen's defaults; picking a date sets it again.
  expect(chipOf("기한 10.21")).toHaveClass("on");
  fireEvent.click(screen.getByRole("button", { name: "날짜 빼기" }));
  fireEvent.click(screen.getByRole("button", { name: "기한 정하기" }));
  fireEvent.click(screen.getByRole("button", { name: "내일" }));
  fireEvent.click(screen.getByRole("button", { name: "정하기" }));
  expect(chipOf("기한 10.22")).toHaveClass("on");
});

test("a new day moves untouched chips only; a new screen starts them over", () => {
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  const day = (d) => quickAddDefaults({ menuType: TODO_MENU_TYPE.TODAY, now: d });
  const tomorrow = new Date(2026, 9, 22, 0, 0, 1);
  const ui = (defaults, contextKey) => <Provider store={store}><QuickAdd defaults={defaults} contextKey={contextKey} categories={cats} /></Provider>;
  const { rerender } = render(ui(day(NOW), "today"));
  // Untouched: follows the new day.
  rerender(ui(day(tomorrow), "today"));
  expect(screen.getByRole("button", { name: "기한 10.22" })).toBeInTheDocument();
  // Changed (×): stays through midnight.
  fireEvent.click(screen.getByRole("button", { name: "날짜 빼기" }));
  rerender(ui(day(new Date(2026, 9, 23, 0, 0, 1)), "today"));
  expect(screen.getByRole("button", { name: "기한 정하기" })).toBeInTheDocument();
  // Another screen: the chips start over.
  rerender(ui(day(new Date(2026, 9, 23, 0, 0, 1)), "next7"));
  expect(screen.getByRole("button", { name: "기한 10.23" })).toBeInTheDocument();
});

test("another picked day on the same screen moves only the untouched date; chosen chips stay", () => {
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  const onAdd = jest.fn();
  const day = (d) => quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL, day: d, now: NOW });
  const ui = (defaults) => <Provider store={store}><QuickAdd defaults={defaults} contextKey="all|calendar" categories={cats} onAdd={onAdd} /></Provider>;
  const { rerender } = render(ui(day(new Date(2026, 9, 23))));
  fireEvent.click(screen.getByRole("button", { name: "카테고리 고르기" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /업무/ }));
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  rerender(ui(day(new Date(2026, 9, 27))));
  expect(screen.getByRole("button", { name: "기한 10.27" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "카테고리 업무" })).toBeInTheDocument();
  // A date the user picked stays too.
  fireEvent.click(screen.getByRole("button", { name: "기한 10.27" }));
  fireEvent.click(screen.getByRole("button", { name: "내일" }));
  fireEvent.click(screen.getByRole("button", { name: "정하기" }));
  rerender(ui(day(new Date(2026, 9, 29))));
  expect(screen.getByRole("button", { name: "기한 10.22" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "카테고리 업무" })).toBeInTheDocument();
});

test("중요 is left out where the star cannot be stored", () => {
  const { onAdd, input } = setup({ due: null, repeat: null, categoryIds: [], important: true }, { canStar: false });
  expect(screen.queryByRole("button", { name: "중요" })).toBeNull();
  type(input, "별 없음");
  expect(onAdd.mock.calls[0][0].toEntity().important).toBe(false);
});

test("a period from the picker is one chip and goes in the new task; the title reads no dates (#109)", () => {
  const { onAdd, input } = setup(quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL }));
  fireEvent.click(screen.getByRole("button", { name: "기한 정하기" }));
  const text = screen.getByRole("textbox", { name: "날짜 직접 입력" });
  fireEvent.change(text, { target: { value: "11/20~11/23" } });
  fireEvent.keyDown(text, { key: "Enter" }); // fills the fields
  fireEvent.keyDown(text, { key: "Enter" }); // the empty field applies
  expect(chipOf("기간 11.20 ~ 11.23")).toHaveClass("on");
  type(input, "워크숍 내일부터 금요일까지");
  const entity = onAdd.mock.calls[0][0].toEntity();
  const due = new Date(2026, 10, 23, 23, 59, 59).getTime();
  expect(entity).toMatchObject({ title: "워크숍 내일부터 금요일까지", due_date: due, start_offset: due - new Date(2026, 10, 20).getTime() });
  // ×: no date and no period.
  fireEvent.click(screen.getByRole("button", { name: "기한 정하기" }));
  fireEvent.change(screen.getByRole("textbox", { name: "날짜 직접 입력" }), { target: { value: "내일~모레" } });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "날짜 직접 입력" }), { key: "Enter" });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "날짜 직접 입력" }), { key: "Enter" });
  fireEvent.click(screen.getByRole("button", { name: "날짜 빼기" }));
  expect(screen.getByRole("button", { name: "기한 정하기" })).toBeInTheDocument();
  expect(buildQuickTask("x", { due: null, start: 123 }).toEntity()).toMatchObject({ due_date: null, start_offset: 0 });
});

test("a picked period does not follow another picked day by its end (#109 review)", () => {
  const day = (d) => quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL, day: d, now: NOW });
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  const onAdd = jest.fn();
  const ui = (defaults) => <Provider store={store}><QuickAdd defaults={defaults} contextKey="all|calendar" categories={cats} onAdd={onAdd} /></Provider>;
  const { rerender } = render(ui(day(new Date(2026, 9, 25))));
  fireEvent.click(screen.getByRole("button", { name: "기한 10.25" }));
  fireEvent.click(document.querySelector(".dp-fields .dp-fd"));
  fireEvent.click(document.querySelector('[data-day="2026-10-22"]'));
  fireEvent.click(screen.getByRole("button", { name: "정하기" }));
  rerender(ui(day(new Date(2026, 9, 29))));
  rerender(ui(day(new Date(2026, 9, 20))));
  expect(chipOf("기간 10.22 ~ 10.25")).toHaveClass("on");
  type(screen.getByRole("textbox", { name: "새 할 일" }), "x");
  const due = new Date(2026, 9, 25, 23, 59, 59).getTime();
  expect(onAdd.mock.calls[0][0].toEntity()).toMatchObject({ due_date: due, start_offset: due - new Date(2026, 9, 22).getTime() });
  // An untouched date still follows the picked day.
  rerender(ui(day(new Date(2026, 9, 27))));
  expect(chipOf("기한 10.27")).toHaveClass("on");
});

test("the picker's 12h | 24h is its own and kept for the next opening; the chip stays on 시각 형식 (#113)", () => {
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  render(<Provider store={store}><QuickAdd defaults={quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL })} categories={cats} /></Provider>);
  const openPicker = () => fireEvent.click(screen.getByRole("button", { name: /^기한 / }));
  const toggle = (name) => within(screen.getByRole("group", { name: "날짜 고르기 시간 형식" })).getByRole("button", { name });
  fireEvent.click(screen.getByRole("button", { name: "기한 정하기" }));
  fireEvent.click(screen.getByRole("button", { name: "내일" }));
  fireEvent.click(screen.getByRole("switch", { name: "시간" }));
  expect(toggle("12h")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "오후" })).toBeInTheDocument();
  fireEvent.click(toggle("24h"));
  // At once: no 오전/오후, the hour in 24h.
  expect(toggle("24h")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("button", { name: "오후" })).toBeNull();
  expect(screen.getByRole("textbox", { name: "시" })).toHaveValue("23");
  fireEvent.change(screen.getByRole("textbox", { name: "시" }), { target: { value: "21" } });
  fireEvent.change(screen.getByRole("textbox", { name: "분" }), { target: { value: "00" } });
  expect(document.querySelector(".dp-sum")).toHaveTextContent("10.22 (목) 21:00");
  fireEvent.click(screen.getByRole("button", { name: "정하기" }));
  // The chip and 시각 형식 are not changed.
  expect(chipOf("기한 10.22 오후 9시")).toHaveClass("on");
  expect(store.getState().prefs).toMatchObject({ timeFormat: "12", pickerTimeFormat: "24" });
  // Opened again: still 24h.
  openPicker();
  expect(toggle("24h")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("textbox", { name: "시" })).toHaveValue("21");
});

test("the chip follows the date setting: 년 월 일 and its shortened period (#113)", () => {
  const store = configureStore({ reducer: { prefs: prefsReducer }, preloadedState: { prefs: { dateSep: "ymd" } } });
  const draft = { due: new Date(2026, 11, 9, 23, 59, 59).getTime(), start: new Date(2026, 11, 7).getTime() };
  const ui = (defaults) => <Provider store={store}><QuickAdd defaults={defaults} categories={cats} /></Provider>;
  const { rerender } = render(ui({ ...quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL }), ...draft }));
  expect(chipOf("기간 12월 7일 ~ 9일")).toHaveClass("on");
  rerender(ui({ ...quickAddDefaults({ menuType: TODO_MENU_TYPE.ALL }), due: new Date(2027, 2, 1, 19).getTime(), start: null }));
  expect(chipOf("기한 27년 3월 1일 오후 7시")).toHaveClass("on");
});

test("a start not before the end is left out, the end kept (#109 review)", () => {
  const due = new Date(2026, 9, 25, 18).getTime();
  expect(buildQuickTask("x", { due, start: due + 1000 }).toEntity()).toMatchObject({ due_date: due, start_offset: 0 });
  expect(buildQuickTask("x", { due, start: due }).toEntity()).toMatchObject({ due_date: due, start_offset: 0 });
});

/* ------------------------------ Photos (#114) ------------------------------ */
const picture = (name) => new File([new Uint8Array([1, 2])], name, { type: "image/png" });
const clipboard = (files, text = "") => ({
  items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
  getData: (type) => (type === "text/plain" || type === "text" ? text : ""),
});
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });

describe("pasted photos", () => {
  let prepare, seq;
  beforeEach(() => {
    seq = 0;
    prepare = jest.spyOn(require("utils/photoImage"), "preparePhoto").mockImplementation(async (file) => ({ name: file.name, full: {}, preview: {} }));
    IpcSender.photo = {
      stage: jest.fn((images, _options, callback) => callback({ success: true, data: images.map((image) => {
        const id = `qa${++seq}`;
        return { photoId: id, stageId: id, state: "ready", photo: { id, name: image.name, size: 210 * 1024, width: 1280, height: 960, added_at: 1 } };
      }) })),
      discard: jest.fn((_ids, callback) => callback({ success: true, data: true })),
      image: jest.fn((id, _options, callback) => callback({ success: true, data: { photoId: id, url: `data:image/jpeg;base64,${id}`, variant: "preview" } })),
    };
  });
  afterEach(() => {
    prepare.mockRestore();
    delete IpcSender.photo;
  });

  test("chips on their own line above the input; × discards one; adding puts the rest into the new task", async () => {
    const { onAdd, input, container } = setup({ due: null, repeat: null, categoryIds: [], important: false });
    expect(container.querySelector(".qa-phline")).toBeNull();
    fireEvent.paste(input, { clipboardData: clipboard([picture("예약 문자.png"), picture("공연 포스터.png")]) });
    await settle();
    expect(IpcSender.photo.stage).toHaveBeenCalledWith([expect.objectContaining({ name: "예약 문자.png" }), expect.objectContaining({ name: "공연 포스터.png" })], {}, expect.any(Function));
    const line = container.querySelector(".tc-quick > .qa-phline");
    expect(line.nextElementSibling).toHaveClass("qa-in");
    expect([...line.querySelectorAll(".qpc")].map((chip) => chip.textContent)).toEqual(["예약 문자.png210KB", "공연 포스터.png210KB"]);
    expect(line.querySelector(".qpc .th img")).toHaveAttribute("src", "data:image/jpeg;base64,qa1");
    // The chip opens the viewer; the quick add's photos have no task yet.
    fireEvent.click(screen.getByRole("button", { name: "사진 크게 보기: 공연 포스터.png" }));
    const viewer = screen.getByRole("dialog", { name: "사진 크게 보기: 공연 포스터.png" });
    expect(viewer.querySelector(".pv-ttl")).toHaveTextContent("새 할 일에 붙일 사진2 / 2");
    fireEvent.click(within(viewer).getByRole("button", { name: "닫기" }));
    fireEvent.click(screen.getByRole("button", { name: "사진 빼기: 예약 문자.png" }));
    expect(IpcSender.photo.discard).toHaveBeenCalledWith(["qa1"], expect.any(Function));
    expect(container.querySelectorAll(".qpc")).toHaveLength(1);
    type(input, "공연 예매");
    expect(onAdd.mock.calls[0][0].toEntity()).toMatchObject({ title: "공연 예매", photos: [{ stage: "qa2" }] });
    expect(container.querySelector(".qa-phline")).toBeNull();
  });

  test("사진 삭제 in the viewer takes the chip out with the undo notice; 되돌리기 puts it back where it was, else it is discarded", async () => {
    const notices = [];
    setPhotoNoticeHandler((info) => { notices.push(info); return jest.fn(); });
    const { container, input } = setup({ due: null, repeat: null, categoryIds: [], important: false });
    fireEvent.paste(input, { clipboardData: clipboard([picture("a.png"), picture("b.png"), picture("c.png")]) });
    await settle();
    const names = () => [...container.querySelectorAll(".qpc .nm")].map((el) => el.textContent);
    fireEvent.click(screen.getByRole("button", { name: "사진 크게 보기: b.png" }));
    let viewer = screen.getByRole("dialog", { name: "사진 크게 보기: b.png" });
    fireEvent.click(within(viewer).getByRole("button", { name: "사진 삭제" }));
    expect(names()).toEqual(["a.png", "c.png"]);
    viewer = screen.getByRole("dialog", { name: /사진 크게 보기/ });
    expect(viewer.querySelector(".pv-cap")).toHaveTextContent("c.png");
    expect(notices[0]).toMatchObject({ count: 1, taskId: null });
    act(() => notices[0].undo());
    act(() => notices[0].onEnd(true));
    expect(names()).toEqual(["a.png", "b.png", "c.png"]);
    // The viewer is back on the photo put back.
    expect(viewer.querySelector(".pv-cap")).toHaveTextContent("b.png");
    expect(IpcSender.photo.discard).not.toHaveBeenCalled();
    // Not taken back: discarded once the notice is over.
    fireEvent.click(within(viewer).getByRole("button", { name: "사진 삭제" }));
    expect(names()).toEqual(["a.png", "c.png"]);
    expect(IpcSender.photo.discard).not.toHaveBeenCalled();
    act(() => notices[1].onEnd(false));
    expect(IpcSender.photo.discard).toHaveBeenCalledWith(["qa2"], expect.any(Function));
    setPhotoNoticeHandler(null);
  });

  test("a paste with text stays a text paste; past 8 photos the rest is left out with a word", async () => {
    const warn = jest.spyOn(Toast, "warn").mockImplementation(() => {});
    const { input, container } = setup({ due: null, repeat: null, categoryIds: [], important: false });
    fireEvent.paste(input, { clipboardData: clipboard([picture("표.png")], "이름	값") });
    await settle();
    expect(IpcSender.photo.stage).not.toHaveBeenCalled();
    fireEvent.paste(input, { clipboardData: clipboard(Array.from({ length: 9 }, (_, i) => picture(`${i}.png`))) });
    await settle();
    expect(IpcSender.photo.stage.mock.calls[0][0]).toHaveLength(8);
    expect(warn).toHaveBeenCalledWith("8장이 넘는 1장은 빼고 붙였어요.");
    expect(container.querySelectorAll(".qpc")).toHaveLength(8);
    fireEvent.paste(input, { clipboardData: clipboard([picture("more.png")]) });
    await settle();
    expect(warn).toHaveBeenLastCalledWith("사진은 할 일 하나에 8장까지 붙일 수 있어요.");
    expect(IpcSender.photo.stage).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  test("a refused picture says why and stages nothing", async () => {
    prepare.mockImplementation(async () => { throw Error("PHOTO_UNSUPPORTED"); });
    const error = jest.spyOn(Toast, "error").mockImplementation(() => {});
    const { input } = setup({ due: null, repeat: null, categoryIds: [], important: false });
    fireEvent.paste(input, { clipboardData: clipboard([picture("x.png")]) });
    await settle();
    expect(error).toHaveBeenCalledWith("붙일 수 없는 형식의 사진이에요.");
    expect(IpcSender.photo.stage).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

test("staged photos go into the task as stages", () => {
  expect(buildQuickTask("x", { due: null }, ["a1", "b2"]).toEntity().photos).toEqual([{ stage: "a1" }, { stage: "b2" }]);
  expect(buildQuickTask("x", { due: null }).toEntity().photos).toEqual([]);
});
