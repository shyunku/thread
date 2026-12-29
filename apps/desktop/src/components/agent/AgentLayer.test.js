import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { SecretSessionProvider } from "../../hooks/useSecretSession";
import Toast from "../../molecules/Toast";
import IpcSender from "../../utils/IpcSender";
import { openSettingsPage } from "../photo/photoStore";
import AgentLayer from "./AgentLayer";
import { back, CATEGORIES, change, CLAUDE, CODEX, connection, installAgentMain, settle, task, WithStore } from "./agentTestMain";

jest.mock("../../molecules/Toast", () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock("../photo/photoStore", () => ({ ...jest.requireActual("../photo/photoStore"), openSettingsPage: jest.fn() }));

// The main screen's part of the AI app connections (#117.3): the notice of a change and the undo
// result.
const TASKS = { t1: { id: "t1", title: "혈압약", categories: { health: true } }, t2: { id: "t2", title: "검진", categories: { health: true } } };
const savedVault = IpcSender.vault;
let main, lockVault;
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  const locks = new Set();
  lockVault = () => act(async () => { [...locks].forEach((fn) => fn()); });
  IpcSender.vault = { ...savedVault, verifyUser: (input, cb) => cb({ success: true, data: { verified: false, osAvailable: true, passwordAvailable: true } }), onLocked: (uid, fn) => { locks.add(fn); return () => locks.delete(fn); } };
  main = installAgentMain({ connections: [connection(CLAUDE, "Claude Code", "claude"), connection(CODEX, "Codex", "codex")] });
});
afterEach(() => { main.restore(); IpcSender.vault = savedVault; jest.useRealTimers(); });

const screenWith = (props) => <WithStore><SecretSessionProvider uid="me"><AgentLayer categories={CATEGORIES} taskMap={TASKS} {...props} /></SecretSessionProvider></WithStore>;
async function show(props) {
  const utils = render(screenWith(props));
  await settle();
  return utils;
}
const press = async (name, root = screen) => { fireEvent.click(root.getByRole("button", { name })); await settle(); };
const pass = async (ms) => { act(() => { jest.advanceTimersByTime(ms); }); await settle(); };
const note = () => document.querySelector(".ag-note");
const arrive = async (...entries) => {
  main.activity = [...entries, ...main.activity];
  await main.emit("changes", { added: entries.map((entry) => entry.id), updated: [] });
  await settle();
};
const three = (id = "a1", extra) => change(id, [1, 2, 3].map((i) => task(`${id}-${i}`, `할 일 ${i}`, { kind: "created" })), extra);

/* ------------------------------ The notice ------------------------------ */
test("a change: who did what, for 10 s, and longer under the pointer", async () => {
  await show();
  expect(note()).toBeNull();
  await arrive(three());
  expect(note()).toHaveTextContent("Claude Code가 할 일 3개를 추가했어요");
  await pass(9000);
  fireEvent.mouseEnter(note());
  await pass(20000);
  expect(note()).toHaveClass("in");
  fireEvent.mouseLeave(note());
  await pass(900);
  expect(note()).toHaveClass("in");
  await pass(200);
  expect(note()).toHaveClass("out");
  await pass(1000);
  expect(note()).toBeNull();
});
test("while the window is out of sight the changes gather and the 10 s wait", async () => {
  await show();
  await main.push({ visible: false });
  await arrive(three());
  await pass(60000);
  await arrive(three("a2", { by: { id: CODEX, name: "Codex" } }));
  expect(note()).toHaveTextContent("AI 앱 2개가 할 일 6개를 바꿨어요");
  await main.push({ visible: true });
  await pass(9900);
  expect(note()).toHaveClass("in");
  await pass(200);
  expect(note()).toHaveClass("out");
});
test("보기 opens the settings on these changes; × closes", async () => {
  await show();
  await arrive(three());
  await press("보기");
  expect(openSettingsPage).toHaveBeenCalledWith("AGENT");
  expect(note()).toBeNull();
  await arrive(three("a2"));
  expect(note()).toHaveTextContent("할 일 3개를 추가했어요"); // the first one is over
  await press("닫기");
  await pass(1000);
  expect(note()).toBeNull();
});
test("되돌리기 takes all of it back and says so", async () => {
  await show();
  await arrive(three(), three("a2"));
  await press("되돌리기");
  expect(main.called("undo")).toEqual([{ ids: ["a1", "a2"] }]);
  expect(note()).toHaveTextContent("6개를 모두 되돌렸어요");
  expect(within(note()).queryByRole("button", { name: "결과 보기" })).toBeNull();
  await pass(10100);
  await pass(1000);
  expect(note()).toBeNull();
});
test("what was left alone is in the result, over the whole window; Esc closes it", async () => {
  await show();
  main.answer.undo = ({ ids }) => {
    main.activity = main.activity.map((entry) => (ids.includes(entry.id) ? back(entry, { "a1-3": { result: "kept", why: "changed" } }) : entry));
    return { changes: main.activity, skipped: [] };
  };
  await arrive(three());
  await press("되돌리기");
  expect(note()).toHaveTextContent("2개를 되돌리고 1개는 그대로 뒀어요");
  await press("결과 보기");
  const dialog = screen.getByRole("dialog", { name: "2개를 되돌리고 1개는 그대로 뒀어요" });
  expect(within(dialog).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["할 일 1", "할 일 2", "할 일 3그 뒤에 내용이 바뀌었어요"]);
  expect(note()).toBeNull();
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
});
// Holds the answer to an undo back until the returned function is called with what main answers.
const slowUndo = () => {
  let answer;
  main.answer.undo = () => new Promise((resolve) => { answer = resolve; });
  return (result) => act(async () => { answer(result); });
};
const taken = (...ids) => {
  main.activity = main.activity.map((entry) => (ids.includes(entry.id) ? back(entry) : entry));
  return main.activity.filter((entry) => ids.includes(entry.id));
};
test("a change that comes while an undo runs is told after its result", async () => {
  await show();
  await arrive(three());
  const answer = slowUndo();
  await press("되돌리기");
  await arrive(change("a2", [1, 2].map((i) => task(`n${i}`, `새 일 ${i}`, { kind: "deleted" }))));
  await answer({ changes: taken("a1"), skipped: [] });
  await settle();
  expect(note()).toHaveTextContent("3개를 되돌렸어요"); // not 모두: two more are left
  await pass(10100);
  await pass(1000);
  expect(note()).toHaveTextContent("Claude Code가 할 일 2개를 지웠어요");
  await pass(9000);
  expect(note()).toHaveClass("in"); // with its own 10 s
  main.ok("undo");
  await press("되돌리기");
  expect(main.called("undo").pop()).toEqual({ ids: ["a2"] });
  expect(note()).toHaveTextContent("2개를 모두 되돌렸어요");
  await pass(10100);
  await pass(1000);
  expect(note()).toBeNull();
});
test("one that a later change holds is not counted as undone and is shown again", async () => {
  await show();
  await arrive(change("a1", [task("t1", "우유 사기")]), change("b1", [task("t2", "책 반납")]));
  const answer = slowUndo();
  await press("되돌리기");
  await arrive(change("a2", [task("t1", "우유 사기")]));
  main.activity = main.activity.map((entry) => (entry.id === "a1" ? { ...entry, state: "locked", first: ["a2"] } : entry));
  await answer({ changes: taken("b1"), skipped: [{ id: "a1", code: "CHANGE_LOCKED", first: "a2" }] });
  await settle();
  expect(note()).toHaveTextContent("1개를 되돌렸어요");
  // Another one while the result is on the screen: all that is left together.
  await arrive(change("a3", [task("t3", "빵 사기")]));
  expect(note()).toHaveTextContent("Claude Code가 할 일 2개를 바꿨어요");
  main.ok("undo");
  await press("되돌리기");
  expect(main.called("undo").pop().ids.sort()).toEqual(["a1", "a2", "a3"]);
});
test("closed while the undo runs: what could not be undone is told all the same", async () => {
  await show();
  await arrive(...["a1", "b1", "c1"].map((id) => change(id, [task(`t-${id}`, `할 일 ${id}`)])));
  const answer = slowUndo();
  await press("되돌리기");
  await arrive(change("a2", [task("t-a1", "할 일 a1")]));
  await press("닫기");
  await pass(1000);
  expect(note()).toBeNull();
  main.activity = main.activity.map((entry) => (entry.id === "a1" ? { ...entry, state: "locked", first: ["a2"] } : entry));
  await answer({ changes: taken("b1", "c1"), skipped: [{ id: "a1", code: "CHANGE_LOCKED", first: "a2" }] });
  await settle();
  expect(note()).toHaveTextContent("2개를 되돌렸어요"); // not 모두
  await pass(10100);
  await pass(1000);
  expect(note()).toHaveTextContent("Claude Code가 “할 일 a1”");
});
test("taken back a moment before: nothing is said, the notice goes", async () => {
  await show();
  await arrive(three());
  main.answer.undo = ({ ids }) => { taken(...ids); return { changes: [], skipped: ids.map((id) => ({ id, code: "CHANGE_UNDONE" })) }; };
  await press("되돌리기");
  expect(Toast.warn).not.toHaveBeenCalled();
  expect(note()).toBeNull();
});
test("an undo that shows a secret task as a normal one asks first", async () => {
  await show();
  main.answer.undo = ({ ids, reveal }) => { if (!reveal) throw Object.assign(Error("CHANGE_REVEALS"), { count: 2 }); return { changes: ids.map((id) => back(main.activity.find((entry) => entry.id === id))), skipped: [] }; };
  await arrive(three());
  await press("되돌리기");
  const question = screen.getByRole("alertdialog", { name: "비밀 할 일이 보통 할 일이 돼요" });
  expect(question).toHaveTextContent("되돌리면 비밀 할 일 2개가 비밀 카테고리에서 빠져서 비밀 잠금 없이도 보이는 목록에 나와요.");
  await pass(30000); // the notice waits for the answer
  await press("취소", within(question));
  expect(main.called("undo")).toHaveLength(1);
  expect(note()).toHaveTextContent("Claude Code가 할 일 3개를 추가했어요");
  await press("되돌리기");
  await press("되돌리기", within(screen.getByRole("alertdialog")));
  expect(main.called("undo")[2]).toEqual({ ids: ["a1"], reveal: true });
  expect(note()).toHaveTextContent("3개를 모두 되돌렸어요");
});
test("an undo that fails says so and leaves the notice", async () => {
  await show();
  await arrive(three());
  main.fail("undo", "AGENT_READONLY");
  await press("되돌리기");
  expect(Toast.error).toHaveBeenCalledWith("읽기 전용 기기에서는 되돌릴 수 없어요.");
  main.answer.undo = () => ({ changes: [], skipped: [{ id: "a1", code: "CHANGE_FINISHED" }] });
  await press("되돌리기");
  expect(Toast.warn).toHaveBeenCalledWith("그 뒤에 내용이 바뀌어서 되돌리지 못했어요.");
  expect(note()).not.toBeNull();
});
test("undone somewhere else, the notice goes; a change that touched nothing shows none", async () => {
  await show();
  await arrive(three());
  main.activity = [back(main.activity[0])];
  await main.emit("changes", { added: [], updated: ["a1"] });
  await settle();
  expect(note()).toBeNull();
});

/* ------------------------------ The lock ------------------------------ */
test("a lock takes the notice away", async () => {
  await show();
  await arrive(three());
  expect(note()).not.toBeNull();
  await lockVault();
  await settle();
  expect(note()).toBeNull();
  expect(document.body.textContent).not.toMatch(/Claude Code|할 일 1/);
});
