import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import prefsReducer from "../../store/prefsSlice";
import accountReducer from "../../store/accountSlice";
import IpcSender from "../../utils/IpcSender";
import SettingCommon from "./Common.settings";
import SettingSystem from "./System.settings";
import SettingInfo from "./Info.settings";

jest.mock("../../utils/IpcSender", () => ({
  appSettings: { get: jest.fn(), set: jest.fn() },
  releaseAlerts: { get: jest.fn() },
  openExternal: jest.fn(),
  system: { relaunch: jest.fn() },
}));

const store = () => configureStore({ reducer: { prefs: prefsReducer, account: accountReducer } });
const wrap = (ui, s = store()) => ({ ...render(<Provider store={s}>{ui}</Provider>), store: s });
const SETTINGS = { autoStart: true, closeToTray: true, hardwareAcceleration: true, betaUpdates: false, restartRequired: false };

beforeEach(() => {
  IpcSender.appSettings.get.mockImplementation((cb) => cb({ success: true, data: SETTINGS }));
  IpcSender.appSettings.set.mockImplementation((patch, cb) => cb({ success: true, data: { ...SETTINGS, ...patch, restartRequired: patch.hardwareAcceleration === false } }));
});

test("general preferences are stored in the persisted prefs slice", () => {
  const { store: s } = wrap(<SettingCommon />);
  // The same view names as the main screen header (목록 / 캘린더 / 타임라인).
  const start = screen.getByRole("radiogroup", { name: "시작할 때 보기" });
  expect(within(start).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["목록", "캘린더", "타임라인"]);
  fireEvent.click(screen.getByRole("radio", { name: "타임라인" }));
  fireEvent.click(screen.getByRole("radio", { name: "월요일" }));
  fireEvent.click(screen.getByRole("radio", { name: "24시간" }));
  expect(s.getState().prefs).toMatchObject({ startView: "timeline", weekStart: 1, timeFormat: "24", showRemain: true, remainFormat: "normal", dueFormat: "group" });
  expect(s.getState().prefs).not.toHaveProperty("timeDisplay");
  expect(screen.getByRole("radio", { name: "라이트" })).toBeDisabled();
});

test("시간 표시 picks the due and remaining formats and the 보이기 switch, with a live two-line preview", () => {
  jest.useFakeTimers().setSystemTime(new Date(2026, 9, 7, 14, 58, 19)); // Wednesday
  try {
    const { store: s } = wrap(<SettingCommon />);
    expect(screen.getByRole("radiogroup", { name: "시각 형식" })).toBeInTheDocument();
    expect(screen.getByText("할 일 목록 오른쪽 칸 위에는 기한, 아래에는 남은 시간을 연하게 보여 줘요. 숫자로 쓰는 날짜의 모양도 여기서 정해요.")).toBeInTheDocument();
    // The old 남은 시간 / 기한 choice is gone.
    expect(screen.queryByRole("radiogroup", { name: "시간 표시" })).toBeNull();

    const due = screen.getByRole("radiogroup", { name: "기한 표시 방식" });
    expect([...due.querySelectorAll("[role=radio]")].map((radio) => radio.getAttribute("aria-label"))).toEqual(["묶음 맞춤", "간단히", "자동", "정확히", "자세히"]);
    expect(within(due).getByRole("radio", { name: "묶음 맞춤" })).toHaveAttribute("aria-checked", "true");
    expect(within(due).getByText("새 기본값")).toBeInTheDocument();
    expect(within(due).getByRole("radio", { name: "묶음 맞춤" })).toHaveAccessibleDescription("오후 9시 · 금 오후 7시 · 10.16");
    expect(within(due).getByRole("radio", { name: "자동" })).toHaveAccessibleDescription("오늘 오후 9시 · 금요일 오후 7시 · 26.10.16 오후 6:00");

    const remain = screen.getByRole("radiogroup", { name: "남은 시간 표시 방식" });
    expect([...remain.querySelectorAll("[role=radio]")].map((radio) => radio.getAttribute("aria-label"))).toEqual(["간단히", "보통", "자세히", "모두"]);
    expect(within(remain).getByRole("radio", { name: "보통" })).toHaveAttribute("aria-checked", "true");
    expect(within(remain).getByRole("radio", { name: "보통" })).toHaveAccessibleDescription("3시간 30분 남음 · 1일 4시간 남음");

    // Preview: due on top, remaining time below; the overdue row is red.
    const preview = document.querySelector(".time-preview");
    const row = (title) => [...preview.querySelectorAll(".time-preview__row")].find((el) => el.textContent.includes(title));
    expect(row("분기 회고 자료 정리").querySelector(".time-preview__due")).toHaveTextContent("오후 5:58");
    expect(row("분기 회고 자료 정리").querySelector(".time-preview__remain")).toHaveTextContent("2시간 59분 남음");
    expect(row("운동 30분").querySelector(".time-preview__due")).toHaveTextContent("내일 오후 7:10");
    expect(row("주간 보고서 제출").querySelector(".time-preview__due")).toHaveClass("overdue");
    expect(row("주간 보고서 제출").querySelector(".time-preview__remain")).toHaveTextContent("3시간 40분 지남");

    fireEvent.click(within(remain).getByRole("radio", { name: "모두" }));
    expect(s.getState().prefs.remainFormat).toBe("all");
    expect(row("분기 회고 자료 정리").querySelector(".time-preview__remain")).toHaveTextContent("2시간 59분 55초 남음");
    act(() => { jest.advanceTimersByTime(1000); });
    expect(row("분기 회고 자료 정리").querySelector(".time-preview__remain")).toHaveTextContent("2시간 59분 54초 남음");

    const show = screen.getByRole("switch", { name: "남은 시간 보이기" });
    expect(show).toHaveAttribute("aria-checked", "true");
    fireEvent.click(show);
    expect(s.getState().prefs.showRemain).toBe(false);
    expect(preview.querySelector(".time-preview__remain")).toBeNull();
    expect(screen.getByRole("switch", { name: "남은 시간 보이기" })).toHaveAttribute("aria-checked", "false");

    fireEvent.click(screen.getByRole("radio", { name: "24시간" }));
    expect(row("분기 회고 자료 정리").querySelector(".time-preview__due")).toHaveTextContent("17:58");
    expect(within(due).getByRole("radio", { name: "묶음 맞춤" })).toHaveAccessibleDescription("21:00 · 금 19:00 · 10.16");
    fireEvent.click(within(due).getByRole("radio", { name: "정확히" }));
    expect(s.getState().prefs).toMatchObject({ showRemain: false, remainFormat: "all", dueFormat: "exact", timeFormat: "24" });
    expect(row("분기 회고 자료 정리").querySelector(".time-preview__due")).toHaveTextContent("26.10.07 17:58");
  } finally {
    jest.useRealTimers();
  }
});

test("시간 표시 > 날짜: the separator, the year's digits and the 0 padding, with live examples and preview (#111)", () => {
  jest.useFakeTimers().setSystemTime(new Date(2026, 10, 16, 13, 20));
  try {
    const { store: s } = wrap(<SettingCommon />);
    const sep = screen.getByRole("radiogroup", { name: "날짜 구분 기호" });
    const digits = screen.getByRole("radiogroup", { name: "연도 자릿수" });
    expect(within(sep).getByRole("radio", { name: "점" })).toHaveAttribute("aria-checked", "true");
    expect(within(sep).getByRole("radio", { name: "점" })).toHaveAccessibleDescription("11.18 · 28.03.01 · 26.11.02 ~ 27.02.28");
    expect(within(sep).getByRole("radio", { name: "빗금" })).toHaveAccessibleDescription("11/18 · 28/03/01 · 26/11/02 ~ 27/02/28");
    expect(within(digits).getByRole("radio", { name: "두 자리" })).toHaveAttribute("aria-checked", "true");
    expect(within(digits).getByRole("radio", { name: "네 자리" })).toHaveAccessibleDescription("11.18 · 2028.03.01 · 2026.11.02 ~ 2027.02.28");
    expect(screen.getByText("올해가 아닌 날짜에만 붙어요")).toBeInTheDocument();
    const hint = document.querySelector(".time-display__hint");
    expect(hint).toHaveTextContent("11.18 · 28.03.01 · 26.11.02 ~ 27.02.28");
    // The preview's period over the new year has its years on both ends.
    const trip = [...document.querySelectorAll(".time-preview__row")].find((el) => el.textContent.includes("겨울 가족 여행"));
    expect(trip.querySelector(".time-preview__due")).toHaveTextContent("27.12.30 ~ 28.01.02");
    expect(trip.querySelector(".time-preview__remain")).toHaveTextContent(/뒤 시작$/);

    fireEvent.click(within(sep).getByRole("radio", { name: "빗금" }));
    fireEvent.click(within(digits).getByRole("radio", { name: "네 자리" }));
    fireEvent.click(screen.getByRole("switch", { name: "한 자리 수 앞에 0 채우기" }));
    expect(s.getState().prefs).toMatchObject({ dateSep: "/", yearDigits: 4, datePad: false });
    expect(hint).toHaveTextContent("11/18 · 2028/3/1 · 2026/11/2 ~ 2027/2/28");
    expect(trip.querySelector(".time-preview__due")).toHaveTextContent("2027/12/30 ~ 2028/1/2");
    // 정확히 always writes the year with the setting.
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "기한 표시 방식" })).getByRole("radio", { name: "정확히" }));
    expect(within(screen.getByRole("radiogroup", { name: "기한 표시 방식" })).getByRole("radio", { name: "정확히" }))
      .toHaveAccessibleDescription("2026/11/16 오후 9:00 · 2026/11/18 오후 7:00 · 2026/11/25 오후 6:00");
  } finally {
    jest.useRealTimers();
  }
});

test("시간 표시 > 날짜: 년 월 일 with its 기간 줄여 쓰기 row, no 0 padding (#113)", () => {
  jest.useFakeTimers().setSystemTime(new Date(2026, 10, 16, 13, 20));
  try {
    const { store: s } = wrap(<SettingCommon />);
    const sep = screen.getByRole("radiogroup", { name: "날짜 구분 기호" });
    expect(within(sep).getAllByRole("radio").map((radio) => radio.getAttribute("aria-label"))).toEqual(["점", "빗금", "년 월 일"]);
    expect(within(sep).getByRole("radio", { name: "년 월 일" })).toHaveAccessibleDescription("11월 18일 · 28년 3월 1일 · 26년 11월 2일 ~ 27년 2월 28일");
    // The 기간 row is only there under 년 월 일.
    expect(screen.queryByRole("switch", { name: "기간 줄여 쓰기" })).toBeNull();
    expect(screen.queryByText("끝 날짜에서 시작과 같은 해 · 달을 빼요")).toBeNull();
    expect(screen.queryByText("년 월 일에는 쓰지 않아요")).toBeNull();
    expect(screen.getByRole("switch", { name: "한 자리 수 앞에 0 채우기" })).toBeEnabled();

    fireEvent.click(within(sep).getByRole("radio", { name: "년 월 일" }));
    expect(s.getState().prefs).toMatchObject({ dateSep: "ymd", dateCompact: true });
    const compact = screen.getByRole("switch", { name: "기간 줄여 쓰기" });
    expect(compact).toHaveAttribute("aria-checked", "true");
    const period = compact.closest(".time-display__period");
    // Right under the separator choices, before 연도 자릿수.
    expect(sep.nextElementSibling).toBe(period);
    expect(period).toHaveTextContent("기간끝 날짜에서 시작과 같은 해 · 달을 빼요줄여 쓰기");
    expect(period.querySelector(".time-display__hint")).toHaveTextContent("12월 7일 ~ 9일 · 11월 30일 ~ 12월 3일 · 28년 3월 1일 ~ 3일");
    const hint = [...document.querySelectorAll(".time-display__hint")].pop();
    expect(hint).toHaveTextContent("11월 18일 · 28년 3월 1일 · 26년 11월 2일 ~ 27년 2월 28일");
    // 0 채우기 is off for 년 월 일 and says so; its stored value stays.
    const pad = screen.getByRole("switch", { name: "한 자리 수 앞에 0 채우기" });
    expect(pad).toBeDisabled();
    expect(pad.closest(".time-display__label")).toHaveClass("time-display__label--off");
    expect(screen.getByText("년 월 일에는 쓰지 않아요")).toBeInTheDocument();
    expect(s.getState().prefs.datePad).toBe(true);
    // The preview's period over the new year is written in full.
    const trip = [...document.querySelectorAll(".time-preview__row")].find((el) => el.textContent.includes("겨울 가족 여행"));
    expect(trip.querySelector(".time-preview__due")).toHaveTextContent("27년 12월 30일 ~ 28년 1월 2일");

    fireEvent.click(compact);
    expect(s.getState().prefs.dateCompact).toBe(false);
    expect(period.querySelector(".time-display__hint")).toHaveTextContent("12월 7일 ~ 12월 9일 · 11월 30일 ~ 12월 3일 · 28년 3월 1일 ~ 28년 3월 3일");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "연도 자릿수" })).getByRole("radio", { name: "네 자리" }));
    expect(period.querySelector(".time-display__hint")).toHaveTextContent("2028년 3월 1일 ~ 2028년 3월 3일");

    // Back to 점: the row goes, 0 채우기 is on again; 줄여 쓰기 is kept for next time.
    fireEvent.click(within(sep).getByRole("radio", { name: "점" }));
    expect(screen.queryByRole("switch", { name: "기간 줄여 쓰기" })).toBeNull();
    expect(screen.getByRole("switch", { name: "한 자리 수 앞에 0 채우기" })).toBeEnabled();
    expect(s.getState().prefs).toMatchObject({ dateSep: ".", dateCompact: false });
  } finally {
    jest.useRealTimers();
  }
});

test("시각 형식 names the date picker's own 12h / 24h when it differs (#113)", () => {
  const s = store();
  const { rerender } = wrap(<SettingCommon />, s);
  const desc = () => screen.getByRole("radiogroup", { name: "시각 형식" }).closest(".settings-row").querySelector(".settings-row__desc");
  expect(desc()).toHaveTextContent(/^오후 3시 \/ 15시$/);
  act(() => { s.dispatch({ type: "prefs/setPrefs", payload: { pickerTimeFormat: "24" } }); });
  rerender(<Provider store={s}><SettingCommon /></Provider>);
  expect(desc()).toHaveTextContent("오후 3시 / 15시 · 날짜 고르기는 24시간 (창에서 따로 정함)");
  // The same as 시각 형식: nothing to name.
  fireEvent.click(screen.getByRole("radio", { name: "24시간" }));
  expect(desc()).toHaveTextContent(/^오후 3시 \/ 15시$/);
  fireEvent.click(screen.getByRole("radio", { name: "12시간" }));
  expect(desc()).toHaveTextContent("날짜 고르기는 24시간 (창에서 따로 정함)");
  expect(s.getState().prefs).toMatchObject({ timeFormat: "12", pickerTimeFormat: "24" });
});

test("system toggles save through main and show the restart notice for hardware acceleration", () => {
  wrap(<SettingSystem />);
  const hardware = screen.getByRole("switch", { name: "하드웨어 가속" });
  expect(hardware).toHaveAttribute("aria-checked", "true");
  fireEvent.click(hardware);
  expect(IpcSender.appSettings.set).toHaveBeenCalledWith({ hardwareAcceleration: false }, expect.any(Function));
  expect(screen.getByText("다시 시작하면 적용")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "다시 시작" }));
  expect(IpcSender.system.relaunch).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("switch", { name: "창을 닫으면 트레이로" }));
  expect(IpcSender.appSettings.set).toHaveBeenLastCalledWith({ closeToTray: false }, expect.any(Function));
});

test("failed save restores the stored value and explains", () => {
  IpcSender.appSettings.set.mockImplementation((patch, cb) => cb({ success: false }));
  wrap(<SettingSystem />);
  fireEvent.click(screen.getByRole("switch", { name: "컴퓨터를 켜면 자동 시작" }));
  expect(screen.getByRole("alert")).toHaveTextContent("설정을 저장하지 못했어요");
  expect(screen.getByRole("switch", { name: "컴퓨터를 켜면 자동 시작" })).toHaveAttribute("aria-checked", "true");
});

test("about tab checks for updates, toggles beta and opens allowed links", async () => {
  IpcSender.releaseAlerts.get.mockImplementationOnce((cb) => cb({ success: true, data: null }))
    .mockImplementationOnce((cb) => cb({ success: true, data: { version: "2.0.1", mandatory: false } }));
  wrap(<SettingInfo />);
  fireEvent.click(screen.getByRole("button", { name: "업데이트 확인" }));
  expect(screen.getByText(/최신 버전입니다/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "업데이트 확인" }));
  expect(screen.getByText("새 버전 2.0.1을 받을 수 있어요.")).toBeInTheDocument();
  const opened = jest.fn();
  window.addEventListener("thread:open-update", opened);
  fireEvent.click(screen.getByRole("button", { name: "업데이트 보기" }));
  expect(opened).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("switch", { name: "베타 버전 받기" }));
  expect(IpcSender.appSettings.set).toHaveBeenCalledWith({ betaUpdates: true }, expect.any(Function));
  fireEvent.click(screen.getByRole("button", { name: /열기/ }));
  expect(IpcSender.openExternal).toHaveBeenCalledWith("https://site.threadapp.kr/privacy", expect.any(Function));
  fireEvent.click(screen.getByRole("button", { name: "메일 보내기" }));
  expect(IpcSender.openExternal).toHaveBeenCalledWith("mailto:shyunku.support@gmail.com", expect.any(Function));
});

test("알림 (#91): before and at the due time, saved as one reminders value in the app settings", () => {
  const REM = { enabled: true, before: true, minutes: 10, due: false };
  IpcSender.appSettings.get.mockImplementation((cb) => cb({ success: true, data: { ...SETTINGS, reminders: REM } }));
  wrap(<SettingCommon />);
  const minutes = screen.getByRole("radiogroup", { name: "기한 전에 알림 시간" });
  expect(within(minutes).getAllByRole("radio").map((r) => r.textContent)).toEqual(["5분", "10분", "15분", "30분", "1시간"]);
  expect(within(minutes).getByRole("radio", { name: "10분" })).toHaveAttribute("aria-checked", "true");
  fireEvent.click(within(minutes).getByRole("radio", { name: "30분" }));
  expect(IpcSender.appSettings.set).toHaveBeenLastCalledWith({ reminders: { ...REM, minutes: 30 } }, expect.any(Function));
  fireEvent.click(screen.getByRole("switch", { name: "기한 시각에 알림" }));
  expect(IpcSender.appSettings.set).toHaveBeenLastCalledWith({ reminders: { ...REM, minutes: 30, due: true } }, expect.any(Function));
  fireEvent.click(screen.getByRole("switch", { name: "기한 전에 알림" }));
  expect(within(minutes).getByRole("radio", { name: "5분" })).toBeDisabled();
  expect(screen.getByText(/비밀 카테고리의 할 일과 앱이 잠겨 있을 때는/)).toBeInTheDocument();
});
