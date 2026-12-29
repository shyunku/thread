import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { SecretSessionProvider } from "../../hooks/useSecretSession";
import Toast from "../../molecules/Toast";
import IpcSender from "../../utils/IpcSender";
import { openSettingsPage } from "../photo/photoStore";
import AgentLayer from "./AgentLayer";
import { back, CATEGORIES, change, CLAUDE, CODEX, connection, installAgentMain, settle, task, WithStore } from "./agentTestMain";

jest.mock("../../molecules/Toast", () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock("../photo/photoStore", () => ({ ...jest.requireActual("../photo/photoStore"), openSettingsPage: jest.fn() }));

// The main screen's part of the AI app connections (#117.3): the notice of a change, the request for
// secret categories, the undo result.
const TASKS = { t1: { id: "t1", title: "혈압약", categories: { health: true } }, t2: { id: "t2", title: "검진", categories: { health: true } } };
const request = (extra) => ({ id: CLAUDE, reason: "병원 예약과 겹치는지 봅니다.", at: 1000, ...extra });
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

/* ------------------------------ The request ------------------------------ */
const card = () => document.querySelector(".req-card"), small = () => document.querySelector(".req-mini");
const box = (name) => screen.getByRole("checkbox", { name: new RegExp(name) });
test("a request: the check, the categories with none picked, 허용", async () => {
  await show();
  expect(card()).toBeNull();
  await main.push({ requests: [request()] });
  expect(card()).toHaveTextContent("Claude Code가 비밀 카테고리를 보게 해 달라고 요청했어요");
  expect(document.body.textContent).not.toContain("병원 예약"); // the reason only after the check
  await press("확인하기");
  expect(main.called("verify")).toEqual([{ purpose: "request", connection: CLAUDE, method: "password" }, { purpose: "request", connection: CLAUDE, method: "os", why: "비밀 카테고리 요청을 보려면 확인이 필요해요." }]);
  const dialog = screen.getByRole("dialog", { name: "비밀 카테고리를 보여 줄까요?" });
  expect(card()).toBeNull();
  expect(dialog).toHaveTextContent("병원 예약과 겹치는지 봅니다.");
  expect(dialog).toHaveTextContent("AI가 쓴 이유 · Thread가 확인한 내용이 아니에요");
  expect(dialog).not.toHaveTextContent("업무"); // not a secret one
  expect(box("건강")).not.toBeChecked();
  expect(within(dialog).getByRole("button", { name: "허용" })).toBeDisabled();
  fireEvent.click(box("건강"));
  await press("1개 허용");
  expect(main.called("answer")).toEqual([{ id: CLAUDE, answer: "allow", categories: ["health"], ticket: "ticket-1" }]);
  expect(main.called("release")).toEqual(["ticket-1"]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("비밀 카테고리 1개를 허용했어요.");
  await pass(6000);
  expect(screen.queryByRole("status")).toBeNull();
});
test("나중에 folds it to a small button, also from the dialog with × or Esc", async () => {
  await show();
  await main.push({ requests: [request()] });
  await press("나중에");
  expect(card()).toBeNull();
  await press("비밀 카테고리 요청 · Claude Code");
  await press("나중에"); // the × of the dialog
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(small()).not.toBeNull();
  fireEvent.click(small());
  await settle();
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  await settle();
  expect(small()).not.toBeNull();
  expect(main.called("answer")).toEqual([]);
  // A new request of the same AI app is a new card.
  await main.push({ requests: [request({ at: 2000 })] });
  expect(card()).not.toBeNull();
});
test("거절 on the card needs no check; 이 앱의 요청 받지 않기 is in the dialog", async () => {
  await show();
  await main.push({ requests: [request()] });
  await press("거절");
  expect(main.called("verify")).toEqual([]);
  expect(main.called("answer")).toEqual([{ id: CLAUDE, answer: "deny" }]);
  expect(screen.getByRole("status")).toHaveTextContent("요청을 거절했어요. 1시간 동안은 다시 묻지 않아요.");
  await main.push({ requests: [request({ at: 3000 })] });
  await press("확인하기");
  await press("이 앱의 요청 받지 않기");
  expect(main.called("answer")[1]).toEqual({ id: CLAUDE, answer: "never" });
  expect(screen.getByRole("status")).toHaveTextContent("앞으로 Claude Code의 요청을 받지 않아요.");
});
test("the reason is the AI app's text and nothing else; none is said to be missing", async () => {
  await show();
  await main.push({ requests: [request({ reason: '<img src=x onerror="alert(1)"> **읽게 해 주세요**' })] });
  await press("확인하기");
  const why = document.querySelector(".req-why");
  expect(why.querySelector("img")).toBeNull();
  expect(why).toHaveTextContent('<img src=x onerror="alert(1)"> **읽게 해 주세요**');
  await press("나중에");
  await main.push({ requests: [request({ reason: "", at: 5000 })] });
  await press("확인하기");
  expect(document.querySelector(".req-why")).toHaveTextContent("AI가 이유를 적지 않았어요.");
});
test("what the AI app sees already is checked and fixed; all of it only needs a 확인", async () => {
  main.view.connections[0].grants = ["health"];
  await show();
  await main.push({ requests: [request()] });
  await press("확인하기");
  expect(box("건강")).toBeChecked();
  expect(box("건강")).toBeDisabled();
  await press("나중에");
  await main.push({ connections: [{ ...main.view.connections[0], grants: ["health", "money"] }], requests: [request({ at: 2000 })] });
  await press("확인하기");
  expect(screen.getByRole("dialog", { name: "이미 모두 볼 수 있어요" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "거절" })).toBeNull();
  await press("확인");
  expect(main.called("answer")).toEqual([{ id: CLAUDE, answer: "done" }]);
});
test("without any secret category the card only has 확인", async () => {
  await show({ categories: { work: CATEGORIES.work } });
  await main.push({ requests: [request()] });
  expect(card()).toHaveTextContent("지금은 비밀 카테고리가 없어서 보여 줄 것이 없어요.");
  await press("확인");
  expect(main.called("answer")).toEqual([{ id: CLAUDE, answer: "done" }]);
});
test("a check that ran out is asked again; one that is cancelled leaves the dialog", async () => {
  await show();
  await main.push({ requests: [request()] });
  await press("확인하기");
  fireEvent.click(box("재무"));
  main.expire();
  main.os = false; // the user cancels this time
  await press("1개 허용");
  expect(screen.getByRole("alertdialog", { name: "본인 확인" })).toBeInTheDocument(); // the password instead
  await press("취소", within(screen.getByRole("alertdialog")));
  expect(screen.getByRole("dialog", { name: "비밀 카테고리를 보여 줄까요?" })).toBeInTheDocument();
  main.os = true;
  await press("1개 허용");
  expect(main.called("answer").pop()).toMatchObject({ categories: ["money"], ticket: "ticket-2" });
  expect(screen.queryByRole("dialog")).toBeNull();
});
test("the notification goes straight to the check, but not over an open dialog", async () => {
  await show();
  main.view.requests = [request()];
  await main.emit("open", { id: CLAUDE });
  await settle();
  expect(screen.getByRole("dialog", { name: "비밀 카테고리를 보여 줄까요?" })).toBeInTheDocument();
  await press("나중에");
  const other = document.createElement("div");
  other.className = "modal active";
  other.innerHTML = '<div class="step-dialog__scrim"></div>';
  document.body.appendChild(other);
  await main.emit("open", { id: CLAUDE });
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(card()).not.toBeNull();
  other.remove();
});
test("refused by main: said, and the state is asked for again", async () => {
  await show();
  await main.push({ requests: [request()] });
  const before = main.called("state").length;
  main.fail("answer", "AGENT_NOT_FOUND");
  await press("거절");
  expect(Toast.error).toHaveBeenCalledWith("이미 끊은 연결이에요.");
  expect(main.called("state")).toHaveLength(before + 1);
});

/* ------------------------------ The lock ------------------------------ */
test("a lock takes the notice, the card, the dialog and the check away", async () => {
  await show();
  await arrive(three());
  await main.push({ requests: [request()] });
  await press("확인하기");
  fireEvent.click(box("건강"));
  await lockVault();
  await settle();
  expect(note()).toBeNull();
  expect(card()).toBeNull();
  expect(small()).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.body.textContent).not.toMatch(/병원|건강|Claude Code|할 일 1/);
  expect(main.called("release")).toEqual(["ticket-1"]);
});
test("a press beside the check does not end it while the system asks", async () => {
  await show();
  await main.push({ requests: [request()] });
  let answer;
  main.answer.verify = ({ method }) => (method === "os" ? new Promise((resolve) => { answer = resolve; }) : { verified: false, osAvailable: true, passwordAvailable: true });
  await press("확인하기");
  const behind = () => screen.queryByRole("status", { name: "Windows Hello에서 본인 확인을 기다리는 중" });
  fireEvent.mouseDown(document.querySelector(".tp-scrim")); // the second press of a double click
  fireEvent.keyDown(behind(), { key: "Escape" });
  await settle();
  expect(behind()).toBeInTheDocument();
  await act(async () => { answer({ verified: true, ticket: "good" }); });
  await settle();
  expect(behind()).toBeNull();
  expect(screen.getByRole("dialog", { name: "비밀 카테고리를 보여 줄까요?" })).toBeInTheDocument();
  expect(main.called("release")).toEqual([]);
});
test("a check that is answered after the lock gives its ticket back", async () => {
  await show();
  await main.push({ requests: [request()] });
  let answer;
  main.answer.verify = ({ method }) => (method === "os" ? new Promise((resolve) => { answer = resolve; }) : { verified: false, osAvailable: true, passwordAvailable: true });
  await press("확인하기");
  expect(document.querySelector(".ag-system")).toBeInTheDocument();
  await lockVault();
  expect(document.querySelector(".ag-system")).toBeNull();
  await act(async () => { answer({ verified: true, ticket: "late" }); });
  await settle();
  expect(main.called("release")).toEqual(["late"]);
  expect(screen.queryByRole("dialog")).toBeNull();
});
