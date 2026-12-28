import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { fireEvent, render, screen } from "@testing-library/react";
import accountReducer from "../store/accountSlice";
import SettingsModal from "./Settings.modal";

test("settings preview keeps all six sections and their controls", () => {
  const store = configureStore({ reducer: { account: accountReducer } });
  render(<Provider store={store}><SettingsModal id="SETTINGS_PREVIEW" preview previewTab="data" /></Provider>);

  const navigation = screen.getByRole("navigation", { name: "설정 메뉴" });
  expect([...navigation.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["일반", "AI", "앱 연결", "사진", "데이터 및 보안", "시스템", "계정", "정보"]);
  expect(screen.getByRole("heading", { name: "데이터 및 보안" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "지금 동기화" })).toBeDisabled();
  expect(screen.getAllByText("복구 키").length).toBeGreaterThan(0);
  expect(screen.getByText("마지막 백업")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "계정" }));
  expect(screen.getByRole("button", { name: "로그아웃" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "정보" }));
  expect(screen.getByText(/^버전 \d/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "메일 보내기" })).toBeInTheDocument();
});

test("normal settings retain the account action", () => {
  const store = configureStore({ reducer: { account: accountReducer } });
  render(<Provider store={store}><SettingsModal id="SETTINGS" active /></Provider>);
  fireEvent.click(screen.getByRole("button", { name: "계정" }));
  expect(screen.getByRole("button", { name: "로그아웃" })).toBeEnabled();
});
