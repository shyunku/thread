import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { Provider } from "react-redux";
import prefsReducer from "store/prefsSlice";
import IpcSender from "utils/IpcSender";
import { resetAiStore } from "../ai/aiStore";
import QuickAdd from "./QuickAdd";

// The quick add's AI mode (#114.5): the chip and Ctrl J, the first-time notice, waiting and Esc,
// failures, the confirm window and adding without it. IpcSender.ai is a stand-in (no main).
const NOW = new Date(2026, 11, 2, 14, 30); // Wednesday
const cats = [{ id: "work", title: "업무", color: "#4fc3d9" }, { id: "home", title: "개인", color: "#44c98b" }];
const NONE = { due: null, start: null, repeat: null, categoryIds: [], important: false };
const ONE = { title: "치과 정기 검진", due: { date: "2026-12-08", time: "15:00" }, start: null, repeat: null, categoryIds: ["home"], important: false, memo: "보험증 챙기기", subtasks: [] };
const MANY = [
  { ...ONE, title: "견적서 보내기", due: { date: "2026-12-07", time: null }, categoryIds: ["work"], memo: "" },
  { ...ONE, title: "디자인 리뷰 자료 준비", due: { date: "2026-12-09", time: null }, categoryIds: ["work"], memo: "", subtasks: ["시안 캡처", "피드백 정리"] },
  { ...ONE, title: "고객사 미팅", due: { date: "2026-12-10", time: "10:00" }, categoryIds: ["work"], memo: "3층 B 회의실" },
  { ...ONE, title: "회식 장소 예약", due: { date: "2026-12-11", time: "12:00" }, categoryIds: ["work"], memo: "", important: true },
];
let settings, extract, saved;
const saved0 = IpcSender.ai;
const view = () => ({ provider: "openai", models: { openai: "gpt-6-luna" }, catalog: { openai: ["gpt-6-luna"] }, keys: { openai: { hasKey: true, hint: "", check: "ok" } }, locked: false, ...settings });

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  resetAiStore();
  settings = { confirm: true, noticeSeen: true, attachPhotos: false };
  saved = [];
  extract = jest.fn((input, id, callback) => callback({ success: true, data: { tasks: [ONE], provider: "openai", model: "gpt-6-luna" } }));
  IpcSender.ai = {
    settings: jest.fn((callback) => callback({ success: true, data: view() })),
    setSettings: jest.fn((patch, callback) => { saved.push(patch); Object.assign(settings, patch); callback({ success: true, data: view() }); }),
    extract: (...args) => extract(...args),
    cancel: jest.fn((id, callback) => callback({ success: true, data: true })),
  };
});
afterEach(() => {
  act(() => { jest.runOnlyPendingTimers(); });
  jest.useRealTimers();
  IpcSender.ai = saved0;
});

function Bar(props) {
  const store = useState(null);
  return <QuickAdd defaults={NONE} categories={cats} store={store} {...props} />;
}
async function setup(props = {}) {
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  const onAdd = jest.fn(), onAddMany = jest.fn();
  const utils = render(<Provider store={store}><Bar onAdd={onAdd} onAddMany={onAddMany} {...props} /></Provider>);
  await act(async () => {});
  return { ...utils, onAdd, onAddMany, input: screen.getByRole("textbox", { name: "새 할 일" }) };
}
const aiChip = () => screen.getByRole("button", { name: "AI 모드" });
async function turnOn() {
  fireEvent.keyDown(window, { key: "j", code: "KeyJ", ctrlKey: true });
  await act(async () => {});
}
async function send(input, text) {
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
  await act(async () => {});
}

test("the AI chip comes first; the first time a notice asks; on: ✦, its placeholder and Ctrl J; Ctrl J turns it off", async () => {
  settings.noticeSeen = false;
  const { container, input } = await setup();
  const chips = container.querySelectorAll(".qa-chips > *");
  expect(chips[0]).toBe(aiChip());
  expect(aiChip()).toHaveAttribute("data-tip", "AI 모드 켜기 · Ctrl J");
  fireEvent.click(aiChip());
  const notice = screen.getByRole("dialog", { name: "AI 모드를 켤까요?" });
  expect(notice).toHaveTextContent("OpenAI(GPT)로 보내 할 일로 정리해요");
  expect(notice).toHaveTextContent("비밀 카테고리의 이름은 보내지 않아요.");
  fireEvent.click(within(notice).getByRole("button", { name: "취소" }));
  expect(aiChip()).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(aiChip());
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "켜기" })); });
  expect(saved).toContainEqual({ noticeSeen: true });
  expect(aiChip()).toHaveAttribute("aria-pressed", "true");
  expect(aiChip()).toHaveAttribute("data-tip", "AI 모드 끄기 · Ctrl J");
  expect(input).toHaveAttribute("placeholder", "말하듯 적거나 사진을 붙여 넣으세요");
  expect(container.querySelector(".qa-kbd")).toHaveTextContent("Ctrl J");
  expect(screen.getByRole("button", { name: "AI로 해석해서 추가" })).toHaveAttribute("data-tip", "AI로 해석해서 추가 · Enter");
  expect(container.querySelector(".tc-quick")).toHaveClass("ai");
  expect(container.querySelector(".qa-ring")).toBeInTheDocument();
  await turnOn(); // Ctrl J again: off, no notice any more
  expect(aiChip()).toHaveAttribute("aria-pressed", "false");
  expect(input).toHaveAttribute("placeholder", "할 일 추가");
  await turnOn();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(aiChip()).toHaveAttribute("aria-pressed", "true");
});

test("Enter sends the note; while it reads the field is read-only, and Esc stops it and keeps the text", async () => {
  let pending;
  extract = jest.fn((input, id, callback) => { pending = callback; });
  const { container, input, onAddMany } = await setup();
  await turnOn();
  await send(input, "다음 주 화요일 오후 3시 치과");
  expect(extract).toHaveBeenCalledWith({ text: "다음 주 화요일 오후 3시 치과", stageIds: [] }, expect.any(String), expect.any(Function));
  const id = extract.mock.calls[0][1];
  expect(input).toHaveAttribute("readonly");
  expect(screen.getByRole("status")).toHaveTextContent("해석하는 중…Esc 취소");
  expect(container.querySelector(".tc-quick")).toHaveClass("waiting");
  expect(container.querySelector(".qa-scan")).toBeInTheDocument();
  fireEvent.keyDown(input, { key: "Escape" });
  await act(async () => {});
  expect(IpcSender.ai.cancel).toHaveBeenCalledWith(id, expect.any(Function));
  expect(input).not.toHaveAttribute("readonly");
  expect(input).toHaveValue("다음 주 화요일 오후 3시 치과");
  // A late answer to the stopped request is dropped.
  await act(async () => { pending({ success: true, data: { tasks: [ONE], provider: "openai", model: "gpt-6-luna" } }); });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onAddMany).not.toHaveBeenCalled();
});

test("a failure glows red, shakes once and keeps its reason above the field until the field is edited", async () => {
  extract = jest.fn((input, id, callback) => callback({ success: false, data: { code: "AI_KEY_INVALID" } }));
  const { container, input } = await setup();
  await turnOn();
  await send(input, "치과");
  const tip = screen.getByRole("alert");
  expect(tip).toHaveTextContent("API 키가 올바르지 않아요");
  expect(within(tip).getByRole("button", { name: "설정 > AI" })).toBeInTheDocument();
  const bar = container.querySelector(".tc-quick");
  expect(bar).toHaveClass("fail", "shake");
  expect(container.querySelector(".qa-ring")).toBeNull();
  act(() => { jest.advanceTimersByTime(500); });
  expect(bar).not.toHaveClass("shake");
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fireEvent.change(input, { target: { value: "치과 예약" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(bar).not.toHaveClass("fail");
  extract = jest.fn((input, id, callback) => callback({ success: false, data: { code: "AI_NO_TASK" } }));
  await send(input, "ㅋㅋㅋ 오늘 날씨 좋다");
  expect(screen.getByRole("alert")).toHaveTextContent("할 일로 볼 내용이 없어요");
  expect(within(screen.getByRole("alert")).queryByRole("button")).toBeNull();
  expect(input).toHaveValue("ㅋㅋㅋ 오늘 날씨 좋다");
});

test("one task: the confirm window, everything editable; Enter in the title adds it, the bar empties", async () => {
  const { input, onAddMany } = await setup();
  await turnOn();
  await send(input, "다음 주 화요일 오후 3시 치과 정기 검진, 보험증 챙기기");
  const dialog = screen.getByRole("dialog", { name: "이렇게 추가할까요?" });
  expect(dialog).toHaveTextContent("GPT · gpt-6-luna");
  const title = within(dialog).getByRole("textbox", { name: "할 일 이름" });
  expect(title).toHaveValue("치과 정기 검진");
  expect(within(dialog).getByRole("button", { name: "날짜 12.08 (화) 오후 3시" })).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "카테고리 개인" })).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "보험증 챙기기" })).toBeInTheDocument(); // the memo's preview
  // The memo opens with its count; the star toggles; the date goes with its ×.
  fireEvent.click(within(dialog).getByRole("button", { name: "보험증 챙기기" }));
  expect(within(dialog).getByRole("textbox", { name: "메모" })).toHaveValue("보험증 챙기기");
  expect(dialog).toHaveTextContent("7 / 10,000");
  fireEvent.click(within(dialog).getByRole("button", { name: "중요" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "날짜 빼기" }));
  // A subtask from the folded chip.
  fireEvent.click(within(dialog).getByRole("button", { name: "하위 할 일" }));
  fireEvent.change(within(dialog).getByRole("textbox", { name: "하위 할 일" }), { target: { value: "보험증" } });
  fireEvent.change(title, { target: { value: "치과 검진" } });
  fireEvent.keyDown(title, { key: "Enter" });
  expect(onAddMany).toHaveBeenCalledTimes(1);
  const [entries, options] = onAddMany.mock.calls[0];
  expect(options).toEqual({ stageIds: [], attach: false, notice: false });
  expect(entries).toHaveLength(1);
  expect(entries[0].subtasks).toEqual(["보험증"]);
  expect(entries[0].task.toEntity()).toMatchObject({ title: "치과 검진", due_date: null, important: true, memo: "보험증 챙기기", categories: { home: true } });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(input).toHaveValue("");
});

test("several tasks: rows with checkboxes, one open at a time; N개 추가 with Ctrl Enter; 취소 keeps the note", async () => {
  extract = jest.fn((input, id, callback) => callback({ success: true, data: { tasks: MANY, provider: "anthropic", model: "claude-haiku-5-5" } }));
  const { input, onAddMany } = await setup();
  await turnOn();
  await send(input, "다음 주 할 일: …");
  let dialog = screen.getByRole("dialog", { name: "할 일 4개를 찾았어요" });
  expect(dialog).toHaveTextContent("Claude · claude-haiku-5-5");
  expect(within(dialog).getByRole("button", { name: /^4개 추가/ })).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(input).toHaveValue("다음 주 할 일: …");
  await send(input, "다음 주 할 일: …");
  dialog = screen.getByRole("dialog", { name: "할 일 4개를 찾았어요" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "이 할 일 빼기: 고객사 미팅" }));
  expect(within(dialog).getByRole("checkbox", { name: "다시 넣기: 고객사 미팅" })).toHaveAttribute("aria-checked", "false");
  // Open a row, change its title.
  fireEvent.click(within(dialog).getByRole("button", { name: "고치기: 디자인 리뷰 자료 준비" }));
  fireEvent.change(within(dialog).getByRole("textbox", { name: "할 일 이름" }), { target: { value: "리뷰 자료" } });
  fireEvent.keyDown(dialog, { key: "Enter", ctrlKey: true });
  const [entries] = onAddMany.mock.calls[0];
  expect(entries.map((e) => e.task.title)).toEqual(["견적서 보내기", "리뷰 자료", "회식 장소 예약"]);
  expect(entries[1].subtasks).toEqual(["시안 캡처", "피드백 정리"]);
  expect(entries[2].task.important).toBe(true);
});

test("다시 보지 않기 turns 추가 전에 확인 off; then the tasks are added at once with the undo notice", async () => {
  const { input, onAddMany } = await setup();
  await turnOn();
  await send(input, "치과");
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "다시 보지 않기" }));
  await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: /^추가/ })); });
  expect(saved).toContainEqual({ confirm: false });
  expect(onAddMany).toHaveBeenCalledTimes(1);
  await send(input, "치과 다시");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onAddMany).toHaveBeenCalledTimes(2);
  expect(onAddMany.mock.calls[1][1]).toEqual({ stageIds: [], attach: false, notice: true });
  expect(input).toHaveValue("");
});

test("chips the user changed win over the AI; the screen's defaults fill in", async () => {
  const { input, onAddMany } = await setup({ defaults: { ...NONE, categoryIds: ["work"] } });
  fireEvent.click(screen.getByRole("button", { name: "중요" })); // changed from the default
  await turnOn();
  await send(input, "치과");
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole("button", { name: "중요" })).toHaveAttribute("aria-pressed", "true");
  expect(within(dialog).getByRole("button", { name: "카테고리 업무" })).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "카테고리 개인" })).toBeInTheDocument();
  fireEvent.keyDown(dialog, { key: "Enter", ctrlKey: true });
  expect(onAddMany.mock.calls[0][0][0].task.toEntity()).toMatchObject({ important: true, categories: { work: true, home: true } });
});

test("without the AI bridge the mode still turns on and a request says it could not", async () => {
  IpcSender.ai = undefined;
  const { input } = await setup();
  fireEvent.click(aiChip());
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "켜기" })); });
  await send(input, "치과");
  expect(screen.getByRole("alert")).toHaveTextContent("AI로 정리하지 못했어요");
});

test("pasted photos go with the note; the confirm window says whether they are attached", async () => {
  const ID = "a".repeat(32);
  function WithPhoto(props) {
    const store = useState({ title: "", draft: NONE, base: NONE, screenKey: JSON.stringify(NONE), photos: [ID] });
    return <QuickAdd defaults={NONE} categories={cats} store={store} {...props} />;
  }
  const onAddMany = jest.fn();
  const reduxStore = configureStore({ reducer: { prefs: prefsReducer } });
  const { rerender } = render(<Provider store={reduxStore}><WithPhoto onAddMany={onAddMany} /></Provider>);
  await act(async () => {});
  await turnOn();
  const input = screen.getByRole("textbox", { name: "새 할 일" });
  // A photo alone is enough to ask.
  fireEvent.keyDown(input, { key: "Enter" });
  await act(async () => {});
  expect(extract.mock.calls[0][0]).toEqual({ text: "", stageIds: [ID] });
  let dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("사진 1장은 읽기만 하고 붙이지 않아요");
  expect(within(dialog).getByRole("button", { name: "설정 > 사진" })).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));
  // AI가 읽은 사진도 붙이기 on, several tasks: they go into the first one.
  settings.attachPhotos = true;
  extract = jest.fn((input, id, callback) => callback({ success: true, data: { tasks: MANY.slice(0, 2), provider: "openai", model: "gpt-6-luna" } }));
  fireEvent.keyDown(input, { key: "Enter" });
  await act(async () => {});
  dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("사진 1장도 첫 할 일에 붙여요");
  fireEvent.keyDown(dialog, { key: "Enter", ctrlKey: true });
  expect(onAddMany.mock.calls[0][1]).toEqual({ stageIds: [ID], attach: true, notice: false });
  rerender(<Provider store={reduxStore}><WithPhoto onAddMany={onAddMany} /></Provider>);
});
