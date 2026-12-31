import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Provider } from "react-redux";
import TodoContent from "./TodoContent";
import Task from "../objects/Task";
import Subtask from "../objects/Subtask";
import Category from "../objects/Category";
import IpcSender from "../utils/IpcSender";
import { fromSyncV2View } from "../utils/syncV2View";
import prefsReducer, { setPrefs } from "../store/prefsSlice";
import { SecretSessionProvider, useSecretSession } from "../hooks/useSecretSession";
import { useTaskSelection } from "./list/taskSelection";
import Toast from "../molecules/Toast";
import { HomeLayoutContext, layoutForWidth } from "../layouts/homeLayoutContext";
import { OPEN_TASK_EVENT, deletePhotos, photoTaskInfo } from "./photo/photoStore";

let mockContext;
jest.mock("react-router-dom", () => ({ useOutletContext: () => mockContext }));
jest.mock("../utils/IpcSender", () => {
  const groups = {};
  return {
    req: new Proxy(
      {},
      {
        get: (_, group) => {
          if (!groups[group])
            groups[group] = new Proxy(
              {},
              {
                get: (methods, method) => {
                  if (!methods[method])
                    methods[method] = jest.fn((...args) => {
                      const callback = args.find((value) => typeof value === "function");
                      callback?.({ success: true, data: [] });
                    });
                  return methods[method];
                },
              }
            );
          return groups[group];
        },
      }
    ),
    vault: { verifyUser: jest.fn(), onLocked: () => () => {} },
    onAll: jest.fn(),
    offAll: jest.fn(),
    off: jest.fn(),
  };
});

const NOW = new Date(2026, 9, 21, 14, 30); // Wednesday
const at = (days, h, m = 0) => { const d = new Date(NOW); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d; };
let store, publicCategory, secretCategory;

function makeTask(id, title, due, extra = {}) {
  const task = new Task(title, due);
  task.id = id;
  Object.assign(task, extra);
  return task;
}

const answerSuccess = (...args) => args.find((value) => typeof value === "function")?.({ success: true, data: [] });
const ANSWERED = {
  category: ["createCategory"],
  task: ["addTask", "deleteTask", "updateTaskDone", "restoreTask", "restoreSubtask", "undoRecurringCompletion", "createSubtask",
    "deleteSubtask", "updateSubtaskDone", "updateTaskTitle", "updateTaskMemo", "updateTaskDueDate", "addTaskCategory", "deleteTaskCategory",
    "updateTaskRepeatPeriod", "updateTaskImportant", "duplicateTask", "updateSubtaskTitle", "updateSubtaskDueDate"],
};
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  jest.clearAllMocks();
  // Answers set by one test (a refusal, an answer held back) must not reach the next.
  for (const [group, methods] of Object.entries(ANSWERED)) {
    for (const method of methods) IpcSender.req[group][method].mockReset().mockImplementation(answerSuccess);
  }
  IpcSender.vault.verifyUser.mockImplementation((input, cb) => cb({ success: true, data: input.method === "os" ? { verified: true, method: "os" } : { verified: false, method: "password", code: "PASSWORD_REJECTED", osAvailable: true, passwordAvailable: true } }));
  publicCategory = new Category("개발");
  publicCategory.id = "public";
  publicCategory.color = "#44c98b";
  secretCategory = new Category("비공개", true);
  secretCategory.id = "secret";
  secretCategory.color = "#e57ad6";
  const first = makeTask("first", "리뷰 준비", at(0, 18), { memo: "문서 초안" });
  first.addCategory(publicCategory);
  const second = makeTask("second", "배포 완료", null, { done: true });
  const secret = makeTask("secret-task", "비공개 작업", at(1, 9));
  secret.addCategory(secretCategory);
  const repeat = makeTask("repeat", "운동", at(0, 21), { repeatPeriod: "day" });
  const chain = [first, second, secret, repeat];
  chain.forEach((t, i) => { t.prev = chain[i - 1] ?? null; t.next = chain[i + 1] ?? null; });
  store = configureStore({ reducer: { prefs: prefsReducer } });
  mockContext = {
    selectedTodoMenuType: "모든 할일",
    category: { title: "모든 할일", default: true },
    addPromise: jest.fn(),
    searchQuery: "",
    syncStatus: { protocolVersion: 3 },
    states: {
      taskMap: { first, second, "secret-task": secret, repeat },
      categories: { public: publicCategory, secret: secretCategory },
    },
  };
});
afterEach(() => {
  act(() => { jest.runOnlyPendingTimers(); });
  jest.useRealTimers();
  document.querySelectorAll(".task-row.fall").forEach((el) => el.remove());
});

let selectionProbe;
let secretProbe;
function Probe() {
  selectionProbe = useTaskSelection();
  secretProbe = useSecretSession();
  return null;
}
// The top-bar lock (SecretLock) opens: Hello, then 확인.
async function unlockSecrets() {
  await act(async () => { secretProbe.unlock(); });
  fireEvent.click(screen.getByRole("button", { name: "확인" }));
  await act(async () => {});
}
const ui = () => (
  <Provider store={store}>
    <SecretSessionProvider uid="fixture">
      <TodoContent><Probe /></TodoContent>
    </SecretSessionProvider>
  </Provider>
);
const view = () => render(ui());
const row = (container, id) => container.querySelector(`[data-task-id="${id}"]`);
const rowIds = (container) => [...container.querySelectorAll(".task-row")].map((r) => r.dataset.taskId);

test("header: title, summary with the overdue count, and the view switch in every menu (no split view)", () => {
  const { container, rerender } = view();
  expect(screen.getByRole("heading", { name: "모든 할 일" })).toBeInTheDocument();
  expect(container.querySelector(".tc-finding")).toHaveTextContent("남은 할 일 2개");
  expect(screen.queryByRole("button", { name: "전체 4" })).toBeNull();
  expect(screen.queryByRole("button", { name: "기한 순" })).toBeNull();
  act(() => { jest.setSystemTime(at(0, 18, 30)); jest.advanceTimersByTime(1000); });
  expect(container.querySelector(".tc-finding")).toHaveTextContent("남은 할 일 2개 · 기한 지남 1개");
  mockContext = { ...mockContext, selectedTodoMenuType: "오늘의 할일", category: { title: "오늘의 할일", default: true } };
  rerender(ui());
  expect(screen.getByRole("heading", { name: "오늘" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "캘린더" }));
  expect(container.querySelector(".task-view.calendar")).not.toBeNull();
  expect(container.querySelector(".task-view.list")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "타임라인" }));
  expect(container.querySelector(".task-timeline-view")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "목록" }));
  expect(container.querySelector(".task-view.list")).not.toBeNull();
});

test("secret tasks: hidden while locked, shown everywhere once the lock opens, with the shield", async () => {
  const { container } = view();
  expect(row(container, "secret-task")).toBeNull();
  // The lock is in the top bar now, not in the header.
  expect(screen.queryByRole("button", { name: /비밀 카테고리/ })).toBeNull();
  await unlockSecrets();
  expect(row(container, "secret-task")).not.toBeNull();
  expect(row(container, "secret-task").querySelector(".meta .shield")).not.toBeNull();
  act(() => secretProbe.lock());
  expect(row(container, "secret-task")).toBeNull();
});

test("a locked secret category shows the locked state, which unlocks", async () => {
  mockContext = { ...mockContext, selectedTodoMenuType: "secret", category: secretCategory };
  const { container } = view();
  expect(screen.getByText("이 카테고리는 잠겨 있어요")).toBeInTheDocument();
  expect(container.querySelector(".tc-finding")).toHaveTextContent("비밀 카테고리");
  expect(screen.queryByRole("textbox", { name: "새 할 일" })).toBeNull();
  expect(screen.queryByRole("button", { name: /비밀 카테고리 보기/ })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Windows Hello로 열기" })); });
  fireEvent.click(screen.getByRole("button", { name: "확인" }));
  await act(async () => {});
  expect(rowIds(container)).toEqual(["secret-task"]);
  // Inside its own category the secret name shows; the quick add starts with it.
  expect(row(container, "secret-task").querySelector(".meta .cat b")).toHaveTextContent("비공개");
  expect(screen.getByRole("button", { name: "카테고리 비공개" })).toBeInTheDocument();
});

test("search covers every task whatever the menu and groups the results", () => {
  mockContext = { ...mockContext, selectedTodoMenuType: "오늘의 할일", category: { title: "오늘의 할일", default: true } };
  const { container, rerender } = view();
  mockContext = { ...mockContext, searchQuery: "문서" };
  rerender(ui());
  expect(screen.getByRole("heading", { name: "검색" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "메모에서 1개" })).toBeInTheDocument();
  expect(screen.getByText("제목 0개 · 메모 1개 · 카테고리 0개")).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "새 할 일" })).toBeNull();
  // Not due today and done: still found from 오늘.
  mockContext = { ...mockContext, searchQuery: "배포" };
  rerender(ui());
  expect(rowIds(container)).toEqual(["second"]);
  mockContext = { ...mockContext, searchQuery: "개발" };
  rerender(ui());
  expect(rowIds(container)).toEqual(["first"]);
});

test("search while locked leaves secret tasks and secret category names out; unlocked they are plain results", async () => {
  const { container, rerender } = view();
  mockContext = { ...mockContext, searchQuery: "비공개" };
  rerender(ui());
  expect(rowIds(container)).toEqual([]);
  expect(screen.getByText("제목 0개 · 메모 0개 · 카테고리 0개")).toBeInTheDocument();
  await unlockSecrets();
  expect(rowIds(container)).toEqual(["secret-task"]);
  expect(row(container, "secret-task")).not.toHaveClass("hidden-hit");
  fireEvent.click(row(container, "secret-task"));
  expect(selectionProbe.selectedTaskId).toBe("secret-task");
});

test("a locked secret category shows the locked state in the calendar and timeline too", async () => {
  mockContext = { ...mockContext, selectedTodoMenuType: "secret", category: secretCategory };
  const { container } = view();
  fireEvent.click(screen.getByRole("button", { name: "캘린더" }));
  expect(screen.getByText("이 카테고리는 잠겨 있어요")).toBeInTheDocument();
  expect(container.querySelector(".task-view.calendar")).toBeNull();
  expect(screen.getByRole("button", { name: "캘린더" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "타임라인" }));
  expect(screen.getByText("이 카테고리는 잠겨 있어요")).toBeInTheDocument();
  expect(container.querySelector(".task-timeline-view")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Windows Hello로 열기" })); });
  fireEvent.click(screen.getByRole("button", { name: "확인" }));
  await act(async () => {});
  expect(container.querySelector(".task-timeline-view")).not.toBeNull();
  expect(screen.queryByText("이 카테고리는 잠겨 있어요")).toBeNull();
});

test("search: no hidden hits in the calendar; a locked category screen shows the results", async () => {
  mockContext = { ...mockContext, selectedTodoMenuType: "secret", category: secretCategory, searchQuery: "작업" };
  const { container, rerender } = view();
  expect(screen.queryByText("이 카테고리는 잠겨 있어요")).toBeNull();
  // Locked: the secret task is not among the results either.
  expect(rowIds(container)).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "캘린더" }));
  expect(container.querySelector(".task-view.calendar")).not.toBeNull();
  expect(screen.queryByText("비공개 작업")).toBeNull();
  // The summary says it shows search results.
  expect(container.querySelector(".tc-finding")).toHaveTextContent(/^검색 결과 0개 · /);
  mockContext = { ...mockContext, searchQuery: "리뷰" };
  rerender(ui());
  expect(screen.getAllByText("리뷰 준비").length).toBeGreaterThan(0);
  expect(container.querySelector(".tc-finding")).toHaveTextContent(/^검색 결과 1개 · /);
});

test("the selection leaves a task that gets hidden; Del then asks nothing", async () => {
  const { container } = view();
  await unlockSecrets();
  fireEvent.click(row(container, "secret-task"));
  expect(selectionProbe.selectedTask.title).toBe("비공개 작업");
  act(() => secretProbe.lock());
  expect(row(container, "secret-task")).toBeNull();
  expect(selectionProbe.selectedTaskId).toBe(null);
  expect(selectionProbe.selectedTask).toBe(null);
  fireEvent.keyDown(document.body, { key: "Delete" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("the selection is dropped on a menu that does not show the task", () => {
  const { container, rerender } = view();
  fireEvent.click(row(container, "repeat"));
  expect(selectionProbe.selectedTaskId).toBe("repeat");
  mockContext = { ...mockContext, selectedTodoMenuType: "public", category: publicCategory };
  rerender(ui());
  expect(selectionProbe.selectedTaskId).toBe(null);
  fireEvent.keyDown(document.body, { key: "Delete" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// Periods for the menus that go by the time (#122). NOW is Wednesday 14:30.
function periodsIn(menu, periods) {
  const taskMap = {};
  let prev = null;
  for (const [id, from, to] of periods) {
    const task = makeTask(id, id, to, { startOffset: to - from });
    if (prev) { task.prev = prev; prev.next = task; }
    taskMap[id] = prev = task;
  }
  mockContext = { ...mockContext, selectedTodoMenuType: menu, category: { title: menu, default: true }, states: { ...mockContext.states, taskMap } };
}
const heads = (container) => [...container.querySelectorAll(".tl-group")].map((s) => s.dataset.group);

test("진행 중: the running periods in the groups of their end, whatever the option; its own empty text (#122)", () => {
  periodsIn("진행 중인 할일", [["long", at(-3, 9), at(12, 9)], ["soon", at(-1, 9), at(0, 18)], ["later", at(1, 9), at(2, 9)]]);
  const { container, rerender } = view();
  expect(screen.getByRole("heading", { name: "진행 중" })).toBeInTheDocument();
  expect(rowIds(container)).toEqual(["soon", "long"]);
  expect(heads(container)).toEqual(["today", "later"]);
  act(() => { store.dispatch(setPrefs({ runningPlace: "apart" })); });
  expect(heads(container)).toEqual(["today", "later"]);
  // Tomorrow's one starts: it joins by itself.
  act(() => { jest.setSystemTime(at(1, 9)); jest.advanceTimersByTime(1000); });
  expect(rowIds(container)).toEqual(["later", "long"]);
  mockContext = { ...mockContext, states: { ...mockContext.states, taskMap: {} } };
  rerender(ui());
  expect(screen.getByText("진행 중인 할 일이 없어요")).toBeInTheDocument();
});

test("오늘 follows 진행 중인 할 일 in the view options (#122)", () => {
  periodsIn("오늘의 할일", [["long", at(-3, 9), at(12, 9)], ["soon", at(-1, 9), at(0, 18)]]);
  const { container } = view();
  expect(rowIds(container)).toEqual(["soon", "long"]);
  act(() => { store.dispatch(setPrefs({ runningPlace: "end" })); });
  expect(rowIds(container)).toEqual(["soon"]);
  act(() => { store.dispatch(setPrefs({ runningPlace: "apart" })); });
  expect(heads(container)).toEqual(["running"]);
});

test("진행 중: the open task stays when it ends, until another one is opened; a change to it applies at once (#122)", () => {
  periodsIn("진행 중인 할일", [["long", at(-3, 9), at(12, 9)], ["soon", at(-1, 9), at(0, 18)]]);
  const { container, rerender } = view();
  fireEvent.click(row(container, "soon"));
  act(() => { jest.setSystemTime(at(0, 18, 5)); jest.advanceTimersByTime(1000); });
  expect(rowIds(container)).toEqual(["soon", "long"]);
  expect(selectionProbe.selectedTaskId).toBe("soon");
  // Its memo comes back from the store as a new object; the detail stays.
  const { taskMap } = mockContext.states;
  const edited = Object.assign(makeTask("soon", "soon", at(0, 18)), { startOffset: taskMap.soon.startOffset, memo: "메모", prev: taskMap.long });
  mockContext = { ...mockContext, states: { ...mockContext.states, taskMap: { long: taskMap.long, soon: edited } } };
  taskMap.long.next = edited;
  rerender(ui());
  expect(selectionProbe.selectedTaskId).toBe("soon");
  fireEvent.click(row(container, "long"));
  act(() => { jest.setSystemTime(at(0, 18, 6)); jest.advanceTimersByTime(1000); });
  expect(rowIds(container)).toEqual(["long"]);
});

test("keyboard: Enter opens, Space completes (with the animation), arrows move", () => {
  const { container } = view();
  const first = row(container, "first");
  first.focus();
  fireEvent.keyDown(first, { key: "Enter" });
  expect(selectionProbe.selectedTaskId).toBe("first");
  fireEvent.keyDown(first, { key: " " });
  expect(within(first).getByRole("checkbox")).toHaveClass("pop");
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledWith("first", true, expect.any(Number), expect.any(Function));
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(document.activeElement).not.toBe(first);
  expect(document.activeElement).toHaveClass("task-row");
});

test("a refused completion shows the row again with a toast; success says nothing", () => {
  const errors = jest.spyOn(Toast, "error").mockImplementation(() => {});
  let reply = { success: false };
  IpcSender.req.task.updateTaskDone.mockImplementation((tid, done, at, cb) => cb?.(reply));
  const { container } = view();
  fireEvent.click(within(row(container, "first")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136 + 425 + 20); });
  expect(row(container, "first").style.visibility).toBe("");
  expect(row(container, "first")).not.toHaveClass("closing");
  expect(errors).toHaveBeenCalledWith("완료하지 못했어요.");
  errors.mockClear();
  // The check goes back once the pop is over.
  act(() => { jest.advanceTimersByTime(1200); });
  expect(within(row(container, "first")).getByRole("checkbox")).not.toHaveClass("done");
  reply = { success: true };
  fireEvent.click(within(row(container, "first")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136 + 425 + 20); });
  // Waiting for the list to drop it: still hidden, no toast (a slow answer is not a failure).
  act(() => { jest.advanceTimersByTime(2000); });
  expect(row(container, "first").style.visibility).toBe("hidden");
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

test("Esc clears the selection when a stale sideOpen has no drawer; not while the drawer is open", () => {
  const layout = (hideSide) => ({ ...layoutForWidth(hideSide ? 760 : 1440), sideOpen: true, setSideOpen: () => {}, panelOpen: false, setPanelOpen: () => {}, overlayEl: null });
  const withLayout = (hideSide) => (
    <HomeLayoutContext.Provider value={layout(hideSide)}>{ui()}</HomeLayoutContext.Provider>
  );
  const { container, rerender } = render(withLayout(false));
  fireEvent.click(row(container, "first"));
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(selectionProbe.selectedTaskId).toBe(null);
  rerender(withLayout(true));
  fireEvent.click(row(container, "first"));
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(selectionProbe.selectedTaskId).toBe("first");
});

test("a subtask due of null clears it (no NaN)", () => {
  view();
  act(() => { selectionProbe.actions.setSubtaskDue("first", "sub", null); });
  expect(IpcSender.req.task.updateSubtaskDueDate).toHaveBeenLastCalledWith("first", "sub", null, expect.any(Function));
  const due = at(1, 9);
  act(() => { selectionProbe.actions.setSubtaskDue("first", "sub", due); });
  expect(IpcSender.req.task.updateSubtaskDueDate).toHaveBeenLastCalledWith("first", "sub", due.getTime(), expect.any(Function));
});

test("decrypted application view: groups by date with the stored order and category names", () => {
  const viewData = {
    tasks: [
      { tid: "a", title: "Alpha", memo: "", created_at: 300, due_date: at(3, 9).getTime(), next: "b" },
      { tid: "b", title: "Beta", memo: "Needle", created_at: 100, due_date: at(0, 9).getTime(), next: "c" },
      { tid: "c", title: "Gamma", memo: "", created_at: 200, due_date: 0, next: null }],
    categories: [{ cid: "work", title: "검색카테고리", secret: false, locked: false }],
    subtasks: [], relations: [{ tid: "a", cid: "work" }],
  };
  mockContext = { ...mockContext, states: fromSyncV2View(viewData) };
  const { container } = view();
  expect(rowIds(container)).toEqual(["b", "a", "c"]);
  expect(row(container, "a").querySelector(".meta .cat b")).toHaveTextContent("검색카테고리");
  act(() => { store.dispatch(setPrefs({ group: "none", sort: "created" })); });
  expect(rowIds(container)).toEqual(["a", "c", "b"]);
});

test("completing animates first and sends the change once; a repeating task falls and its next occurrence flashes", () => {
  const { container, rerender } = view();
  const check = within(row(container, "first")).getByRole("checkbox", { name: "할 일 완료" });
  fireEvent.click(check);
  fireEvent.click(check);
  expect(check).toHaveClass("done", "pop");
  expect(IpcSender.req.task.updateTaskDone).not.toHaveBeenCalled();
  act(() => { jest.advanceTimersByTime(136); });
  const copy = document.querySelector("body > .task-row.fall");
  expect(copy).not.toBeNull();
  expect(row(container, "first").style.visibility).toBe("hidden");
  act(() => { jest.advanceTimersByTime(425); });
  expect(document.querySelector("body > .task-row.fall")).toBeNull();
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledTimes(1);
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledWith("first", true, expect.any(Number), expect.any(Function));

  // A repeating task falls too (#107) and comes back as its next occurrence, which flashes.
  fireEvent.click(within(row(container, "repeat")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136); });
  expect(document.querySelector("body > .task-row.fall")).not.toBeNull();
  act(() => { jest.advanceTimersByTime(425); });
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenLastCalledWith("repeat", true, expect.any(Number), expect.any(Function));
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledTimes(2);
  const next = makeTask("repeat", "운동", at(1, 21), { repeatPeriod: "day" });
  next.prev = mockContext.states.taskMap.repeat.prev;
  if (next.prev) next.prev.next = next;
  mockContext = { ...mockContext, states: { ...mockContext.states, taskMap: { ...mockContext.states.taskMap, repeat: next } } };
  rerender(ui());
  expect(row(container, "repeat")).toHaveClass("rolled");
  expect(row(container, "repeat").style.visibility).toBe("");
  expect(within(row(container, "repeat")).getByRole("checkbox", { name: "할 일 완료" })).toHaveAttribute("aria-checked", "false");
  act(() => { jest.advanceTimersByTime(1720); });
  expect(row(container, "repeat")).not.toHaveClass("rolled");
  // Once: drawn again later, it does not flash.
  rerender(ui());
  expect(row(container, "repeat")).not.toHaveClass("rolled");
});

test("un-checking a done task: the check empties, the row rises, then the change is sent; the star toggles", () => {
  store.dispatch(setPrefs({ groupClosed: { done: false } }));
  const { container } = view();
  const check = within(row(container, "second")).getByRole("checkbox", { name: "완료 취소" });
  fireEvent.click(check);
  expect(check).toHaveAttribute("aria-checked", "false");
  expect(IpcSender.req.task.updateTaskDone).not.toHaveBeenCalled();
  act(() => { jest.advanceTimersByTime(136); });
  expect(document.querySelector("body > .task-row.rise")).not.toBeNull();
  expect(row(container, "second").style.visibility).toBe("hidden");
  act(() => { jest.advanceTimersByTime(425); });
  expect(document.querySelector("body > .task-row.rise")).toBeNull();
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledTimes(1);
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledWith("second", false, expect.any(Number), expect.any(Function));
  fireEvent.click(within(row(container, "first")).getByRole("button", { name: "중요로 표시" }));
  expect(IpcSender.req.task.updateTaskImportant).toHaveBeenCalledWith("first", true, expect.any(Function));
});

test("selection: click selects (shared through useTaskSelection), Enter opens, Esc clears unless a popup took it", () => {
  const { container } = view();
  fireEvent.click(row(container, "first"));
  expect(row(container, "first")).toHaveClass("sel");
  expect(selectionProbe.selectedTaskId).toBe("first");
  expect(selectionProbe.selectedTask.title).toBe("리뷰 준비");
  // Esc while the task menu is open closes only the menu.
  fireEvent.contextMenu(row(container, "repeat"), { clientX: 300, clientY: 200 });
  expect(selectionProbe.selectedTaskId).toBe("repeat");
  fireEvent.keyDown(screen.getByRole("menu", { name: "할 일 메뉴" }), { key: "Escape" });
  expect(screen.queryByRole("menu", { name: "할 일 메뉴" })).toBeNull();
  expect(selectionProbe.selectedTaskId).toBe("repeat");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(selectionProbe.selectedTaskId).toBe(null);
  row(container, "first").focus();
  fireEvent.keyDown(row(container, "first"), { key: "Enter" });
  expect(selectionProbe.selectedTaskId).toBe("first");
  // Esc in a text field is the field's own.
  fireEvent.keyDown(screen.getByRole("textbox", { name: "새 할 일" }), { key: "Escape" });
  expect(selectionProbe.selectedTaskId).toBe("first");
});

test("task menu actions go to IPC", () => {
  const { container } = view();
  const open = () => fireEvent.contextMenu(row(container, "first"), { clientX: 300, clientY: 200 });
  const menu = () => screen.getByRole("menu", { name: "할 일 메뉴" });
  open();
  fireEvent.click(within(menu()).getByRole("menuitem", { name: "내일" }));
  expect(IpcSender.req.task.updateTaskDueDate).toHaveBeenLastCalledWith("first", at(1, 18).getTime(), expect.any(Function));
  open();
  fireEvent.click(within(menu()).getByRole("menuitem", { name: "일주일 미루기" }));
  expect(IpcSender.req.task.updateTaskDueDate).toHaveBeenLastCalledWith("first", at(7, 18).getTime(), expect.any(Function));
  open();
  fireEvent.click(within(menu()).getByRole("menuitem", { name: "기한 없애기" }));
  expect(IpcSender.req.task.updateTaskDueDate).toHaveBeenLastCalledWith("first", null, expect.any(Function));
  open();
  fireEvent.click(within(menu()).getByRole("menuitem", { name: "중요로 표시" }));
  expect(IpcSender.req.task.updateTaskImportant).toHaveBeenLastCalledWith("first", true, expect.any(Function));
  open();
  fireEvent.click(within(menu()).getByRole("menuitem", { name: "카테고리" }));
  const sub = screen.getByRole("menu", { name: "카테고리" });
  // Secret categories are offered only while unlocked.
  expect(within(sub).queryByRole("menuitemcheckbox", { name: /비공개/ })).toBeNull();
  fireEvent.click(within(sub).getByRole("menuitemcheckbox", { name: /개발/ }));
  expect(IpcSender.req.task.deleteTaskCategory).toHaveBeenLastCalledWith("first", "public", expect.any(Function));
  expect(screen.getByRole("menu", { name: "카테고리" })).toBeInTheDocument();
  fireEvent.click(within(sub).getByRole("menuitem", { name: "새 카테고리…" }));
  const name = screen.getByRole("textbox", { name: "새 카테고리 이름" });
  fireEvent.change(name, { target: { value: "시험" } });
  fireEvent.keyDown(name, { key: "Enter" });
  expect(IpcSender.req.category.createCategory).toHaveBeenCalledWith(expect.objectContaining({ title: "시험", secret: false, color: expect.any(String), cid: expect.any(String) }), expect.any(Function));
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  open();
  fireEvent.click(within(menu()).getByRole("menuitem", { name: "복제" }));
  expect(IpcSender.req.task.duplicateTask).toHaveBeenCalledWith("first", null, expect.any(Function));
});

test("every refused change says so through one helper; a busy vault adds the try-again hint", () => {
  const errors = jest.spyOn(Toast, "error").mockImplementation(() => {});
  view();
  const refuse = (method, reply) => IpcSender.req.task[method].mockImplementationOnce((...args) => args.find((a) => typeof a === "function")?.(reply));
  const busy = { success: false, data: { syncV2Ack: true, code: "VAULT_BUSY" } };
  const cases = [
    ["deleteTask", () => selectionProbe.actions.deleteTask("first"), "할 일을 삭제하지 못했어요."],
    ["updateTaskTitle", () => selectionProbe.actions.setTitle("first", "x"), "제목을 바꾸지 못했어요."],
    ["updateTaskMemo", () => selectionProbe.actions.setMemo("first", "x"), "메모를 저장하지 못했어요."],
    ["updateTaskDueDate", () => selectionProbe.actions.setDue("first", null), "기한을 바꾸지 못했어요."],
    ["addTaskCategory", () => selectionProbe.actions.addCategory("first", "secret"), "카테고리를 넣지 못했어요."],
    ["deleteTaskCategory", () => selectionProbe.actions.removeCategory("first", "public"), "카테고리를 빼지 못했어요."],
    ["updateTaskRepeatPeriod", () => selectionProbe.actions.setRepeat("first", "day"), "반복을 정하지 못했어요."],
    ["updateTaskImportant", () => selectionProbe.actions.setImportant("first", true), "중요 표시를 바꾸지 못했어요."],
    ["duplicateTask", () => selectionProbe.actions.duplicate("first"), "복제하지 못했어요."],
    ["deleteSubtask", () => selectionProbe.actions.deleteSubtask("first", "s"), "하위 할 일을 삭제하지 못했어요."],
    ["updateSubtaskTitle", () => selectionProbe.actions.setSubtaskTitle("first", "s", "x"), "하위 할 일 이름을 바꾸지 못했어요."],
    ["updateSubtaskDueDate", () => selectionProbe.actions.setSubtaskDue("first", "s", null), "하위 할 일 기한을 바꾸지 못했어요."],
    ["updateSubtaskDone", () => selectionProbe.actions.setSubtaskDone("first", "s", true), "하위 할 일을 완료하지 못했어요."],
  ];
  for (const [method, run, message] of cases) {
    refuse(method, { success: false });
    act(run);
    expect(errors).toHaveBeenLastCalledWith(message);
    refuse(method, busy);
    act(run);
    expect(errors).toHaveBeenLastCalledWith(`${message} 잠시 뒤에 다시 해 주세요.`);
  }
  // Success is silent.
  errors.mockClear();
  act(() => selectionProbe.actions.setTitle("first", "y"));
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

test("the menu's new category is ticked only once it is stored", async () => {
  const errors = jest.spyOn(Toast, "error").mockImplementation(() => {});
  let answer;
  IpcSender.req.category.createCategory.mockImplementation((category, cb) => { answer = cb; });
  const { container } = view();
  fireEvent.contextMenu(row(container, "first"), { clientX: 300, clientY: 200 });
  fireEvent.click(within(screen.getByRole("menu", { name: "할 일 메뉴" })).getByRole("menuitem", { name: "카테고리" }));
  fireEvent.click(within(screen.getByRole("menu", { name: "카테고리" })).getByRole("menuitem", { name: "새 카테고리…" }));
  const name = screen.getByRole("textbox", { name: "새 카테고리 이름" });
  fireEvent.change(name, { target: { value: "시험" } });
  fireEvent.keyDown(name, { key: "Enter" });
  expect(IpcSender.req.task.addTaskCategory).not.toHaveBeenCalled();
  await act(async () => { answer({ success: false, data: { code: "VAULT_BUSY" } }); });
  expect(IpcSender.req.task.addTaskCategory).not.toHaveBeenCalled();
  expect(errors).toHaveBeenCalledWith("카테고리를 만들지 못했어요. 잠시 뒤에 다시 해 주세요.");
  fireEvent.keyDown(screen.getByRole("textbox", { name: "새 카테고리 이름" }), { key: "Enter" });
  const sent = IpcSender.req.category.createCategory.mock.calls.at(-1)[0];
  await act(async () => { answer({ success: true, data: { syncV2Ack: true } }); });
  expect(IpcSender.req.task.addTaskCategory).toHaveBeenCalledWith("first", sent.cid, expect.any(Function));
  errors.mockRestore();
});

test("a new task that the screen hides (secret category, locked) says where it went", async () => {
  const info = jest.spyOn(Toast, "info").mockImplementation(() => {});
  view();
  const secretTask = () => { const t = makeTask("new-secret", "숨은 일", null); t.addCategory(secretCategory); return t; };
  act(() => selectionProbe.actions.addTask(secretTask()));
  expect(info).toHaveBeenCalledWith("비밀 카테고리 할 일은 잠금을 풀면 보여요.");
  // A plain task, or a refused add, gives no such line.
  info.mockClear();
  act(() => selectionProbe.actions.addTask(makeTask("plain", "보이는 일", null)));
  IpcSender.req.task.addTask.mockImplementationOnce((entity, cb) => cb({ success: false }));
  act(() => selectionProbe.actions.addTask(secretTask()));
  expect(info).not.toHaveBeenCalled();
  // Unlocked it shows, so nothing to say.
  await unlockSecrets();
  act(() => selectionProbe.actions.addTask(secretTask()));
  expect(info).not.toHaveBeenCalled();
  info.mockRestore();
});

/* ------------------------------ Undo notice (#107.11) ------------------------------ */
const notice = () => document.querySelector(".undo-notice");
const ctrlZ = (target = document.body, extra = {}) => fireEvent.keyDown(target, { key: "z", code: "KeyZ", ctrlKey: true, ...extra });
const undoButton = () => within(notice()).getByRole("button", { name: "되돌리기" });
// A subtask on "first" for the subtask cases.
function withSubtasks() {
  const a = new Subtask("자료 찾기", null);
  a.id = "sa";
  a.createdAt = new Date(100);
  const b = new Subtask("초안 쓰기", null);
  b.id = "sb";
  b.createdAt = new Date(200);
  b.done = true;
  b.doneAt = new Date(300);
  mockContext.states.taskMap.first.addSubtask(a);
  mockContext.states.taskMap.first.addSubtask(b);
}

test("delete asks nothing, from the menu and with Del: the notice says so and focus goes to the next row", () => {
  const { container } = view();
  row(container, "first").focus();
  fireEvent.contextMenu(row(container, "first"), { clientX: 300, clientY: 200 });
  fireEvent.click(within(screen.getByRole("menu", { name: "할 일 메뉴" })).getByRole("menuitem", { name: /삭제/ }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(IpcSender.req.task.deleteTask).toHaveBeenCalledWith("first", expect.any(Function));
  expect(notice()).toHaveTextContent("'리뷰 준비'를 지웠어요");
  expect(notice()).toHaveAttribute("role", "status");
  expect(notice().querySelector(".un-i.del")).not.toBeNull();
  expect(row(container, "repeat")).toHaveFocus();
  expect(selectionProbe.selectedTaskId).toBe(null);

  fireEvent.click(row(container, "repeat"));
  fireEvent.keyDown(row(container, "repeat"), { key: "Delete" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(IpcSender.req.task.deleteTask).toHaveBeenLastCalledWith("repeat", expect.any(Function));
  expect(selectionProbe.selectedTaskId).toBe(null);
  expect(notice()).toHaveTextContent("'운동'을 지웠어요");
  // Del in a text field is left alone.
  IpcSender.req.task.deleteTask.mockClear();
  fireEvent.click(row(container, "first"));
  fireEvent.keyDown(screen.getByRole("textbox", { name: "새 할 일" }), { key: "Delete" });
  expect(IpcSender.req.task.deleteTask).not.toHaveBeenCalled();
});

test("undoing a delete restores the whole task in one change and selects it again once it shows", () => {
  withSubtasks();
  const { rerender } = view();
  act(() => selectionProbe.setSelectedTaskId("first"));
  act(() => selectionProbe.actions.deleteTask("first"));
  // The lists drop it, and with it the selection.
  const { first, ...rest } = mockContext.states.taskMap;
  mockContext = { ...mockContext, states: { ...mockContext.states, taskMap: rest } };
  rerender(ui());
  expect(selectionProbe.selectedTaskId).toBe(null);
  fireEvent.click(undoButton());
  expect(IpcSender.req.task.restoreTask).toHaveBeenCalledTimes(1);
  const [snapshot] = IpcSender.req.task.restoreTask.mock.calls[0];
  expect(snapshot).toMatchObject({
    title: "리뷰 준비", memo: "문서 초안", done: false, due_date: at(0, 18).getTime(), important: false,
    categories: ["public"], prevId: null, nextId: "second", restoredFrom: "first",
  });
  expect(snapshot.tid).not.toBe("first");
  expect(snapshot.subtasks.map((s) => [s.title, s.done, s.created_at, s.done_at])).toEqual([["자료 찾기", false, 100, null], ["초안 쓰기", true, 200, 300]]);
  // Undo works once, and the notice goes right away.
  ctrlZ();
  expect(IpcSender.req.task.restoreTask).toHaveBeenCalledTimes(1);
  act(() => { jest.advanceTimersByTime(160); });
  expect(notice()).toBeNull();
  // The restored task (a new id) is selected once the lists have it.
  const back = makeTask(snapshot.tid, "리뷰 준비", at(0, 18));
  mockContext = { ...mockContext, states: { ...mockContext.states, taskMap: { ...rest, [back.id]: back } } };
  rerender(ui());
  expect(selectionProbe.selectedTaskId).toBe(snapshot.tid);
});

// One more task in the lists, by id and title.
const withTask = (id, title) => {
  const task = makeTask(id, title, null);
  mockContext = { ...mockContext, states: { ...mockContext.states, taskMap: { ...mockContext.states.taskMap, [id]: task } } };
  return task;
};

test("adding a task or a subtask shows no notice", () => {
  view();
  const input = screen.getByRole("textbox", { name: "새 할 일" });
  fireEvent.change(input, { target: { value: "새 작업" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(IpcSender.req.task.addTask).toHaveBeenCalledTimes(1);
  expect(notice()).toBeNull();
  const subtask = new Subtask("메모 정리", null);
  act(() => selectionProbe.actions.addSubtask("first", subtask));
  expect(IpcSender.req.task.createSubtask).toHaveBeenCalledWith(expect.objectContaining({ sid: subtask.id, title: "메모 정리" }), "first", expect.any(Function));
  expect(notice()).toBeNull();
});

test("Ctrl+Z in a text field is the field's own undo; elsewhere it takes the change back", () => {
  const { container } = view();
  act(() => selectionProbe.actions.deleteTask("repeat"));
  expect(notice()).toHaveTextContent("'운동'을 지웠어요");
  ctrlZ(screen.getByRole("textbox", { name: "새 할 일" }));
  expect(IpcSender.req.task.restoreTask).not.toHaveBeenCalled();
  row(container, "first").focus();
  ctrlZ(row(container, "first"));
  expect(IpcSender.req.task.restoreTask).toHaveBeenCalledTimes(1);
});

test("deleting and completing a subtask show the notice; undo restores it in place or unchecks it", () => {
  withSubtasks();
  view();
  act(() => selectionProbe.actions.deleteSubtask("first", "sb"));
  expect(IpcSender.req.task.deleteSubtask).toHaveBeenCalledWith("first", "sb", expect.any(Function));
  expect(notice()).toHaveTextContent("'초안 쓰기'를 지웠어요");
  ctrlZ();
  expect(IpcSender.req.task.restoreSubtask).toHaveBeenCalledWith("first", expect.objectContaining({ title: "초안 쓰기", done: true, done_at: 300, created_at: 200 }), { prevId: "sa", nextId: null }, expect.any(Function));

  act(() => selectionProbe.actions.setSubtaskDone("first", "sa", true));
  expect(notice()).toHaveTextContent("'자료 찾기'를 완료했어요");
  fireEvent.click(undoButton());
  expect(IpcSender.req.task.updateSubtaskDone).toHaveBeenLastCalledWith("first", "sa", false, expect.any(Number), expect.any(Function));
  // Unchecking it by hand lets its notice go; another subtask's uncheck does not.
  act(() => { jest.advanceTimersByTime(160); });
  act(() => selectionProbe.actions.setSubtaskDone("first", "sa", true));
  act(() => selectionProbe.actions.setSubtaskDone("first", "sb", false));
  expect(notice()).not.toHaveClass("out");
  act(() => selectionProbe.actions.setSubtaskDone("first", "sa", false));
  expect(notice()).toHaveClass("out");
  act(() => { jest.advanceTimersByTime(160); });
  expect(notice()).toBeNull();
});

test("completing a task shows the notice; Ctrl+Z unchecks it, a manual uncheck lets it go, a new action replaces it", () => {
  store.dispatch(setPrefs({ groupClosed: { done: false } }));
  const { container } = view();
  fireEvent.click(within(row(container, "first")).getByRole("checkbox", { name: "할 일 완료" }));
  expect(notice()).toBeNull();
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(notice()).toHaveTextContent("'리뷰 준비'를 완료했어요");
  expect(notice().querySelector(".un-i.done")).not.toBeNull();
  expect(notice()).toHaveTextContent("Ctrl Z");
  // Not while a popup is open.
  fireEvent.contextMenu(row(container, "repeat"), { clientX: 300, clientY: 200 });
  ctrlZ(screen.getByRole("menu", { name: "할 일 메뉴" }));
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(screen.getByRole("menu", { name: "할 일 메뉴" }), { key: "Escape" });
  expect(row(container, "first").style.visibility).toBe("hidden");
  ctrlZ();
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenLastCalledWith("first", false, expect.any(Number), expect.any(Function));
  // The row the fall hid shows again even before the lists have the change.
  expect(row(container, "first").style.visibility).toBe("");
  expect(row(container, "first")).not.toHaveClass("closing");
  act(() => { jest.advanceTimersByTime(160); });
  expect(notice()).toBeNull();

  // A manual uncheck of that task (the panel's check, here through the selection) lets it go.
  act(() => selectionProbe.complete(mockContext.states.taskMap.second, true));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(notice()).toHaveTextContent("'배포 완료'를 완료했어요");
  act(() => selectionProbe.complete(mockContext.states.taskMap.second, false));
  // Its row rises first (#107); the uncheck is sent after that.
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(notice()).toHaveClass("out");
  act(() => { jest.advanceTimersByTime(160); });
  expect(notice()).toBeNull();

  // One at a time: the next action replaces it, and only the latest is undone.
  act(() => selectionProbe.complete(mockContext.states.taskMap.second, true));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  act(() => selectionProbe.actions.deleteTask("repeat"));
  expect(document.querySelectorAll(".undo-notice")).toHaveLength(1);
  expect(notice()).toHaveTextContent("'운동'을 지웠어요");
  const calls = IpcSender.req.task.updateTaskDone.mock.calls.length;
  ctrlZ();
  expect(IpcSender.req.task.restoreTask).toHaveBeenCalledTimes(1);
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledTimes(calls);
});

test("the notice leaves after 5 s and then cannot be undone; long names are cut", () => {
  withTask("long", "다음 주 월요일 회의 전까지 분기별 마케팅 성과 보고서 초안 작성하기");
  view();
  act(() => selectionProbe.actions.deleteTask("long"));
  expect(notice().querySelector(".un-nm")).toHaveTextContent(/^다음 주 월요일 회의 전까지 분기별 마…$/);
  expect(notice().querySelector(".un-nm").textContent).toHaveLength(22);
  expect(notice()).toHaveTextContent("…'를 지웠어요");
  act(() => { jest.advanceTimersByTime(4999); });
  expect(notice()).not.toHaveClass("out");
  act(() => { jest.advanceTimersByTime(1); });
  expect(notice()).toHaveClass("out");
  act(() => { jest.advanceTimersByTime(160); });
  expect(notice()).toBeNull();
  ctrlZ();
  expect(IpcSender.req.task.restoreTask).not.toHaveBeenCalled();
});

test("a refused change shows no notice and keeps its toast; an undo before the answer waits for it", () => {
  const errors = jest.spyOn(Toast, "error").mockImplementation(() => {});
  withSubtasks();
  view();
  IpcSender.req.task.deleteTask.mockImplementationOnce((tid, cb) => cb({ success: false }));
  act(() => selectionProbe.actions.deleteTask("first"));
  expect(notice()).toBeNull();
  expect(errors).toHaveBeenCalledWith("할 일을 삭제하지 못했어요.");
  // An undo pressed before the answer of the change it undoes runs once that change is through.
  let answer;
  IpcSender.req.task.deleteSubtask.mockImplementation((tid, sid, cb) => { answer = cb; });
  act(() => selectionProbe.actions.deleteSubtask("first", "sa"));
  ctrlZ();
  expect(IpcSender.req.task.restoreSubtask).not.toHaveBeenCalled();
  act(() => answer({ success: true }));
  expect(IpcSender.req.task.restoreSubtask).toHaveBeenCalledTimes(1);
  // Refused after it was shown: the notice goes at once, and an undo waiting for it never runs.
  act(() => { jest.advanceTimersByTime(160); });
  act(() => selectionProbe.actions.deleteSubtask("first", "sb"));
  expect(notice()).toHaveTextContent("'초안 쓰기'를 지웠어요");
  ctrlZ();
  act(() => answer({ success: false }));
  expect(notice()).toBeNull();
  expect(IpcSender.req.task.restoreSubtask).toHaveBeenCalledTimes(1);
  expect(errors).toHaveBeenLastCalledWith("하위 할 일을 삭제하지 못했어요.");
  errors.mockRestore();
});

test("a repeating task's completion is taken back once the sync status has come", () => {
  const { container, rerender } = view();
  fireEvent.click(within(row(container, "repeat")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(notice()).toHaveTextContent("'운동'을 완료했어요");
  ctrlZ();
  expect(IpcSender.req.task.undoRecurringCompletion).toHaveBeenCalledWith("repeat", at(0, 21).getTime(), expect.any(Function));
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledTimes(1);
  act(() => { jest.advanceTimersByTime(160); });
  // Before the sync status comes the notice has no 되돌리기 (and no Ctrl+Z).
  mockContext = { ...mockContext, syncStatus: null };
  rerender(ui());
  act(() => selectionProbe.complete(mockContext.states.taskMap.repeat, true));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(notice()).toHaveTextContent("'운동'을 완료했어요");
  expect(within(notice()).queryByRole("button")).toBeNull();
  ctrlZ();
  expect(IpcSender.req.task.undoRecurringCompletion).toHaveBeenCalledTimes(1);
});

test("closing the secret lock takes away a notice about a secret task, at once", async () => {
  view();
  await unlockSecrets();
  act(() => selectionProbe.complete(mockContext.states.taskMap["secret-task"], true));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(notice()).toHaveTextContent("'비공개 작업'을 완료했어요");
  act(() => secretProbe.lock());
  expect(notice()).toBeNull();
  expect(document.body).not.toHaveTextContent("비공개 작업");
  // A plain task's notice stays; leaving the screen takes it away.
  await unlockSecrets();
  act(() => selectionProbe.actions.deleteTask("first"));
  act(() => secretProbe.lock());
  expect(notice()).toHaveTextContent("'리뷰 준비'를 지웠어요");
});

test("the notice goes when the screen unmounts", () => {
  const { unmount } = view();
  act(() => selectionProbe.actions.deleteTask("first"));
  expect(notice()).not.toBeNull();
  unmount();
  expect(notice()).toBeNull();
});

test("an undo waiting for its change's answer never runs once the screen is gone", () => {
  let answer;
  IpcSender.req.task.deleteTask.mockImplementation((tid, cb) => { answer = cb; });
  const { unmount } = view();
  act(() => selectionProbe.actions.deleteTask("first"));
  ctrlZ();
  unmount();
  act(() => answer({ success: true }));
  expect(IpcSender.req.task.restoreTask).not.toHaveBeenCalled();
});

test("Del held down deletes one task, not row after row", () => {
  const { container } = view();
  fireEvent.click(row(container, "first"));
  fireEvent.keyDown(row(container, "first"), { key: "Delete" });
  for (let i = 0; i < 3; i++) fireEvent.keyDown(document.activeElement, { key: "Delete", repeat: true });
  expect(IpcSender.req.task.deleteTask).toHaveBeenCalledTimes(1);
});

test("a task made secret while its notice is up loses the notice when the lock closes", async () => {
  withTask("plain", "곧 비밀");
  view();
  await unlockSecrets();
  act(() => selectionProbe.complete(mockContext.states.taskMap.plain, true));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(notice()).toHaveTextContent("'곧 비밀'을 완료했어요");
  const now = makeTask("plain", "곧 비밀", null);
  now.addCategory(secretCategory);
  mockContext = { ...mockContext, states: { ...mockContext.states, taskMap: { ...mockContext.states.taskMap, plain: now } } };
  act(() => secretProbe.lock());
  expect(notice()).toBeNull();
});

test("the notice's name is cut by characters, never inside an emoji", () => {
  withTask("emoji", "가나다라마바사아자차카타파하가나다라마바😀😀😀");
  view();
  act(() => selectionProbe.actions.deleteTask("emoji"));
  expect(notice().querySelector(".un-nm").textContent).toBe("가나다라마바사아자차카타파하가나다라마바😀…");
});

test("before the sync status comes a delete cannot be taken back", () => {
  mockContext = { ...mockContext, syncStatus: null };
  view();
  act(() => selectionProbe.actions.deleteTask("first"));
  ctrlZ();
  expect(IpcSender.req.task.restoreTask).not.toHaveBeenCalled();
});

test("quick add: context defaults per menu and the one addTask call", () => {
  const { rerender } = view();
  const add = (title) => {
    const input = screen.getByRole("textbox", { name: "새 할 일" });
    fireEvent.change(input, { target: { value: title } });
    fireEvent.keyDown(input, { key: "Enter" });
    return IpcSender.req.task.addTask.mock.calls.at(-1);
  };
  expect(add("새 작업")).toEqual([expect.objectContaining({ title: "새 작업", due_date: null, important: false, categories: {} }), expect.any(Function)]);
  mockContext = { ...mockContext, selectedTodoMenuType: "중요한 할일", category: { title: "중요한 할일", default: true } };
  rerender(ui());
  expect(add("별 작업")[0]).toMatchObject({ title: "별 작업", important: true });
  mockContext = { ...mockContext, selectedTodoMenuType: "오늘의 할일", category: { title: "오늘의 할일", default: true } };
  rerender(ui());
  expect(add("오늘 작업")[0]).toMatchObject({ due_date: at(0, 23, 59).getTime() + 59000 });
  mockContext = { ...mockContext, selectedTodoMenuType: "public", category: publicCategory };
  rerender(ui());
  expect(screen.getByRole("button", { name: "카테고리 개발" })).toBeInTheDocument();
  expect(add("개발 작업")[0]).toMatchObject({ categories: { public: true }, due_date: null });
  mockContext = { ...mockContext, selectedTodoMenuType: "다음 7일의 할일", category: { title: "다음 7일의 할일", default: true } };
  rerender(ui());
  expect(add("이번 주 작업")[0]).toMatchObject({ due_date: at(0, 23, 59).getTime() + 59000 });
});

test("quick add before the sync status comes: no 중요 chip and no star default", () => {
  mockContext = { ...mockContext, syncStatus: null, selectedTodoMenuType: "중요한 할일", category: { title: "중요한 할일", default: true } };
  view();
  expect(screen.queryByRole("button", { name: "중요" })).toBeNull();
  const input = screen.getByRole("textbox", { name: "새 할 일" });
  fireEvent.change(input, { target: { value: "별 없음" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(IpcSender.req.task.addTask.mock.calls.at(-1)[0]).toMatchObject({ important: false });
});

test("quick add: the × on the 오늘 date chip adds without a date", () => {
  mockContext = { ...mockContext, selectedTodoMenuType: "오늘의 할일", category: { title: "오늘의 할일", default: true } };
  view();
  fireEvent.click(screen.getByRole("button", { name: "날짜 빼기" }));
  const input = screen.getByRole("textbox", { name: "새 할 일" });
  fireEvent.change(input, { target: { value: "언젠가" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(IpcSender.req.task.addTask.mock.calls.at(-1)[0]).toMatchObject({ due_date: null });
});

test("Ctrl+N with the Korean layout focuses the quick add", () => {
  view();
  fireEvent.keyDown(window, { key: "ㅜ", code: "KeyN", ctrlKey: true });
  expect(screen.getByRole("textbox", { name: "새 할 일" })).toHaveFocus();
});

test("a click elsewhere in the home screen clears the selection; rows, the panel and the quick add keep it", () => {
  const { container } = render(<div className="home-layout">{ui()}<nav className="side-probe">사이드바</nav></div>);
  fireEvent.click(row(container, "first"));
  expect(selectionProbe.selectedTaskId).toBe("first");
  fireEvent.click(container.querySelector(".tc-quick input"));
  expect(selectionProbe.selectedTaskId).toBe("first");
  fireEvent.click(container.querySelector(".rp") || row(container, "first"));
  expect(selectionProbe.selectedTaskId).toBe("first");
  fireEvent.click(container.querySelector(".side-probe"));
  expect(selectionProbe.selectedTaskId).toBe(null);
  fireEvent.click(row(container, "first"));
  fireEvent.click(container.querySelector(".todo-content"));
  expect(selectionProbe.selectedTaskId).toBe(null);
});

// #107 list animations: found in review.
const setTask = (id, task) => {
  const old = mockContext.states.taskMap[id];
  task.prev = old.prev; task.next = old.next;
  if (task.prev) task.prev.next = task;
  if (task.next) task.next.prev = task;
  mockContext = { ...mockContext, states: { ...mockContext.states, taskMap: { ...mockContext.states.taskMap, [id]: task } } };
};

// the RESTORE_AFTER timer of the first completion shows the row again in the middle of a
// second completion's fall (next occurrence in the same box, so the same row is completed twice).
test("second completion of a rolled repeating row is not re-shown by the first RESTORE_AFTER", () => {
  store.dispatch(setPrefs({ group: "none" }));
  const { container, rerender } = view();
  fireEvent.click(within(row(container, "repeat")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136 + 425); }); // t = 561: sent, timer A due at 10561
  setTask("repeat", makeTask("repeat", "운동", at(1, 21), { repeatPeriod: "day" }));
  rerender(ui());
  expect(row(container, "repeat")).toHaveClass("rolled");
  expect(row(container, "repeat").style.visibility).toBe("");
  act(() => { jest.advanceTimersByTime(10300 - 561); }); // t = 10300
  fireEvent.click(within(row(container, "repeat")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(150); }); // t = 10450: falling, row hidden
  expect(document.querySelector("body > .task-row.fall")).not.toBeNull();
  expect(row(container, "repeat").style.visibility).toBe("hidden");
  act(() => { jest.advanceTimersByTime(150); }); // t = 10600: timer A fired
  expect(document.querySelector("body > .task-row.fall")).not.toBeNull();
  // The row should still be hidden while its copy falls.
  expect(row(container, "repeat").style.visibility).toBe("hidden");
});

// on 오늘 the next occurrence leaves the screen; taking the completion back within ROLL_WAIT
// brings the old occurrence back, and it flashes as if it were the next one.
test("undo of a repeating completion on 오늘: the restored row flashes where it comes back", () => {
  mockContext = { ...mockContext, selectedTodoMenuType: "오늘의 할일", category: { title: "오늘의 할일", default: true } };
  const { container, rerender } = view();
  expect(row(container, "repeat")).not.toBeNull();
  fireEvent.click(within(row(container, "repeat")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  setTask("repeat", makeTask("repeat", "운동", at(1, 21), { repeatPeriod: "day" }));
  rerender(ui());
  expect(row(container, "repeat")).toBeNull(); // left 오늘
  expect(notice()).toHaveTextContent("'운동'을 완료했어요");
  ctrlZ();
  expect(IpcSender.req.task.undoRecurringCompletion).toHaveBeenCalled();
  setTask("repeat", makeTask("repeat", "운동", at(0, 21), { repeatPeriod: "day" }));
  rerender(ui());
  expect(row(container, "repeat")).not.toBeNull();
  expect(row(container, "repeat")).toHaveClass("rolled");
});

test("undo of a completion whose row already moved: it rises away first, then the change is sent", () => {
  store.dispatch(setPrefs({ groupClosed: { done: false } }));
  const { container, rerender } = view();
  fireEvent.click(within(row(container, "first")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  // The lists have it done: it shows in 완료됨.
  setTask("first", makeTask("first", "리뷰 준비", at(0, 18), { done: true, memo: "문서 초안" }));
  rerender(ui());
  expect(row(container, "first")).toHaveClass("done");
  expect(row(container, "first").style.visibility).toBe("");
  const calls = IpcSender.req.task.updateTaskDone.mock.calls.length;
  ctrlZ();
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenCalledTimes(calls);
  act(() => { jest.advanceTimersByTime(136); });
  expect(document.querySelector("body > .task-row.rise")).not.toBeNull();
  act(() => { jest.advanceTimersByTime(425); });
  expect(document.querySelector("body > .task-row.rise")).toBeNull();
  expect(IpcSender.req.task.updateTaskDone).toHaveBeenLastCalledWith("first", false, expect.any(Number), expect.any(Function));
  // A plain task does not flash when it comes back.
  setTask("first", makeTask("first", "리뷰 준비", at(0, 18), { memo: "문서 초안" }));
  rerender(ui());
  expect(row(container, "first")).not.toHaveClass("rolled");
});

test("an undo that is refused shows the row again and does not flash", () => {
  const errors = jest.spyOn(Toast, "error").mockImplementation(() => {});
  IpcSender.req.task.undoRecurringCompletion.mockImplementation((tid, due, cb) => cb({ success: false }));
  const { container, rerender } = view();
  fireEvent.click(within(row(container, "repeat")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  setTask("repeat", makeTask("repeat", "운동", at(1, 21), { repeatPeriod: "day" }));
  rerender(ui());
  act(() => { jest.advanceTimersByTime(1720); });
  ctrlZ();
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(IpcSender.req.task.undoRecurringCompletion).toHaveBeenCalledTimes(1);
  expect(errors).toHaveBeenCalledWith("되돌리지 못했어요.");
  expect(row(container, "repeat").style.visibility).toBe("");
  rerender(ui());
  expect(row(container, "repeat")).not.toHaveClass("rolled");
  errors.mockRestore();
});

// React rewrites className when a prop changes (selection), wiping the hand-set "rolled".
test("selecting the flashing row keeps the flash", () => {
  const { container, rerender } = view();
  fireEvent.click(within(row(container, "repeat")).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  setTask("repeat", makeTask("repeat", "운동", at(1, 21), { repeatPeriod: "day" }));
  rerender(ui());
  expect(row(container, "repeat")).toHaveClass("rolled");
  act(() => { jest.advanceTimersByTime(200); });
  fireEvent.click(row(container, "repeat"));
  expect(row(container, "repeat")).toHaveClass("sel");
  expect(row(container, "repeat")).toHaveClass("rolled");
});

// unchecking from elsewhere (the panel, Ctrl+Z path) rises with the check still filled.
test("uncheck from the panel: the rising copy shows an empty check", () => {
  store.dispatch(setPrefs({ groupClosed: { done: false } }));
  view();
  act(() => selectionProbe.complete(mockContext.states.taskMap.second, false));
  act(() => { jest.advanceTimersByTime(140); });
  const copy = document.querySelector("body > .task-row.rise");
  expect(copy).not.toBeNull();
  expect(copy.querySelector(".ck").getAttribute("aria-checked")).toBe("false");
});

// a refused repeating completion leaves its rolled mark; an unrelated remount within 3 s flashes.
test("refused repeating completion, then folding/unfolding its group, does not flash", () => {
  IpcSender.req.task.updateTaskDone.mockImplementation((...args) => args.find((v) => typeof v === "function")?.({ success: false, data: {} }));
  const errors = jest.spyOn(Toast, "error").mockImplementation(() => {});
  const { container } = view();
  fireEvent.click(within(container.querySelector('.task-row[data-task-id="repeat"]')).getByRole("checkbox", { name: "할 일 완료" }));
  act(() => { jest.advanceTimersByTime(136 + 425); });
  expect(errors).toHaveBeenCalled();
  expect(container.querySelector('.task-row[data-task-id="repeat"]').style.visibility).toBe("");
  const group = container.querySelector('.task-row[data-task-id="repeat"]').closest(".tl-group");
  const head = group.querySelector(".tl-sec");
  fireEvent.click(head);
  expect(container.querySelector('.task-row[data-task-id="repeat"]')).toBeNull();
  fireEvent.click(container.querySelector(`.tl-group[data-group="${group.dataset.group}"] .tl-sec`));
  expect(container.querySelector('.task-row[data-task-id="repeat"]')).not.toBeNull();
  expect(container.querySelector('.task-row[data-task-id="repeat"]')).not.toHaveClass("rolled");
  errors.mockRestore();
});

/* ------------------------------ Photos (#114) ------------------------------ */
test("할 일로 가기 from a photo opens its task; the viewer learns a task's name and colour", () => {
  view();
  expect(photoTaskInfo("first")).toEqual({ title: "리뷰 준비", color: "#44c98b" });
  expect(photoTaskInfo("nope")).toBeNull();
  act(() => { window.dispatchEvent(new CustomEvent(OPEN_TASK_EVENT, { detail: { tid: "first" } })); });
  expect(selectionProbe.selectedTaskId).toBe("first");
});

test("photos pasted into the quick add and never added are discarded when the main screen goes", async () => {
  const prepare = jest.spyOn(require("../utils/photoImage"), "preparePhoto").mockImplementation(async (file) => ({ name: file.name }));
  IpcSender.photo = {
    stage: jest.fn((images, _o, cb) => cb({ success: true, data: images.map((image, i) => ({ photoId: `tq${i}`, stageId: `tq${i}`, state: "ready", photo: { id: `tq${i}`, name: image.name } })) })),
    discard: jest.fn((_ids, cb) => cb({ success: true, data: true })),
  };
  const { container, unmount } = view();
  const file = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
  fireEvent.paste(container.querySelector(".tc-quick input"), {
    clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }], getData: () => "" },
  });
  await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
  expect(container.querySelectorAll(".tc-quick .qpc")).toHaveLength(1);
  unmount();
  expect(IpcSender.photo.discard).toHaveBeenCalledWith(["tq0"], expect.any(Function));
  delete IpcSender.photo;
  prepare.mockRestore();
});

// The quick add's AI mode (#114.5) with 추가 전에 확인 off: the tasks go in at once, their subtasks
// after them, with an undo notice that deletes them again; read photos go into the first task only
// with 설정 > 사진 "AI가 읽은 사진도 붙이기", else they are discarded.
describe("AI mode: adding without the confirm window", () => {
  const { resetAiStore } = require("./ai/aiStore");
  const two = [
    { title: "견적서 보내기", due: { date: "2026-10-26", time: null }, start: null, repeat: null, categoryIds: ["public", "secret"], important: false, memo: "", subtasks: [] },
    { title: "디자인 리뷰 자료", due: null, start: null, repeat: null, categoryIds: [], important: true, memo: "3층", subtasks: ["시안 캡처", "피드백 정리"] },
  ];
  let attach;
  beforeEach(() => {
    resetAiStore();
    attach = false;
    IpcSender.ai = {
      settings: (cb) => cb({ success: true, data: { provider: "openai", models: { openai: "gpt-6-luna" }, confirm: false, noticeSeen: true, attachPhotos: attach, keys: {} } }),
      setSettings: (patch, cb) => cb({ success: true, data: {} }),
      extract: (input, id, cb) => cb({ success: true, data: { tasks: input.text.includes("하나") ? [two[1]] : two, provider: "openai", model: "gpt-6-luna" } }),
      cancel: (id, cb) => cb({ success: true, data: true }),
    };
  });
  afterEach(() => { delete IpcSender.ai; });
  const sendAi = async (text) => {
    await act(async () => {}); // 설정 > AI has loaded
    const input = screen.getByRole("textbox", { name: "새 할 일" });
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", ctrlKey: true });
    await act(async () => {});
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {});
  };

  test("several: added in order with their subtasks; 할 일 N개를 추가했어요, and 되돌리기 deletes them all", async () => {
    view();
    await sendAi("다음 주 할 일 두 개");
    const adds = IpcSender.req.task.addTask.mock.calls.map((c) => c[0]);
    expect(adds).toHaveLength(2);
    // Secret categories are not offered while locked, so the AI's secret id is dropped.
    expect(adds[0]).toMatchObject({ title: "견적서 보내기", categories: { public: true }, due_date: new Date(2026, 9, 26, 23, 59, 59).getTime() });
    expect(adds[1]).toMatchObject({ title: "디자인 리뷰 자료", memo: "3층", important: true, due_date: null });
    const subs = IpcSender.req.task.createSubtask.mock.calls;
    expect(subs.map((c) => [c[0].title, c[1]])).toEqual([["시안 캡처", adds[1].tid], ["피드백 정리", adds[1].tid]]);
    expect(Number(subs[0][0].created_at)).toBeLessThan(Number(subs[1][0].created_at));
    expect(notice()).toHaveTextContent("할 일 2개를 추가했어요");
    fireEvent.click(undoButton());
    expect(IpcSender.req.task.deleteTask.mock.calls.map((c) => c[0])).toEqual([adds[0].tid, adds[1].tid]);
  });

  // #114.5 review (U3): the focus stays in the emptied quick add after 바로 추가.
  test("Ctrl Z in the emptied quick add takes the AI add back; with text in it, it is the field's own undo", async () => {
    view();
    await sendAi("다음 주 할 일 두 개");
    const input = screen.getByRole("textbox", { name: "새 할 일" });
    input.focus();
    fireEvent.change(input, { target: { value: "다른 글" } });
    ctrlZ(input);
    expect(IpcSender.req.task.deleteTask).not.toHaveBeenCalled();
    expect(notice()).toHaveTextContent("할 일 2개를 추가했어요");
    fireEvent.change(input, { target: { value: "" } });
    ctrlZ(input);
    expect(IpcSender.req.task.deleteTask).toHaveBeenCalledTimes(2);
  });

  // #114.5 review (N11): some tasks refused.
  test("a refused task: 되돌리기 deletes only the added ones; photos the first task did not take are discarded", async () => {
    const prepare = jest.spyOn(require("../utils/photoImage"), "preparePhoto").mockImplementation(async (file) => ({ name: file.name }));
    IpcSender.photo = {
      stage: jest.fn((images, _o, cb) => cb({ success: true, data: images.map((image, i) => ({ photoId: `ai${i}`, stageId: `ai${i}`, state: "deferred", photo: { id: `ai${i}`, name: image.name } })) })),
      discard: jest.fn((_ids, cb) => cb({ success: true, data: true })),
    };
    attach = true;
    let n = 0;
    IpcSender.req.task.addTask.mockImplementation((entity, cb) => cb(++n === 1 ? { success: false, data: { code: "X" } } : { success: true, data: [] }));
    jest.spyOn(Toast, "error").mockImplementation(() => {});
    const { container } = view();
    await act(async () => {});
    const file = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
    fireEvent.paste(container.querySelector(".tc-quick input"), {
      clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }], getData: () => "" },
    });
    await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
    await sendAi("다음 주 할 일 두 개");
    const adds = IpcSender.req.task.addTask.mock.calls.map((c) => c[0]);
    expect(adds[0].photos).toEqual([{ stage: "ai0" }]);
    // The first (with the photo) was refused: the photo is discarded.
    expect(IpcSender.photo.discard).toHaveBeenCalledWith(["ai0"], expect.any(Function));
    fireEvent.click(undoButton());
    expect(IpcSender.req.task.deleteTask.mock.calls.map((c) => c[0])).toEqual([adds[1].tid]);
    Toast.error.mockRestore();
    delete IpcSender.photo;
    prepare.mockRestore();
  });

  // #114.5 review (U6): the AI settings belong to the account.
  test("another account loads the AI settings again", async () => {
    const { aiView } = require("./ai/aiStore");
    const settings = jest.spyOn(IpcSender.ai, "settings");
    mockContext = { ...mockContext, syncStatus: { protocolVersion: 3, uid: "u1" } };
    const { rerender } = view();
    await act(async () => {});
    const before = settings.mock.calls.length;
    expect(aiView().loaded).toBe(true);
    IpcSender.ai.settings = jest.fn((cb) => cb({ success: true, data: { provider: "anthropic", models: {}, confirm: true, keys: {} } }));
    mockContext = { ...mockContext, syncStatus: { protocolVersion: 3, uid: "u2" } };
    rerender(ui());
    await act(async () => {});
    expect(before).toBeGreaterThan(0);
    expect(IpcSender.ai.settings).toHaveBeenCalled();
    expect(aiView()).toMatchObject({ loaded: true, provider: "anthropic", confirm: true });
  });

  test("one: '…'을 추가했어요; read photos go into it only when 붙이기 is on", async () => {
    attach = true;
    view();
    await sendAi("하나만");
    expect(notice()).toHaveTextContent("'디자인 리뷰 자료'를 추가했어요");
    // No photo was pasted: nothing to put in.
    expect(IpcSender.req.task.addTask.mock.calls[0][0].photos).toEqual([]);
  });
});

test("a deleted photo: the notice '사진을 삭제했습니다' with 되돌리기 and Ctrl Z, also over the settings; a secret one goes with the lock", async () => {
  IpcSender.photo = {
    remove: jest.fn((_t, _p, cb) => cb({ success: true, data: true })),
    restore: jest.fn((items, cb) => cb({ success: true, data: { restored: items, failed: [] } })),
  };
  IpcSender.photo.purge = jest.fn((items, cb) => cb({ success: true, data: { deleted: items.length * 2, pending: 0 } }));
  view();
  // Left without 되돌리기 (5 s): the photo goes for good.
  await act(async () => { await deletePhotos([{ taskId: "first", photoId: "pd0" }]); });
  expect(IpcSender.photo.purge).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(5000); await Promise.resolve(); });
  expect(IpcSender.photo.purge).toHaveBeenCalledWith([{ taskId: "first", photoId: "pd0" }], expect.any(Function));
  act(() => { jest.advanceTimersByTime(500); });
  IpcSender.photo.purge.mockClear();
  await act(async () => { await deletePhotos([{ taskId: "first", photoId: "pd1" }]); });
  expect(notice()).toHaveTextContent("사진을 삭제했습니다되돌리기Ctrl Z");
  expect(notice()).toHaveClass("over");
  expect(notice().querySelector(".un-i.photo")).not.toBeNull();
  // Ctrl Z works while the settings window is open (a photo deleted in 모든 사진).
  const modal = document.createElement("div");
  modal.className = "modal active";
  document.body.appendChild(modal);
  ctrlZ();
  modal.remove();
  await act(async () => {});
  expect(IpcSender.photo.restore).toHaveBeenCalledWith([{ taskId: "first", photoId: "pd1" }], expect.any(Function));
  // Several at once.
  await act(async () => { await deletePhotos([{ taskId: "first", photoId: "pd2" }, { taskId: "repeat", photoId: "pd3" }]); });
  expect(notice()).toHaveTextContent("사진 2장을 삭제했습니다");
  fireEvent.click(undoButton());
  await act(async () => {});
  expect(IpcSender.photo.restore).toHaveBeenLastCalledWith([{ taskId: "first", photoId: "pd2" }, { taskId: "repeat", photoId: "pd3" }], expect.any(Function));
  // Taken back: nothing was purged.
  expect(IpcSender.photo.purge).not.toHaveBeenCalled();
  // A secret task's photo: the notice goes when the lock closes, and with it the undo.
  await unlockSecrets();
  await act(async () => { await deletePhotos([{ taskId: "secret-task", photoId: "pd4", secret: true }]); });
  expect(notice()).toHaveTextContent("사진을 삭제했습니다");
  act(() => secretProbe.lock());
  expect(notice()).toBeNull();
  await act(async () => { await Promise.resolve(); });
  expect(IpcSender.photo.purge).toHaveBeenCalledWith([{ taskId: "secret-task", photoId: "pd4" }], expect.any(Function));
  delete IpcSender.photo;
});
