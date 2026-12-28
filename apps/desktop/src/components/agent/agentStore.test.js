import { act, renderHook } from "@testing-library/react";
import IpcSender from "../../utils/IpcSender";
import { openSettingsPage } from "../photo/photoStore";
import {
  agentAction, agentCall, agentView, loadAgentView, lockAgent, onAgentChanges, resetAgentStore, sayAgent, SAY_TIME, setAgentHome, showAgentChanges, undoChanges,
  useAgentActivity, useAgentFocus, useAgentOpened, useAgentSaid, useAgentSeen, useAgentView,
} from "./agentStore";
import { change, CLAUDE, connection, installAgentMain, settle, task } from "./agentTestMain";

jest.mock("../photo/photoStore", () => ({ ...jest.requireActual("../photo/photoStore"), openSettingsPage: jest.fn() }));

// The store of the AI app connections (#117.3): the view, the events, the activity lists and what a
// lock takes away.
const claude = () => connection(CLAUDE, "Claude Code", "claude");
const named = (id = "a1") => change(id, [task("t1", "우유 사기")]);
let main;
beforeEach(() => { main = installAgentMain({ connections: [claude()], activity: [named()] }); });
afterEach(() => main.restore());

test("a call resolves with the data, or fails with main's code and count", async () => {
  await expect(agentCall("state")).resolves.toMatchObject({ on: true });
  main.fail("undo", "CHANGE_REVEALS", { count: 2 });
  await expect(agentCall("undo", { ids: ["a1"] })).rejects.toMatchObject({ message: "CHANGE_REVEALS", count: 2 });
  await expect(agentCall("nothing")).rejects.toThrow("AGENT_BRIDGE_UNAVAILABLE");
  const agent = IpcSender.agent;
  delete IpcSender.agent;
  await expect(agentCall("state")).rejects.toThrow("AGENT_BRIDGE_UNAVAILABLE");
  IpcSender.agent = agent;
});

test("the view is asked for once, follows the events and an action's answer", async () => {
  const { result } = renderHook(() => [useAgentView(), useAgentView()]);
  expect(result.current[0].loaded).toBe(false);
  await settle();
  expect(result.current[0]).toMatchObject({ loaded: true, on: true });
  expect(result.current[0].connections).toHaveLength(1);
  expect(main.called("state")).toHaveLength(1);
  await main.push({ on: false });
  expect(result.current[1].on).toBe(false);
  await act(async () => { await agentAction("cut", CLAUDE); });
  expect(result.current[0].connections).toHaveLength(0);
});

test("without an answer the view stays unloaded and can be asked for again", async () => {
  main.fail("state", "AGENT_FAILED");
  await expect(loadAgentView()).resolves.toMatchObject({ loaded: false });
  main.ok("state");
  await expect(loadAgentView()).resolves.toMatchObject({ loaded: true });
});

test("a lock empties the view, what was said and shown, and drops the answers on their way", async () => {
  const { result } = renderHook(() => ({ view: useAgentView(), focus: useAgentFocus(), said: useAgentSaid(), opened: useAgentOpened(), list: useAgentActivity() }));
  await settle();
  act(() => { showAgentChanges(["a1"]); sayAgent("허용했어요"); });
  await main.emit("open", { id: CLAUDE });
  await settle();
  expect(openSettingsPage).toHaveBeenCalledWith("AGENT");
  expect(result.current).toMatchObject({ focus: { ids: ["a1"] }, said: { text: "허용했어요" }, opened: CLAUDE });
  expect(result.current.list.items[0].items[0].title).toBe("우유 사기");
  let late;
  act(() => { late = agentAction("update", { id: CLAUDE, patch: { name: "새 이름" } }); lockAgent(); });
  await act(async () => { await late; });
  expect(result.current.view).toMatchObject({ locked: true, connections: [], requests: [] });
  expect(result.current).toMatchObject({ focus: null, said: null, opened: null });
  expect(result.current.list.items).toEqual([]);
  expect(JSON.stringify(agentView())).not.toContain(CLAUDE);
  // Main says itself when it is open again.
  await main.push({ locked: false });
  await settle();
  expect(result.current.view.connections).toHaveLength(1);
  expect(result.current.list.items).toHaveLength(1);
});

test("a locked view from main does the same", async () => {
  const { result } = renderHook(() => ({ view: useAgentView(), list: useAgentActivity(), focus: useAgentFocus() }));
  await settle();
  act(() => showAgentChanges(["a1"]));
  await main.push({ locked: true, connections: [] });
  expect(result.current.list.items).toEqual([]);
  expect(result.current.focus).toBeNull();
});

test("the activity: the newest ones, asked again after a change, with more when the limit grows", async () => {
  main.activity = Array.from({ length: 30 }, (_, i) => named(`a${i}`));
  const { result, rerender } = renderHook(({ limit }) => useAgentActivity({ limit }), { initialProps: { limit: 20 } });
  expect(result.current.loaded).toBe(false);
  await settle();
  // How many can be undone counts those past the limit too.
  expect(result.current).toMatchObject({ loaded: true, failed: false, more: true, undoable: 30 });
  expect(result.current.items).toHaveLength(20);
  rerender({ limit: 100 });
  await settle();
  expect(result.current).toMatchObject({ more: false });
  expect(result.current.items).toHaveLength(30);
  const heard = jest.fn(), stop = onAgentChanges(heard);
  main.activity = [named("new"), ...main.activity];
  await main.emit("changes", { added: ["new"], updated: [] });
  await settle();
  expect(result.current.items[0].id).toBe("new");
  expect(heard).toHaveBeenCalledWith({ added: ["new"], updated: [] });
  stop();
  await act(async () => { await undoChanges(["new"]); });
  await settle();
  expect(result.current.items[0].state).toBe("undone");
  expect(result.current.undoable).toBe(30);
});

test("the activity: chosen ones, none asked for while it is off, a failure says so", async () => {
  main.activity = [named("a1"), named("a2"), named("a3")];
  const { result, rerender } = renderHook((props) => useAgentActivity(props), { initialProps: { ids: ["a3", "a1"], active: false } });
  await settle();
  expect(main.called("activity")).toEqual([]);
  rerender({ ids: ["a3", "a1"], active: true });
  await settle();
  expect(main.called("activity")).toEqual([{ ids: ["a3", "a1"], limit: 2 }]);
  expect(result.current.items.map((entry) => entry.id)).toEqual(["a3", "a1"]);
  expect(result.current.key).toBe("a3,a1");
  main.fail("activity", "AGENT_FAILED");
  rerender({ ids: ["a2"], active: true });
  await settle();
  expect(result.current).toMatchObject({ loaded: true, failed: true });
});

test("names loaded with the secret lock open go at once when it closes", async () => {
  const home = { categories: {}, taskMap: {}, openSecret() {} };
  main.answer.activity = () => ({ items: [change("s", [task("t", "혈압약", { secret: true })])], more: false });
  const { result } = renderHook(() => useAgentActivity());
  act(() => setAgentHome({ ...home, secretOpen: true }));
  await settle();
  expect(result.current.items[0].items[0].title).toBe("혈압약");
  let answer;
  main.answer.activity = () => new Promise((resolve) => { answer = resolve; });
  act(() => setAgentHome({ ...home, secretOpen: false }));
  expect(result.current.items).toEqual([]); // before main answers
  await settle();
  await act(async () => { answer({ items: [change("s", [task("t", null, { hidden: true })])], more: false }); });
  expect(result.current.items[0].items[0].hidden).toBe(true);
});

test("changed connections and tasks load the list again a moment later, once", async () => {
  jest.useFakeTimers();
  try {
    renderHook(() => useAgentActivity());
    await settle();
    act(() => setAgentHome({ categories: {}, taskMap: {}, secretOpen: false }));
    const before = main.called("activity").length;
    act(() => { setAgentHome({ categories: {}, taskMap: { a: 1 }, secretOpen: false }); setAgentHome({ categories: {}, taskMap: { a: 2 }, secretOpen: false }); });
    await main.push({ connections: [{ ...claude(), lastUsedAt: 5 }] });
    expect(main.called("activity")).toHaveLength(before);
    act(() => { jest.advanceTimersByTime(200); });
    await settle();
    expect(main.called("activity")).toHaveLength(before + 1);
  } finally { jest.useRealTimers(); }
});

test("what the app says goes after 5 s; a newer line starts again", () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useAgentSaid());
    act(() => sayAgent("하나"));
    act(() => { jest.advanceTimersByTime(SAY_TIME - 100); });
    act(() => sayAgent("둘", "no"));
    act(() => { jest.advanceTimersByTime(SAY_TIME - 100); });
    expect(result.current).toMatchObject({ text: "둘", tone: "no", seq: 2 });
    act(() => { jest.advanceTimersByTime(200); });
    expect(result.current).toBeNull();
  } finally { jest.useRealTimers(); }
});

test("whether the window can be seen comes from main", async () => {
  const { result } = renderHook(() => { useAgentView(); return useAgentSeen(); });
  await settle();
  expect(result.current).toBe(true);
  await main.push({ visible: false });
  expect(result.current).toBe(false);
});

test("the store without a bridge: nothing breaks", async () => {
  const agent = IpcSender.agent;
  delete IpcSender.agent;
  resetAgentStore();
  const { result } = renderHook(() => ({ view: useAgentView(), list: useAgentActivity() }));
  await settle();
  expect(result.current.view.loaded).toBe(false);
  expect(result.current.list).toMatchObject({ failed: true, items: [] });
  IpcSender.agent = agent;
});
