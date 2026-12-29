import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { lockAgent, setAgentHome, showAgentChanges } from "../../components/agent/agentStore";
import { back, CATEGORIES, change, CLAUDE, CODEX, connection, installAgentMain, NEXT, settle, store, task, WithStore } from "../../components/agent/agentTestMain";
import { requestUnlock } from "../../components/LockScreen";
import Toast from "../../molecules/Toast";
import { prefsSelector } from "../../store/prefsSlice";
import SettingAgent from "./Agent.settings";

jest.mock("../../molecules/Toast", () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock("../../components/LockScreen", () => ({ __esModule: true, default: () => null, requestUnlock: jest.fn(() => true) }));

// 설정 > MCP (#117.3): the switch, the list of connections, the recent activity, what blocks an
// AI app, and the page while Thread is locked.
const NOW = new Date(2026, 11, 28, 14, 30, 5).getTime();
const SWITCH = "AI 앱이 할 일을 읽고 바꾸게 하기";
const two = () => [connection(CLAUDE, "Claude Code", "claude", { grants: ["health", "money"], lastUsedAt: NOW - 12 * 60000 - 10000 }), connection(CODEX, "Codex", "codex", { delete: true, client: null, lastUsedAt: null })];
let main;
beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(NOW); requestUnlock.mockReturnValue(true); });
afterEach(() => { main.restore(); jest.useRealTimers(); });
async function page(options, props) {
  main = installAgentMain(options);
  const utils = render(<WithStore><SettingAgent {...props} /></WithStore>);
  await settle();
  return utils;
}
const press = async (name, root = screen) => { fireEvent.click(root.getByRole("button", { name })); await settle(); };
const flip = async (name, root = screen) => { fireEvent.click(root.getByRole("switch", { name })); await settle(); };
const row = (id) => document.querySelector(`[data-entry="${id}"]`);
const open = async (id) => { fireEvent.click(row(id).querySelector(".ag-act__x")); await settle(); };

/* ------------------------------ On and off ------------------------------ */
test("off: what it is for; turning it on tells what it means, checks the user and goes on to the first connection", async () => {
  await page({ on: false });
  expect(screen.getByRole("heading", { name: "MCP" })).toBeInTheDocument();
  expect(screen.getByText(/내일 할 일에 회의 준비를 넣어 줘/)).toBeInTheDocument();
  expect(screen.queryByText("최근 활동")).toBeNull();
  await flip(SWITCH);
  const dialog = screen.getByRole("dialog", { name: "AI 앱이 할 일을 읽고 바꾸게 할까요?" });
  expect(dialog).toHaveTextContent("종단간 암호화 밖으로 나가요.");
  expect(main.called("toggle")).toEqual([]);
  await press("켜기", within(dialog));
  expect(main.called("verify").map((input) => [input.purpose, input.method])).toEqual([["on", "password"], ["on", "os"]]);
  expect(main.called("toggle")).toEqual([{ on: true, ticket: "ticket-1" }]);
  expect(screen.getByRole("switch", { name: SWITCH })).toBeChecked();
  // The same check covers the first connection.
  expect(screen.getByRole("dialog", { name: "AI 앱 연결" })).toHaveTextContent(NEXT);
  expect(main.called("release")).toEqual([]);
  await press("취소");
  expect(main.called("release")).toEqual(["ticket-1"]);
});
test("turning it on with connections left opens nothing; turning it off needs no check", async () => {
  await page({ on: false, connections: two() });
  expect(screen.getByText("꺼져 있어요. 연결 2개는 남아 있고, 다시 켜면 바로 쓸 수 있어요.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "+ 연결 추가" })).toBeNull();
  await flip(SWITCH);
  await press("켜기");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(main.called("release")).toEqual(["ticket-1"]);
  await flip(SWITCH);
  expect(main.called("toggle").pop()).toEqual({ on: false });
  expect(main.called("verify")).toHaveLength(2);
  expect(screen.getByRole("switch", { name: SWITCH })).not.toBeChecked();
});
test("a cancelled check and a refusal leave it off", async () => {
  await page({ on: false, os: false, password: "" });
  main.answer.verify = ({ method }) => (method === "os" ? { verified: false, code: "OS_AUTH_CANCELLED", osAvailable: true, passwordAvailable: true } : { verified: false, osAvailable: true, passwordAvailable: true });
  await flip(SWITCH);
  await press("켜기");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("dialog", { name: "AI 앱이 할 일을 읽고 바꾸게 할까요?" })).toBeInTheDocument();
  expect(main.called("toggle")).toEqual([]);
  main.ok("verify");
  main.os = true;
  main.fail("toggle", "AGENT_FOLDER_OPEN");
  await press("켜기");
  expect(Toast.error).toHaveBeenCalledWith("지금은 AI 앱이 연결할 수 없어요. 연결에 쓰는 폴더를 이 PC의 다른 사용자도 바꿀 수 있어서 막았어요.");
  expect(main.called("release")).toEqual(["ticket-1"]);
  expect(screen.getByRole("switch", { name: SWITCH })).not.toBeChecked();
});
// Turned on, with main's answer held back until go() is called.
async function turningOn(ui) {
  main = installAgentMain({ on: false });
  let answer;
  main.answer.toggle = () => new Promise((resolve) => { answer = resolve; });
  render(<WithStore>{ui ?? <SettingAgent />}</WithStore>);
  await settle();
  await flip(SWITCH);
  await press("켜기");
  return async (extra) => { await act(async () => { answer(Object.assign(main.view, { on: true, ...extra })); }); await settle(); };
}
test("while main switches it on, the question cannot be cancelled or answered again", async () => {
  const go = await turningOn(), dialog = screen.getByRole("dialog", { name: "AI 앱이 할 일을 읽고 바꾸게 할까요?" });
  expect(within(dialog).getAllByRole("button").map((button) => [button.textContent, button.disabled])).toEqual([["취소", true], ["켜기", true]]); // no ×
  fireEvent.keyDown(window, { key: "Escape" });
  expect(dialog).toBeInTheDocument();
  await go();
  expect(screen.getByRole("dialog", { name: "AI 앱 연결" })).toBeInTheDocument();
  expect(main.called("release")).toEqual([]);
});
test("locked while it was switched on: no connect window after unlocking", async () => {
  const go = await turningOn();
  await main.push({ on: true, locked: true });
  await go({ locked: true });
  await main.push({ locked: false });
  await settle();
  expect(screen.getByRole("switch", { name: SWITCH })).toBeChecked();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(main.called("release")).toEqual(["ticket-1"]);
});
test("the settings closed while it was switched on: no connect window in them", async () => {
  const go = await turningOn(<div className="modal active"><SettingAgent /></div>), modal = document.querySelector(".modal");
  await act(async () => { modal.className = "modal"; });
  await go();
  await act(async () => { modal.className = "modal active"; });
  await settle();
  expect(screen.getByRole("switch", { name: SWITCH })).toBeChecked();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(main.called("release")).toEqual(["ticket-1"]);
});
test("where Windows asks, its window is the only one, and it says why", async () => {
  await page({ on: false });
  let answer;
  main.answer.verify = ({ method }) => (method === "password" ? { verified: false, method, code: "PASSWORD_REJECTED", osAvailable: true, passwordAvailable: true } : new Promise((resolve) => { answer = resolve; }));
  await flip(SWITCH);
  screen.getByRole("button", { name: "켜기" }).focus(); // a real press does this itself
  await press("켜기");
  expect(main.called("verify")).toEqual([{ purpose: "on", method: "password" }, { purpose: "on", method: "os", why: "AI 앱이 할 일을 읽고 바꾸게 하려면 확인이 필요해요." }]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  // The app behind it takes no key and no click, and gets the focus back.
  const behind = screen.getByRole("status", { name: "Windows Hello에서 본인 확인을 기다리는 중" });
  expect(behind).toHaveFocus();
  expect(fireEvent.keyDown(behind, { key: "Enter" })).toBe(false);
  fireEvent.keyDown(behind, { key: "Escape" });
  fireEvent.mouseDown(document.querySelector(".tp-scrim")); // the second press of a double click
  expect(behind).toBeInTheDocument();
  await act(async () => answer({ verified: false, method: "os", code: "OS_AUTH_CANCELLED", osAvailable: true, passwordAvailable: true }));
  await settle();
  expect(behind).not.toBeInTheDocument();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "켜기" })).toHaveFocus();
});
test("a check that is answered after the lock gives its ticket back", async () => {
  await page({ on: false });
  let answer;
  main.answer.verify = ({ method }) => (method === "password" ? { verified: false, method, code: "PASSWORD_REJECTED", osAvailable: true, passwordAvailable: true } : new Promise((resolve) => { answer = resolve; }));
  await flip(SWITCH);
  await press("켜기");
  act(() => lockAgent());
  await settle();
  expect(document.querySelector(".ag-system")).toBeNull();
  await act(async () => answer({ verified: true, ticket: "late" }));
  await settle();
  expect(main.called("release")).toEqual(["late"]);
  expect(main.called("toggle")).toEqual([]);
});
test("with a password the check asks in the same dialog; a wrong one says so", async () => {
  await page({ on: false, os: false });
  await flip(SWITCH);
  await press("켜기");
  const check = screen.getByRole("alertdialog", { name: "본인 확인" });
  expect(check).toHaveTextContent("AI 앱이 할 일을 읽고 바꾸게 하려면 확인이 필요해요. 보관함 비밀번호를 적어 주세요.");
  const field = within(check).getByLabelText("보관함 비밀번호");
  fireEvent.change(field, { target: { value: "wrong" } });
  await press("확인", within(check));
  expect(check).toHaveTextContent("비밀번호가 맞지 않아요.");
  // Esc closes the question only.
  fireEvent.keyDown(within(check).getByLabelText("보관함 비밀번호"), { key: "Escape" });
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  await press("켜기");
  fireEvent.change(screen.getByLabelText("보관함 비밀번호"), { target: { value: "right" } });
  await press("확인");
  expect(screen.getByRole("switch", { name: SWITCH })).toBeChecked();
});
test("a view that does not come can be asked for again", async () => {
  main = installAgentMain({ connections: two() });
  main.fail("state", "AGENT_FAILED");
  render(<WithStore><SettingAgent /></WithStore>);
  await settle();
  expect(screen.getByText("상태를 불러오지 못했어요.")).toBeInTheDocument();
  main.ok("state");
  await press("다시 시도");
  expect(screen.getByRole("switch", { name: SWITCH })).toBeChecked();
});

/* ------------------------------ Connections ------------------------------ */
test("the connections: rights, last use, what is waiting and what may see secret categories", async () => {
  await page({ connections: two() });
  expect(screen.getByRole("heading", { name: "연결 2개" })).toBeInTheDocument();
  expect(screen.getByText("읽기, 추가·수정 · 마지막 사용 12분 전")).toBeInTheDocument();
  expect(screen.getByText("읽기, 추가·수정, 삭제")).toBeInTheDocument();
  expect(screen.getByText("아직 연결 안 됨")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "비밀 카테고리 2개 허용 중" }));
  expect(screen.getByRole("dialog", { name: "비밀 카테고리" })).toBeInTheDocument();
});
test("the menu of a connection: the arrow keys, Esc back to the button, and its dialogs", async () => {
  await page({ connections: two() });
  const more = screen.getByRole("button", { name: "Codex 더 보기" });
  more.focus();
  fireEvent.click(more);
  await settle();
  const menu = screen.getByRole("menu", { name: "Codex" });
  expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["이름 바꾸기", "권한 바꾸기", "비밀 카테고리", "명령 다시 보기", "연결 끊기"]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toHaveTextContent("이름 바꾸기");
  fireEvent.keyDown(document.activeElement, { key: "End" });
  expect(document.activeElement).toHaveTextContent("연결 끊기");
  fireEvent.keyDown(document.activeElement, { key: "ArrowDown" });
  expect(document.activeElement).toHaveTextContent("이름 바꾸기");
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  await settle();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(more);
  fireEvent.click(more);
  fireEvent.click(screen.getByRole("menuitem", { name: "연결 끊기" }));
  await settle();
  expect(screen.getByRole("dialog", { name: "연결을 끊을까요?" })).toHaveTextContent("바로 Codex는 Thread의");
  // Cut somewhere else meanwhile: the dialog has nothing to be about.
  await main.push({ connections: [two()[0]] });
  expect(screen.queryByRole("dialog")).toBeNull();
});
test("20 connections: no more can be made", async () => {
  await page({ connections: Array.from({ length: 20 }, (_, i) => connection(`${i}`.padStart(22, "c"), `연결 ${i}`, "other")) });
  expect(screen.getByRole("button", { name: "+ 연결 추가" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "+ 연결 추가" }).closest("[data-tip]")).toHaveAttribute("data-tip", "연결은 20개까지 만들 수 있어요");
});

/* ------------------------------ What blocks ------------------------------ */
test("too many changes: until when, gone when the time is over", async () => {
  await page({ connections: [connection(CLAUDE, "Claude Code", "claude", { limited: NOW + 8 * 60000 })] });
  expect(screen.getByRole("status")).toHaveTextContent("Claude Code가 10분 동안 할 일을 너무 많이 바꾸거나 지워서, 한도를 넘는 요청은 잠시 막았어요. 오후 2:38부터 다시 할 수 있어요. 읽기와 한도 안의 변경은 계속돼요.");
  expect(screen.getByText("한도 넘음")).toBeInTheDocument();
  act(() => { jest.advanceTimersByTime(8 * 60000 + 11000); });
  await settle();
  expect(screen.queryByText("한도 넘음")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});
test("the records are full, and what kept it from opening", async () => {
  await page({ connections: [connection(CLAUDE, "Claude Code", "claude", { full: true }), two()[1]], problem: "AGENT_PIPE_FAILED", activity: [change("a1", [task("t", "우유 사기")]), change("a0", [task("t", "우유 사기")], { state: "finished" })] });
  const [problem, full] = screen.getAllByRole("status");
  // The switch is on: the words must not say that it is off.
  expect(screen.getByRole("switch", { name: SWITCH })).toBeChecked();
  expect(problem).toHaveTextContent("지금은 AI 앱이 연결할 수 없어요. Thread를 껐다 켠 뒤 다시 시도해 주세요.");
  expect(full).toHaveTextContent("기록 공간이 가득 차서 Claude Code가 할 일을 바꿀 수 없어요.");
  await press("다시 시도", within(problem));
  expect(main.called("toggle")).toEqual([{ on: true, ticket: "ticket-1" }]);
  await press("기록 지우기", within(full));
  const dialog = screen.getByRole("dialog", { name: "최근 활동을 모두 지울까요?" });
  expect(dialog).toHaveTextContent("아직 되돌릴 수 있는 기록이 1개 있어요.");
  await press("모두 지우기", within(dialog));
  expect(screen.getByText(/아직 활동이 없어요/)).toBeInTheDocument();
});

/* ------------------------------ Activity ------------------------------ */
const done = change("a2", [task("t2", "책 반납", { kind: "completed" })], { at: NOW - 3600000, by: { id: CODEX, name: "Codex" }, tool: "complete_tasks" });
test("the activity: one line each, by day, with the names inside", async () => {
  const added = change("a1", [task("t1", "우유 사기", { kind: "created" }), task("t3", "빵 사기", { kind: "created" })], { at: NOW - 1000 });
  const read = { kind: "read", id: "r1", at: NOW - 2 * 3600000, by: { id: CLAUDE, name: "Claude Code" }, count: 7, memos: 1, secrets: 1, more: 0, items: [1, 2, 3, 4, 5, 6].map((i) => ({ id: `r${i}`, title: `읽은 일 ${i}`, memo: i === 6 })).concat({ id: "rs", title: null, hidden: true, memo: false }) };
  const grant = { kind: "grant", id: "g1", at: NOW - 86400000, by: { id: CLAUDE, name: "Claude Code" }, count: 1, categories: [{ id: "health", title: null, hidden: true }] };
  act(() => setAgentHome(null));
  await page({ connections: two(), activity: [added, done, read, grant] });
  const openSecret = jest.fn();
  act(() => setAgentHome({ categories: CATEGORIES, taskMap: { t1: { dueDate: new Date(2026, 11, 29, 11) } }, secretOpen: false, openSecret }));
  await settle();
  expect([...document.querySelectorAll(".ag-day")].map((day) => day.textContent)).toEqual(["오늘", "어제"]);
  expect(row("a1")).toHaveTextContent("방금할 일 2개를 추가했어요Claude Code");
  expect(row("a2")).toHaveTextContent("오후 1:30“책 반납”을 완료했어요Codex");
  expect(row("r1")).toHaveTextContent("오후 12:30할 일 7개를 읽었어요 (메모 1개, 비밀 1개)Claude Code");
  await open("a1");
  expect(within(row("a1")).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["추가우유 사기내일 오전 11시", "추가빵 사기"]);
  await open("r1");
  // The one whose memo was read first, four of them, the secret ones apart.
  expect(within(row("r1")).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["읽은 일 6메모도 읽음", "읽은 일 1", "읽은 일 2", "읽은 일 3", "비밀 할 일 1개이름 보기", "외 2개 더 보기"]);
  await press("외 2개 더 보기");
  expect(within(row("r1")).getAllByRole("listitem")).toHaveLength(7);
  await press("이름 보기", within(row("r1")));
  expect(openSecret).toHaveBeenCalledTimes(1);
  await open("g1");
  expect(row("g1")).toHaveTextContent("끄려면 위 연결 목록에서 “허용 중”을 누르세요.");
  await open("a1");
  expect(within(row("a1")).queryAllByRole("listitem")).toHaveLength(0);
});
test("many tasks read, some of them secret: the names, the secret ones and the rest add up to the number", async () => {
  const items = Array.from({ length: 100 }, (_, i) => (i < 10 ? { id: `s${i}`, title: null, hidden: true, memo: false } : { id: `r${i}`, title: `읽은 일 ${i}`, memo: false }));
  await page({ connections: two(), activity: [{ kind: "read", id: "r1", at: NOW, by: { id: CLAUDE, name: "Claude Code" }, count: 150, memos: 0, secrets: 15, more: 50, items }] });
  await open("r1");
  expect(within(row("r1")).getAllByRole("listitem").slice(4).map((item) => item.textContent)).toEqual(["비밀 할 일 15개", "외 131개 더 보기"]); // 4 + 15 + 131
  await press("외 131개 더 보기");
  expect(within(row("r1")).getAllByRole("listitem").pop()).toHaveTextContent("외 45개"); // 90 + 15 + 45
});
test("the last connection cut and the switch off: what was changed can still be undone and deleted", async () => {
  await page({ connections: two().slice(0, 1), activity: [done] });
  await press("Claude Code 더 보기");
  fireEvent.click(screen.getByRole("menuitem", { name: "연결 끊기" }));
  await settle();
  await press("연결 끊기");
  expect(screen.getByText("아직 연결한 AI 앱이 없어요")).toBeInTheDocument();
  await flip(SWITCH);
  expect(screen.getByRole("switch", { name: SWITCH })).not.toBeChecked();
  expect(screen.queryByText("아직 연결한 AI 앱이 없어요")).toBeNull();
  await press("되돌리기", within(row("a2")));
  expect(row("a2")).toHaveClass("past");
  await press("기록 지우기");
  await press("모두 지우기");
  await settle();
  expect(screen.queryByText("최근 활동")).toBeNull();
});
test("되돌리기 in a line; the result opens when something was left", async () => {
  await page({ connections: two(), activity: [done, change("a1", [task("t1", "우유"), task("t3", "빵")], { at: NOW - 7200000 })] });
  await press("되돌리기", within(row("a2")));
  expect(main.called("undo")).toEqual([{ ids: ["a2"] }]);
  // Struck through, with no sign; who took it back is in the tooltip, for a screen reader and in the opened line.
  expect(row("a2")).toHaveClass("past");
  expect(within(row("a2")).queryByRole("button", { name: "되돌리기" })).toBeNull();
  expect(row("a2").querySelector(".ag-act__t")).toHaveAttribute("data-tip", "되돌렸어요");
  expect(within(row("a2")).getByRole("button", { name: "“책 반납”을 완료했어요, 되돌렸어요 자세히" })).toBeInTheDocument();
  await open("a2");
  expect(row("a2").querySelector(".why")).toHaveTextContent("되돌렸어요.");
  expect(screen.queryByRole("dialog")).toBeNull();
  main.answer.undo = () => { const entry = back(main.activity[1], { t3: { result: "kept", why: "done" } }); main.activity = [main.activity[0], entry]; return { changes: [entry], skipped: [] }; };
  await press("되돌리기", within(row("a1")));
  expect(screen.getByRole("dialog", { name: "1개를 되돌리고 1개는 그대로 뒀어요" })).toHaveTextContent("그 뒤에 완료됐어요");
  await press("확인");
  expect(row("a1")).not.toHaveClass("past");
  const info = within(row("a1")).getByRole("button", { name: "1개를 되돌리고 1개는 그대로 뒀어요. 결과 보기" });
  expect(JSON.parse(info.dataset.tipGroups)).toEqual([
    { kind: "ok", head: "되돌림 1", rows: [{ text: "우유" }] }, { kind: "left", head: "그대로 둠 1", rows: [{ text: "빵", why: "이후 완료됨" }] },
  ]);
  fireEvent.click(info);
  await settle();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});
test("what cannot be pressed has a sign with the reason, and an AI app that took its change back is named", async () => {
  const by = { ...back(change("u1", [task("t1", "우유")], { at: NOW - 1000 })) };
  by.undone = { ...by.undone, by: { id: CODEX, name: "Codex" } };
  await page({ connections: two(), activity: [by, change("n1", [task("t2", "빵")], { at: NOW - 2000, state: "finished" }), back(change("p1", [task("t3", "정산")], { at: NOW - 3000 }), { t3: { result: "part" } })] });
  expect(within(row("p1")).getByRole("button", { name: "일부만 되돌림. 1개를 되돌렸어요. 결과 보기" })).toBeInTheDocument();
  expect(within(row("n1")).getByRole("img", { name: "그 뒤에 내용이 바뀌어서 되돌릴 수 없어요" })).toHaveClass("calm");
  expect(within(row("n1")).queryByRole("button", { name: "되돌리기" })).toBeNull();
  // Also over the name, which else shows itself.
  for (const at of [".ag-act__t", ".ag-nm"]) expect(row("u1").querySelector(at)).toHaveAttribute("data-tip", "Codex가 되돌렸어요");
  await open("u1");
  expect(row("u1").querySelector(".why")).toHaveTextContent("Codex가 되돌렸어요.");
});
test("a change with a later one: the button points at the one to undo first", async () => {
  const later = change("b2", [task("t1", "우유")], { at: NOW - 60000 }), first = change("b1", [task("t1", "우유", { kind: "created" })], { at: NOW - 120000, state: "locked", first: ["b2"] });
  await page({ connections: two(), activity: [later, first] });
  const button = within(row("b1")).getByRole("button", { name: "되돌리기" });
  expect(button).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(button);
  await settle();
  expect(main.called("undo")).toEqual([]);
  expect(row("b2")).toHaveClass("fresh");
  await open("b1");
  expect(row("b1")).toHaveTextContent("이 뒤 오후 2:29에 또 바뀌었어요(수정). 나중에 바뀐 것부터 되돌릴 수 있어요.");
});
test("an order says so in its opened line, also next to what else was done", async () => {
  const order = { type: "order", id: "category", kind: "order", title: null };
  const sub = (id, more) => change(id, [task("t1", "정산", { kind: "subtasks", moved: true, created: 0, changed: 0, deleted: 0, ...more })], { at: NOW - 1000 });
  await page({ connections: two(), activity: [sub("s1", { created: 1 }), sub("s2"), change("c1", [order], { state: "finished" })] });
  for (const id of ["s1", "s2", "c1"]) await open(id);
  expect(row("s1")).toHaveTextContent("하위 할 일 1개를 추가했어요");
  expect(row("s1")).toHaveTextContent("“정산”에 추가했어요. 하위 할 일 순서도 바꿨어요.");
  expect(row("s2")).toHaveTextContent("의 하위 할 일 순서를 바꿨어요");
  expect(row("s2")).not.toHaveTextContent("순서도");
  expect(row("c1")).toHaveTextContent("그 뒤에 카테고리가 또 바뀌어서 되돌리지 않아요. 왼쪽 메뉴에 나오는 카테고리 순서예요.");
});
test("수정만 표시: the lines of reading go, before the page is cut, and the choice is kept", async () => {
  const reads = Array.from({ length: 25 }, (_, i) => ({ kind: "read", id: `r${i}`, at: NOW - i * 1000, by: { id: CLAUDE, name: "Claude Code" }, count: 3, memos: 0, secrets: 0, more: 0, items: [] }));
  const grant = { kind: "grant", id: "g1", at: NOW - 86400000, by: { id: CLAUDE, name: "Claude Code" }, count: 1, categories: [{ id: "health", title: null, hidden: true }] };
  const ids = () => [...document.querySelectorAll(".ag-act")].map((line) => line.dataset.entry);
  await page({ connections: two(), activity: [...reads, done, grant] });
  expect(screen.getByRole("switch", { name: "수정만 표시" })).not.toBeChecked();
  expect(ids()).toHaveLength(20);
  expect(main.called("activity").at(-1)).toEqual({ limit: 20 });
  await flip("수정만 표시");
  expect(screen.getByRole("switch", { name: "수정만 표시" })).toBeChecked();
  expect(ids()).toEqual(["a2", "g1"]);
  expect(screen.queryByRole("button", { name: "이전 기록 더 보기" })).toBeNull();
  expect(main.called("activity").at(-1)).toEqual({ limit: 20, changesOnly: true });
  expect(prefsSelector(store.getState()).agentChangesOnly).toBe(true);
  // Only reading is left: it says so, and the switch is still there, also with MCP off and no connection.
  main.activity = reads;
  main.view = { ...main.view, on: false, connections: [] };
  await main.emit("state", main.view);
  await main.emit("changes", { added: [], updated: [] });
  await settle();
  expect(screen.getByText("바꾼 활동이 없어요. 수정만 표시를 끄면 AI 앱이 읽은 기록이 보여요.")).toBeInTheDocument();
  fireEvent.click(screen.getByText("수정만 표시", { selector: "label" }));
  await settle();
  expect(ids()).toHaveLength(20);
});
test("보기 of the notice: more is loaded until the change is there, open and marked", async () => {
  const many = Array.from({ length: 60 }, (_, i) => change(`m${i}`, [task(`t${i}`, `할 일 ${i}`)], { at: NOW - i * 60000 }));
  await page({ connections: two(), activity: many });
  expect(document.querySelectorAll(".ag-act")).toHaveLength(20);
  expect(screen.getByRole("button", { name: "이전 기록 더 보기" })).toBeInTheDocument();
  act(() => showAgentChanges(["m45"]));
  await settle();
  await settle();
  expect(document.querySelectorAll(".ag-act")).toHaveLength(60);
  expect(row("m45")).toHaveClass("open", "fresh");
  await press("기록 지우기");
  expect(screen.getByRole("dialog")).toHaveTextContent("아직 되돌릴 수 있는 기록이 60개 있어요.");
  await press("취소");
  expect(screen.queryByRole("button", { name: "이전 기록 더 보기" })).toBeNull();
});

/* ------------------------------ Locked ------------------------------ */
test("a lock with a dialog open: it closes and nothing of the connections is left", async () => {
  const close = jest.fn();
  await page({ connections: two(), activity: [done] }, { modalRef: { current: { close } } });
  await press("Claude Code 더 보기");
  fireEvent.click(screen.getByRole("menuitem", { name: "명령 다시 보기" }));
  await settle();
  expect(document.body.textContent).toContain(CLAUDE);
  act(() => lockAgent());
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.body.innerHTML).not.toMatch(new RegExp(`${CLAUDE}|${CODEX}|Claude Code|Codex|책 반납|thread-mcp`));
  expect(screen.getByText("Thread가 잠겨 있어요")).toBeInTheDocument();
  await press("잠금 풀기");
  expect(requestUnlock).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  // Without the lock screen the settings give way.
  requestUnlock.mockReturnValueOnce(false);
  await press("잠금 풀기");
  expect(close).toHaveBeenCalledTimes(1);
  // Opened again: the page is back by itself.
  await main.push({ locked: false });
  await settle();
  expect(screen.getByRole("heading", { name: "연결 2개" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).toBeNull();
});
