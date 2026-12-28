import { useEffect, useState, useSyncExternalStore } from "react";
import IpcSender from "utils/IpcSender";
import { openSettingsPage, usePhotoSecretVersion } from "../photo/photoStore";

// AI apps connected from outside (#117.3) in the window: the requests to main (IpcSender.agent),
// the view shared by 설정 > 앱 연결 and the main screen, the events, and what one of the two has to
// tell the other. Names of tasks are never kept here: an activity list lives in the component that
// shows it (useAgentActivity).

// An IpcSender.agent request as a promise: the reply's data, or Error(code) with the refusal's
// count. Without the bridge (tests, older mains) it fails with AGENT_BRIDGE_UNAVAILABLE.
export function agentCall(name, ...args) {
  return new Promise((resolve, reject) => {
    const fn = IpcSender.agent?.[name];
    if (typeof fn !== "function") return reject(Error("AGENT_BRIDGE_UNAVAILABLE"));
    try {
      fn(...args, (reply = {}) => {
        if (reply.success) resolve(reply.data);
        else reject(Object.assign(Error(reply.data?.code || "AGENT_FAILED"), { count: reply.data?.count }));
      });
    } catch {
      reject(Error("AGENT_BRIDGE_UNAVAILABLE"));
    }
  });
}

const ERRORS = {
  VAULT_LOCKED: "Thread가 잠겨 있어요.",
  VAULT_BUSY: "다른 작업이 끝나지 않았어요. 잠시 뒤에 다시 해 주세요.",
  AGENT_OFF: "앱 연결이 꺼져 있어요.",
  AGENT_NOT_FOUND: "이미 끊은 연결이에요.",
  AGENT_TOO_MANY: "연결은 20개까지 만들 수 있어요. 쓰지 않는 연결을 끊어 주세요.",
  // The switch stays on in these three: they say why nothing works, not that it is off.
  AGENT_FOLDER_OPEN: "지금은 AI 앱이 연결할 수 없어요. 연결에 쓰는 폴더를 이 PC의 다른 사용자도 바꿀 수 있어서 막았어요.",
  AGENT_HELPER_MISSING: "지금은 AI 앱이 연결할 수 없어요. 필요한 파일이 없어요. Thread를 다시 설치하면 풀릴 수 있어요.",
  AGENT_PIPE_FAILED: "지금은 AI 앱이 연결할 수 없어요. Thread를 껐다 켠 뒤 다시 시도해 주세요.",
  AGENT_READONLY: "읽기 전용 기기에서는 되돌릴 수 없어요.",
};
export const agentError = (code, fallback = "처리하지 못했어요. 다시 해 주세요.") => ERRORS[code] ?? fallback;

/* ------------------------------ View ------------------------------ */
export const MAX_CONNECTIONS = 20;
export const EMPTY_VIEW = Object.freeze({
  on: false, problem: null, locked: false, server: "thread", helper: "", home: "",
  connections: Object.freeze([]), requests: Object.freeze([]), loaded: false,
});
let view = EMPTY_VIEW;
let loading = null;
// Bumped by a lock and a reset: the answer to a request sent before it is dropped.
let generation = 0;
const listeners = new Set();
const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const changed = () => listeners.forEach((fn) => fn());

export const agentView = () => view;
export function setAgentView(next) {
  if (!next || typeof next !== "object") return;
  const list = (value) => (Array.isArray(value) ? value : []), was = view;
  view = { ...EMPTY_VIEW, ...next, connections: list(next.connections), requests: list(next.requests), loaded: true };
  if (view.locked) forget();
  // A read and an allowed category come without agent/changes.
  else if (was.loaded && !was.locked && JSON.stringify(was.connections) !== JSON.stringify(view.connections)) reloadSoon();
  changed();
}
// Asks main for the view (one request at a time); resolves with the view either way.
export function loadAgentView() {
  if (!loading) {
    const started = generation;
    const request = agentCall("state").then((data) => { if (started === generation) setAgentView(data); return view; }, () => view).finally(() => {
      if (loading === request) loading = null;
    });
    loading = request;
  }
  return loading;
}
export function useAgentView() {
  const current = useSyncExternalStore(subscribe, agentView);
  const loaded = current.loaded;
  useEffect(() => {
    startAgent();
    if (!loaded) void loadAgentView();
  }, [loaded]);
  return current;
}
// A request that answers with the whole view: it shows at once.
export function agentAction(name, ...args) {
  const started = generation;
  return agentCall(name, ...args).then((data) => {
    if (started === generation) setAgentView(data);
    return data;
  });
}

/* ------------------------------ What the screens tell each other ------------------------------ */
// The main screen lends the settings what they have no way to know: { categories, taskMap,
// secretOpen, openSecret }. The settings window lives outside it. null while there is no main screen.
let home = null;
export function setAgentHome(next) {
  const was = home;
  home = next ?? null;
  // The rows on the screen changed: what an activity list says may be old (a name, 되돌리기).
  if (home && was && (was.taskMap !== home.taskMap || was.categories !== home.categories)) reloadSoon();
  changed();
}
export const useAgentHome = () => useSyncExternalStore(subscribe, () => home);

// 보기: the settings open on the page with these changes open.
let focus = null;
export function showAgentChanges(ids) {
  focus = { ids };
  changed();
  openSettingsPage("AGENT");
}
export const useAgentFocus = () => useSyncExternalStore(subscribe, () => focus);
export const clearAgentFocus = () => { if (focus) { focus = null; changed(); } };

// One line of the app's own after an answer to a request ("요청을 거절했어요…"), for 5 s.
export const SAY_TIME = 5000;
let said = null;
let sayTimer = 0;
export function sayAgent(text, tone = "ok") {
  clearTimeout(sayTimer);
  said = { text, tone, over: !!document.querySelector(".modal.active:not(.closing)"), seq: (said?.seq ?? 0) + 1 };
  sayTimer = setTimeout(() => { said = null; changed(); }, SAY_TIME);
  changed();
}
export const useAgentSaid = () => useSyncExternalStore(subscribe, () => said);

// The Windows notification of a request was pressed: the connection it is about, until the main
// screen has taken it.
let opened = null;
export const useAgentOpened = () => useSyncExternalStore(subscribe, () => opened);
export const clearAgentOpened = () => { if (opened) { opened = null; changed(); } };

// Whether the user can see the window. Main says it (view.visible); without that, a minimised window
// is the only one known to be out of sight.
let minimised = false;
export const useAgentSeen = () => useSyncExternalStore(subscribe, () => (typeof view.visible === "boolean" ? view.visible : !minimised));

/* ------------------------------ Events, lock ------------------------------ */
const changeListeners = new Set();
// fn({ added, updated }) for every change of an AI app.
export function onAgentChanges(fn) {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

let started = false;
let stops = [];
// Listens once for the whole window.
export function startAgent() {
  if (started) return;
  started = true;
  const listen = (fn) => {
    try {
      const stop = fn();
      if (typeof stop === "function") stops.push(stop);
    } catch { /* no IPC bridge (tests, browser preview) */ }
  };
  listen(() => IpcSender.agent?.onState?.(setAgentView));
  listen(() => IpcSender.agent?.onChanges?.((data) => {
    const ids = { added: data.added ?? [], updated: data.updated ?? [] };
    reloadActivity();
    changeListeners.forEach((fn) => fn(ids));
  }));
  // The request may be newer than the view: that first.
  listen(() => IpcSender.agent?.onOpen?.(({ id }) => { void loadAgentView().then(() => { if (!view.locked) { opened = id; changed(); } }); }));
  listen(() => IpcSender.vault?.onLocked?.(null, lockAgent));
  listen(() => {
    const listener = IpcSender.onAll?.("win_state_changed", ({ success, data } = {}) => {
      if (!success || (data !== "minimize" && data !== "restore")) return;
      minimised = data === "minimize";
      changed();
    });
    return () => IpcSender.off?.("win_state_changed", listener);
  });
}

// Nothing of the vault stays: main sends a locked view too, but the window must not wait for it.
function forget() {
  generation += 1;
  loading = null;
  focus = null;
  said = null;
  opened = null;
  clearTimeout(sayTimer);
  clearTimeout(reloadTimer);
}
export function lockAgent() {
  forget();
  home = null; // the main screen goes too, a moment later
  view = { ...view, locked: true, connections: EMPTY_VIEW.connections, requests: EMPTY_VIEW.requests };
  changed();
}
// Tests, the preview.
export function resetAgentStore() {
  stops.forEach((stop) => stop());
  stops = [];
  started = false;
  minimised = false;
  changeListeners.clear();
  forget();
  home = null;
  view = EMPTY_VIEW;
  changed();
}

/* ------------------------------ Activity ------------------------------ */
let listVersion = 0;
let reloadTimer = 0;
const SETTLE_MS = 120;
export function reloadActivity() {
  clearTimeout(reloadTimer);
  listVersion += 1;
  changed();
}
function reloadSoon() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(reloadActivity, SETTLE_MS);
}
export const ACTIVITY_STEP = 20;
export const ACTIVITY_MAX = 500;
const NOTHING = Object.freeze({ items: Object.freeze([]), more: false, undoable: 0, loaded: false, failed: false, open: false, key: null, limit: 0 });

// The newest `limit` entries, or the changes `ids`: { items, more, undoable, loaded, failed, key, limit };
// undoable counts every change that can still be undone, also those past the limit (0 with ids), key
// (the ids, joined) and limit are what the items were asked with. Asked again when an AI app changed
// something, when the tasks changed and when the lock of the secret categories opened or closed.
// Closing it takes away at once what was loaded while it was open: names of secret tasks may be in it.
export function useAgentActivity({ ids = null, limit = ACTIVITY_STEP, active = true } = {}) {
  const { locked } = useAgentView();
  const open = !!useAgentHome()?.secretOpen;
  const secretVersion = usePhotoSecretVersion();
  const version = useSyncExternalStore(subscribe, () => listVersion);
  const [list, setList] = useState(NOTHING);
  const key = ids ? ids.join() : null;
  const off = !active || locked || key === "";
  useEffect(() => {
    if (off) { setList(NOTHING); return undefined; }
    let live = true;
    const asked = generation;
    const input = key === null ? { limit } : { ids: key.split(","), limit: Math.min(ACTIVITY_MAX, key.split(",").length) };
    agentCall("activity", input).then(
      (data) => { if (live && asked === generation) setList({ items: data?.items ?? [], more: !!data?.more, undoable: data?.undoable ?? 0, loaded: true, failed: false, open, key, limit }); },
      () => { if (live && asked === generation) setList((was) => ({ ...(was.open && !open ? NOTHING : was), loaded: true, failed: true, key, limit })); },
    );
    return () => { live = false; };
  }, [key, limit, off, open, secretVersion, version]);
  return off || (list.open && !open) ? NOTHING : list;
}

// Takes changes back. An answer that says what happened reloads the lists.
export function undoChanges(ids, reveal = false) {
  return agentCall("undo", reveal ? { ids, reveal: true } : { ids }).finally(reloadActivity);
}
