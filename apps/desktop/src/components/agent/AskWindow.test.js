import { act, fireEvent, render, screen, within } from "@testing-library/react";
import IpcSender from "../../utils/IpcSender";
import AskWindow, { ARMED_MS, storedPrefs } from "./AskWindow";
import { settle } from "./agentTestMain";

// The small window that asks for an AI app (#117.6), with main's side of it (electron/agent/agentAsk.js)
// played here: view is the question on the screen, answer what main says to the next press.
const saved = IpcSender.agent, height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
const right = (more) => ({
  id: "q1", kind: "right", late: false, icon: "delete", title: "Claude Code가 할 일 2개를 지우려고 해요", note: "이 연결은 삭제가 꺼져 있어요.", always: "이 연결의 삭제 권한을 켜요. 설정에서 끌 수 있어요",
  items: [{ title: "우유 사기", due: new Date(2026, 11, 30, 18, 0).getTime() }, { title: "세차하기", due: null }], more: 0, ...more,
});
const secret = (more) => ({ id: "s1", kind: "secret", late: false, name: "Claude Code", title: "Claude Code가 비밀 카테고리를 보게 해 달라고 요청했어요", reason: "일정이 겹치는지 봅니다.", ...more });
const HEALTH = { id: "health", title: "건강", color: "#f88", had: false }, MONEY = { id: "money", title: "재무", color: "#5cc", had: false };
let main;
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 28, 14, 30));
  localStorage.clear();
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 240 });
  main = { view: right(), answer: { done: true }, answers: [], sizes: [], heard: new Set() };
  const reply = (make) => (...args) => { const callback = args.pop(); Promise.resolve().then(() => make(...args)).then((data) => callback({ success: true, data }), (error) => callback({ success: false, data: { code: error.message } })); };
  IpcSender.agent = {
    ask: reply(() => main.view), askSize: reply((size) => { main.sizes.push(size); return true; }),
    answerAsk: reply((input) => { main.answers.push(input); if (main.answer instanceof Error) throw main.answer; return main.answer; }),
    onAsk: (fn) => { main.heard.add(fn); return () => main.heard.delete(fn); },
  };
  main.next = async (view) => { main.view = view; act(() => main.heard.forEach((fn) => fn())); await settle(); };
});
afterEach(() => { IpcSender.agent = saved; Object.defineProperty(HTMLElement.prototype, "offsetHeight", height); jest.useRealTimers(); });

async function show(view) {
  if (view) main.view = view;
  const utils = render(<AskWindow />);
  await settle();
  return utils;
}
const later = (ms = ARMED_MS) => act(() => { jest.advanceTimersByTime(ms); });
const press = async (name) => { fireEvent.click(screen.getByRole("button", { name })); await settle(); };
const box = (name) => screen.getByRole("checkbox", { name: new RegExp(name) });

test("what is asked: the tasks with their dates, how high it is, and the three answers", async () => {
  await show();
  const dialog = screen.getByRole("dialog", { name: "Thread 권한 요청" });
  expect(dialog).toHaveTextContent("Claude Code가 할 일 2개를 지우려고 해요이 연결은 삭제가 꺼져 있어요.우유 사기12.30세차하기날짜 없음거절계속 허용이번만 허용");
  expect(main.sizes).toEqual([240]);
  expect(screen.getByRole("button", { name: "계속 허용" })).toHaveAttribute("data-tip", main.view.always);
  later();
  await press("이번만 허용");
  await main.next(right({ id: "q2" }));
  later();
  await press("거절");
  await main.next(right({ id: "q3" }));
  later();
  await press("나중에");
  expect(main.answers).toEqual([{ id: "q1", answer: "once" }, { id: "q2", answer: "deny" }, { id: "q3", answer: "later" }]);
});

test("a press right after it came up, or after it became another question, is not taken", async () => {
  await show();
  await press("이번만 허용");
  later(ARMED_MS - 50);
  await press("이번만 허용");
  expect(main.answers).toEqual([]);
  later(50);
  await main.next(right({ id: "q2", title: "Codex가 할 일 9개를 지우려고 해요" }));
  await press("이번만 허용");
  expect(main.answers).toEqual([]);
  later();
  // The same question again, now late: nothing to wait for.
  await main.next(right({ id: "q2", late: true }));
  expect(screen.getByRole("dialog")).toHaveTextContent("AI 앱은 더 기다리지 않아요. 허용한 뒤 다시 시켜 주세요.");
  await press("이번만 허용");
  expect(main.answers).toEqual([{ id: "q2", answer: "once" }]);
});

test("while main checks the user nothing can be pressed; cancelled, busy and failed leave the question", async () => {
  await show();
  later();
  for (const [reply, says] of [[{ cancelled: true }, null], [{ busy: true }, "잠시 뒤에 다시 해 주세요."], [{ failed: true }, "본인 확인을 하지 못했어요."]]) {
    let answer;
    main.answer = new Promise((resolve) => { answer = resolve; });
    await press("계속 허용");
    for (const name of ["거절", "계속 허용", "이번만 허용", "나중에"]) expect(screen.getByRole("button", { name })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await act(async () => answer(reply));
    await settle();
    if (says) expect(screen.getByRole("alert")).toHaveTextContent(says); else expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "이번만 허용" })).toBeEnabled();
  }
  expect(main.answers).toHaveLength(3);
  main.answer = Error("AGENT_NOT_FOUND");
  await press("거절");
  expect(screen.getByRole("alert")).toHaveTextContent("처리하지 못했어요.");
});

test("without Windows Hello the vault password is asked in the window; it goes nowhere else", async () => {
  await show();
  later();
  main.answer = { password: true };
  await press("계속 허용");
  const field = () => screen.getByLabelText("보관함 비밀번호");
  expect(field()).toHaveFocus();
  expect(screen.getByRole("button", { name: "확인" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "이번만 허용" })).toBeNull();
  later();
  main.answer = { wrong: true };
  fireEvent.change(field(), { target: { value: "nope" } });
  await press("확인");
  expect(screen.getByRole("alert")).toHaveTextContent("비밀번호가 맞지 않아요.");
  fireEvent.keyDown(field(), { key: "Escape" }); // back to the question
  expect(screen.getByRole("button", { name: "이번만 허용" })).toBeEnabled();
  later();
  main.answer = { password: true };
  await press("계속 허용");
  expect(field()).toHaveValue("");
  later();
  main.answer = { done: true };
  fireEvent.change(field(), { target: { value: "right" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  await settle();
  expect(main.answers).toEqual([{ id: "q1", answer: "always" }, { id: "q1", answer: "always", password: "nope" }, { id: "q1", answer: "always" }, { id: "q1", answer: "always", password: "right" }]);
  await main.next(right({ id: "q2" }));
  expect(screen.queryByLabelText("보관함 비밀번호")).toBeNull();
  expect(screen.getByRole("button", { name: "거절" })).toBeEnabled();
});

test("secret categories: nothing of them before the check, none picked, the allowed ones fixed", async () => {
  await show(secret());
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("본인 확인을 하고 보여 줄 카테고리를 골라요.AI가 쓴 이유 · Thread가 확인한 내용이 아니에요일정이 겹치는지 봅니다.");
  later();
  main.answer = { categories: [HEALTH, { ...MONEY, had: true }] };
  await press("확인하기");
  expect(dialog).toHaveTextContent("보여 줄 비밀 카테고리를 골라 주세요직접 끌 때까지 Claude Code에 계속 보여요. 고른 카테고리의 할 일은 AI 앱을 만든 회사로 전송돼요.");
  expect(box("건강")).not.toBeChecked();
  expect(box("재무")).toBeChecked();
  expect(box("재무")).toBeDisabled();
  expect(screen.getByRole("button", { name: "허용" })).toBeDisabled();
  fireEvent.click(box("건강"));
  later();
  main.answer = { done: true };
  await press("1개 허용");
  expect(main.answers).toEqual([{ id: "s1", answer: "check" }, { id: "s1", answer: "allow", categories: ["health"] }]);
});

test("secret categories: none there, or all of them allowed: only 확인", async () => {
  await show(secret());
  later();
  for (const [categories, title] of [[[], "보여 줄 비밀 카테고리가 없어요"], [[{ ...HEALTH, had: true }], "이미 모두 볼 수 있어요"]]) {
    main.answer = { categories };
    await press("확인하기");
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "거절" })).toBeNull();
    later();
    main.answer = { done: true };
    await press("확인");
    expect(main.answers.at(-1)).toEqual({ id: main.view.id, answer: "done" });
    await main.next(secret({ id: `s${main.answers.length}` }));
    later();
  }
});

test("the AI app's words are text and nothing else; a missing reason and a secret task say so", async () => {
  await show(secret({ reason: '<img src=x onerror="alert(1)"> **읽게 해 주세요**' }));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent('<img src=x onerror="alert(1)"> **읽게 해 주세요**');
  expect(within(dialog).queryByRole("img", { name: /.+/ })).toBeNull();
  await main.next(secret({ id: "s2", reason: "" }));
  expect(dialog).toHaveTextContent("AI가 이유를 적지 않았어요.");
  await main.next(right({ items: [{ title: null }], more: 12 }));
  expect(dialog).toHaveTextContent("비밀 할 일외 12개");
  await main.next(right({ items: [{ title: "업무" }, { title: null, category: true }], more: 0 }));
  expect(dialog).toHaveTextContent("업무비밀 카테고리");
});

test("nothing to ask: an empty page, and main is not told a size", async () => {
  main.view = null;
  await show();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(main.sizes).toEqual([]);
});

test("dates as the settings have them; without any, or broken ones, the usual way", async () => {
  expect(storedPrefs().dateSep).toBe(".");
  localStorage.setItem("persist:root", "{broken");
  expect(storedPrefs().dateSep).toBe(".");
  localStorage.setItem("persist:root", JSON.stringify({ prefs: JSON.stringify({ dateSep: "ymd" }) }));
  await show();
  expect(screen.getByRole("dialog")).toHaveTextContent("우유 사기12월 30일");
});

test("a second click on 취소 of the password is not one on 거절, which comes up in its place", async () => {
  await show();
  later();
  main.answer = { password: true };
  await press("계속 허용");
  later();
  await press("취소");
  await press("거절");
  expect(main.answers).toHaveLength(1);
  later();
  await press("거절");
  expect(main.answers.at(-1)).toEqual({ id: "q1", answer: "deny" });
});

test("Esc works wherever the focus is", async () => {
  await show();
  later();
  fireEvent.keyDown(document.body, { key: "Escape" });
  await settle();
  expect(main.answers).toEqual([{ id: "q1", answer: "later" }]);
});

test("secret categories: the names go when the check was too long ago", async () => {
  await show(secret({ checked: false }));
  later();
  main.answer = { categories: [HEALTH] };
  await press("확인하기");
  fireEvent.click(box("건강"));
  await main.next(secret({ checked: true, categories: [HEALTH, MONEY] }));
  expect(box("건강")).toBeChecked();
  expect(box("재무")).not.toBeChecked();
  await main.next(secret({ checked: true, late: true, categories: [MONEY] })); // 건강 is not secret any more
  expect(screen.queryByRole("checkbox", { name: /건강/ })).toBeNull();
  expect(screen.getByRole("button", { name: "허용" })).toBeDisabled();
  await main.next(secret({ checked: false, late: true }));
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByRole("button", { name: "확인하기" })).toBeEnabled();
});

test("a page that cannot be drawn tells main, which makes another one", async () => {
  const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
  const { container } = await show(right({ items: null }));
  expect(container).toBeEmptyDOMElement();
  expect(main.sizes).toEqual([0]);
  quiet.mockRestore();
});

test("a wrong password is typed over at once, and each question starts at the top of its list", async () => {
  await show();
  const list = screen.getByText("우유 사기").parentElement.parentElement;
  later();
  main.answer = { password: true };
  await press("계속 허용");
  const field = screen.getByLabelText("보관함 비밀번호");
  fireEvent.change(field, { target: { value: "nope" } });
  later();
  main.answer = { wrong: true };
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field).toHaveAttribute("readonly");
  expect(field).toHaveFocus();
  await settle();
  expect(field).toHaveFocus();
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, 4]);
  await main.next(right({ id: "q2" }));
  expect(screen.getByText("우유 사기").parentElement.parentElement).not.toBe(list);
});
