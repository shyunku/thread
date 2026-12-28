import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import Login from "./Login";

jest.mock("axios", () => ({ __esModule: true, default: { defaults: { headers: { common: {} } }, post: jest.fn() } }));

const signIn = () => {
  render(<Login />);
  userEvent.type(screen.getByPlaceholderText("Your ID..."), "synthetic");
  userEvent.type(screen.getByPlaceholderText("Your password..."), "synthetic{enter}");
};
let spies;
beforeEach(() => {
  localStorage.clear();
  window.alert = jest.fn();
  spies = ["log", "error"].map((name) => jest.spyOn(console, name).mockImplementation(() => {}));
});
afterEach(() => spies.forEach((spy) => spy.mockRestore()));
const shown = () => JSON.stringify(spies.flatMap((spy) => spy.mock.calls.flat().map((value) => (value instanceof Error ? { ...value } : value))));

test("keeps the tokens of a login out of the console", async () => {
  axios.post.mockResolvedValue({ data: { auth: { access_token: { token: "synthetic-access" }, refresh_token: { token: "synthetic-refresh" } } } });
  signIn();
  await waitFor(() => expect(localStorage.getItem("auth_token")).toBe("synthetic-access"));
  expect(shown()).not.toMatch(/synthetic-(access|refresh)/);
});

test("keeps the password hash of a refused login out of the console", async () => {
  axios.post.mockImplementation((url, data) => Promise.reject(Object.assign(Error("refused"), { config: { data } })));
  signIn();
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith("refused"));
  expect(shown()).not.toContain("encrypted_password");
});
