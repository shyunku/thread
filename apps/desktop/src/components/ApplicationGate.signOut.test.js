import { act, render, screen } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import accountReducer, { setAccount, setAuth } from "../store/accountSlice";
import IpcSender from "../utils/IpcSender";
import Prompt from "../molecules/Prompt";
import AuthRouter from "../routers/AuthRouter";
import SettingAccount from "../modals/settings/Account.settings";
import ApplicationGate from "./ApplicationGate";

// 설정 > 계정 > 로그아웃 to the login screen (#117.5), with main's answers and events in the order
// ipc.config.js sends them. Settings opens outside the gate, as in the app (ModalRouter).
jest.mock("../utils/IpcSender", () => {
  const listeners = {};
  return {
    __emit: (topic, event) => [...(listeners[topic] || [])].forEach((callback) => callback(event)),
    onAll: (topic, callback) => { (listeners[topic] = listeners[topic] || new Set()).add(callback); return callback; },
    off: (topic, callback) => { listeners[topic]?.delete(callback); },
    req: { auth: { deleteAuthInfoSync: jest.fn() } },
    vault: { bootstrap: jest.fn(), status: jest.fn(), windowMode: jest.fn() },
  };
});
jest.mock("../pages/Login", () => () => null); // imported by AuthRouter; the route below stands in
jest.mock("../molecules/Prompt", () => ({ __esModule: true, default: { float: jest.fn() } }));
jest.mock("../molecules/Toast", () => ({ __esModule: true, default: { info: jest.fn(), error: jest.fn() } }));

const LOCK_TITLE = "Thread가 잠겼어요";
// The first draw of a whole page can take over the default second on a busy PC.
const FIRST = [{}, { timeout: 10000 }];

function setup() {
  let current = null; // main's current account
  const refused = new Set();
  IpcSender.vault.bootstrap.mockImplementation((uid, cb) => {
    if (refused.has(uid)) return cb({ success: false, data: { code: "AUTH_REQUIRED" } });
    const mode = current === null ? "E2EE" : "LOCKED";
    current = uid;
    return cb({ success: true, data: { mode } });
  });
  IpcSender.vault.status.mockImplementation((cb) => cb({ success: true, data: { osAvailable: true, passwordAvailable: true } }));
  const store = configureStore({ reducer: { account: accountReducer } });
  store.dispatch(setAccount({ uid: "u1", username: "Jo" }));
  store.dispatch(setAuth({ accessToken: "a", refreshToken: "r" }));
  const view = render(
    <Provider store={store}>
      <SettingAccount />
      <MemoryRouter initialEntries={["/home"]}>
        <Routes>
          <Route element={<AuthRouter />}>
            <Route element={<ApplicationGate uid="u1"><Outlet /></ApplicationGate>}><Route path="/home" element={<p>Private application</p>} /></Route>
          </Route>
          <Route path="/login" element={<p>Login screen</p>} />
        </Routes>
      </MemoryRouter>
    </Provider>
  );
  // Every screen the window drew.
  const seen = [];
  const record = () => {
    const text = view.container.textContent;
    seen.push(...["Private application", "Login screen", LOCK_TITLE, "작업 공간을 준비하고 있어요", "데이터에 연결하지 못했어요", "진단 코드"].filter((part) => text.includes(part) && seen.at(-1) !== part));
  };
  const observer = new MutationObserver(record);
  observer.observe(view.container, { childList: true, subtree: true, characterData: true });
  const locked = (extra) => IpcSender.__emit("vault/status", { success: true, data: { uid: "u1", phase: "LOCKED", ...extra } });
  return { store, seen, record, locked, refused, observer, main: { get current() { return current; }, leave: () => { current = null; } } };
}
const signOut = async () => {
  screen.getByRole("button", { name: "로그아웃" }).click();
  await act(async () => { await Prompt.float.mock.calls.at(-1)[2].onConfirm(); });
};

test("signing out goes from the app straight to the login screen, and main is not asked for the old account", async () => {
  const f = setup();
  expect(await screen.findByText("Private application", ...FIRST)).toBeInTheDocument();
  f.seen.length = 0;
  f.record();
  IpcSender.req.auth.deleteAuthInfoSync.mockImplementation(async () => {
    f.main.leave();
    f.refused.add("u1");
    f.locked({ signedOut: true });
    // The answer takes a moment.
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  await signOut();
  expect(await screen.findByText("Login screen")).toBeInTheDocument();
  f.observer.disconnect();
  expect(f.seen).toEqual(["Private application", "Login screen"]);
  expect(IpcSender.vault.bootstrap).toHaveBeenCalledTimes(1);
  expect(f.main.current).toBeNull();
  expect(f.store.getState().account.account.uid).toBeNull();
});

test("when the tokens could not be removed the app ends on its lock screen, still signed in", async () => {
  const f = setup();
  expect(await screen.findByText("Private application", ...FIRST)).toBeInTheDocument();
  IpcSender.req.auth.deleteAuthInfoSync.mockImplementation(async () => {
    f.locked({ signedOut: true });
    f.locked();
    throw Error("failed");
  });
  const log = jest.spyOn(console, "log").mockImplementation(() => {});
  await signOut();
  log.mockRestore();
  f.observer.disconnect();
  expect(await screen.findByText(LOCK_TITLE)).toBeInTheDocument();
  expect(screen.queryByText("Private application")).not.toBeInTheDocument();
  expect(f.store.getState().account.account.uid).toBe("u1");
});
