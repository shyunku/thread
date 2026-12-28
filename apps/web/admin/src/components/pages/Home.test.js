import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import { NOW, fakeClient, repository } from "static/js/tuf/testFixtures";
import Home from "./Home";

jest.mock("axios", () => ({
  __esModule: true,
  default: Object.assign(() => Promise.resolve({ data: { code: 401 } }), {
    defaults: { headers: { common: {} } },
    get: () => Promise.resolve({ data: 3 }),
    post: () => Promise.resolve({ data: {} }),
    isCancel: () => false,
  }),
}));

let home;
const open = () => {
  const { container } = render(<Home ref={(instance) => { home = instance; }} />);
  home.flow.api = fakeClient();
  home.flow.now = () => NOW;
  return container;
};
const beforeUnload = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

beforeEach(() => {
  localStorage.setItem("auth_token", "synthetic");
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  console.error.mockRestore();
  localStorage.clear();
});

test("the menu has Dashboard and Publish, and the 1.x Version screen is gone", () => {
  const container = open();
  expect([...container.querySelectorAll(".menu-item")].map((item) => item.textContent)).toEqual(["Dashboard", "Publish"]);
  expect(screen.getByRole("button", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
  expect(container.querySelector(".content")).toHaveTextContent("Currently Published Version");
  expect(axios.defaults.headers.common.Authorization).toBe("Bearer synthetic");
  userEvent.click(screen.getByRole("button", { name: "Publish" }));
  expect(screen.getByRole("button", { name: "Publish" })).toHaveAttribute("aria-current", "page");
  expect(container.querySelector(".content")).toHaveTextContent("업데이트 게시");
});

test("the Dashboard card opens Publish", () => {
  const container = open();
  userEvent.click(screen.getByText("Currently Published Version"));
  expect(container.querySelector(".menu-item.selected")).toHaveTextContent("Publish");
});

test("an upload survives another menu; Logout and closing the window ask first", async () => {
  const container = open();
  userEvent.click(screen.getByRole("button", { name: "Publish" }));
  await screen.findByText("v31", { selector: ".version" });
  expect(beforeUnload()).toBe(false);
  await act(async () => {
    await home.flow.pick(async () => repository());
    await home.flow.upload();
  });
  expect(beforeUnload()).toBe(true);
  userEvent.click(screen.getByRole("button", { name: "Dashboard" }));
  userEvent.click(screen.getByRole("button", { name: "Publish" }));
  expect(container.querySelector(".content")).toHaveTextContent("검증 통과");

  userEvent.click(screen.getByRole("button", { name: "Logout" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("올리던 것을 지우고 로그아웃할까요?");
  expect(localStorage.getItem("auth_token")).toBe("synthetic");
  userEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(home.flow.api.sessions.size).toBe(1);

  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(home.flow.api.sessions.size).toBe(0);
});

test("a screen that cannot be drawn leaves the menu and the question before closing", async () => {
  const container = open();
  userEvent.click(screen.getByRole("button", { name: "Publish" }));
  await screen.findByText("v31", { selector: ".version" });
  await act(async () => {
    await home.flow.pick(async () => repository());
    await home.flow.upload();
  });
  const { state } = home.flow;
  act(() => home.flow.set({ result: null }));
  expect(container.querySelector(".content")).toHaveTextContent("화면을 표시하지 못했습니다");
  expect(container.querySelectorAll(".menu-item")).toHaveLength(2);
  expect(beforeUnload()).toBe(true);
  home.flow.state = state;
  userEvent.click(screen.getByRole("button", { name: "다시 열기" }));
  expect(container.querySelector(".content")).toHaveTextContent("검증 통과");
});

test("a login token does not reach the console when a request fails", async () => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  const failure = Object.assign(Error("Network Error"), { config: { headers: { Authorization: "Bearer synthetic" } } });
  const { post, get } = axios;
  axios.post = axios.get = () => Promise.reject(failure);
  try {
    open();
    await act(async () => {});
    const shown = [...console.log.mock.calls, ...console.error.mock.calls].flat();
    expect(shown.filter((value) => value === "Network Error")).toHaveLength(2);
    expect(shown).not.toContain(failure);
  } finally {
    Object.assign(axios, { post, get });
    console.log.mockRestore();
  }
});
