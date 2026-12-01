import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import DatePicker, { composeDue, composeStart, datePickerStart, startFieldOf } from "./DatePicker";
import { monthCells } from "./MiniMonth";

let mockPrefs = { weekStart: 0, timeFormat: "12" };
const mockDispatch = jest.fn();
jest.mock("react-redux", () => ({ useSelector: () => mockPrefs, useDispatch: () => mockDispatch }));
beforeEach(() => { mockPrefs = { weekStart: 0, timeFormat: "12" }; mockDispatch.mockClear(); });

const at = (m, d, h = 12, min = 0, s = 0) => new Date(2026, m - 1, d, h, min, s).getTime();
const WED = at(10, 21, 14, 30); // Wed 2026-10-21 14:30
const parts = (ms) => { const d = new Date(ms); return [d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]; };
const chips = () => within(screen.getByRole("dialog").querySelector(".dp-quick")).getAllByRole("button");
const open = (props = {}) => {
  const onChange = jest.fn(), onCancel = jest.fn();
  render(<DatePicker now={WED} anchor={{ x: 10, y: 10 }} onChange={onChange} onCancel={onCancel} {...props} />);
  return { onChange, onCancel };
};
const ok = () => fireEvent.click(screen.getByRole("button", { name: "정하기" }));
const summary = () => document.querySelector(".dp-sum").textContent;
const timeSwitch = () => screen.getByRole("switch");

describe("quick days", () => {
  const labels = (now, ws) => {
    const { unmount } = render(<DatePicker now={now} weekStart={ws} anchor={{ x: 0, y: 0 }} />);
    const out = chips().map((b) => `${b.textContent} ${b.getAttribute("data-tip")}`);
    unmount();
    return out;
  };

  test("오늘 · 내일 with date tooltips; the text field takes the other quick days' place", () => {
    const expected = ["오늘 10.21 (수)", "내일 10.22 (목)"];
    expect(labels(WED, 0)).toEqual(expected);
    expect(labels(WED, 1)).toEqual(expected);
    expect(labels(at(10, 25), 1)).toEqual(["오늘 10.25 (일)", "내일 10.26 (월)"]);
    expect(screen.queryByRole("button", { name: "이번 주 토요일" })).toBeNull();
  });

  test("a quick day picks that day and shows as chosen", () => {
    const { onChange } = open();
    fireEvent.click(screen.getByRole("button", { name: "내일" }));
    expect(screen.getByRole("button", { name: "내일" })).toHaveClass("on");
    ok();
    expect(parts(onChange.mock.calls[0][0])).toEqual([10, 22, 23, 59, 59]);
  });
});

describe("text field", () => {
  const field = () => screen.getByRole("textbox", { name: "날짜 직접 입력" });
  const type = (value) => fireEvent.change(field(), { target: { value } });
  const enter = () => fireEvent.keyDown(field(), { key: "Enter" });
  const typeIn = (value) => { type(value); enter(); };
  const line = () => document.querySelector(".dp-line");
  const HINT = "날짜나 기간(~, 부터 · 까지)을 적고 Enter를 누르세요";

  test("sits on the quick day row; empty, the line gives a hint", () => {
    open();
    expect(field().closest(".dp-quick")).toBe(screen.getByRole("dialog").querySelector(".dp-quick"));
    expect(field()).toHaveAttribute("placeholder", "직접 입력 · 예: 11/20~23");
    expect(line()).toHaveTextContent(HINT);
    expect(line()).not.toHaveClass("got");
  });

  test("typing only previews on the line; Enter fills the fields and keeps the picker open", () => {
    const { onChange } = open();
    type("내일 3시");
    expect(line()).toHaveClass("got");
    expect(line()).toHaveTextContent("10.22 (목) 오전 3:00 · Enter");
    expect(line().querySelector("svg")).not.toBeNull();
    expect(summary()).toBe("10.21 (수) · 하루 끝까지"); // nothing picked yet
    expect(document.querySelector('[data-day="2026-10-22"]')).not.toHaveClass("picked");
    enter();
    expect(onChange).not.toHaveBeenCalled();
    expect(field()).toHaveValue("");
    expect(line()).toHaveTextContent(HINT);
    expect(document.querySelector('[data-day="2026-10-22"]')).toHaveClass("picked");
    expect(timeSwitch()).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("textbox", { name: "시" })).toHaveValue("3");
    expect(screen.getByRole("button", { name: "오전" })).toHaveAttribute("aria-pressed", "true");
    expect(summary()).toBe("10.22 (목) 오전 3:00");
    enter(); // an empty field: Enter applies like 정하기
    expect(parts(onChange.mock.calls[0][0])).toEqual([10, 22, 3, 0, 0]);
  });

  test("the calendar moves to the entered month; 24h shows 24h", () => {
    open({ timeFormat: "24" });
    type("26.12.24 15시");
    expect(line()).toHaveTextContent("12.24 (목) 15:00");
    expect(screen.queryByText("2026년 12월")).toBeNull();
    enter();
    expect(screen.getByText("2026년 12월")).toBeInTheDocument();
    expect(document.querySelector('[data-day="2026-12-24"]')).toHaveClass("picked");
  });

  test("a text without a time keeps the time setting the field had", () => {
    const { onChange } = open({ value: at(10, 25, 9, 30) });
    typeIn("금요일");
    expect(summary()).toBe("10.23 (금) 오전 9:30");
    ok();
    expect(parts(onChange.mock.calls[0][0])).toEqual([10, 23, 9, 30, 0]);
  });

  test("without a time and with the time off, it stays off", () => {
    const { onChange } = open();
    typeIn("다음 주 수요일");
    expect(timeSwitch()).toHaveAttribute("aria-checked", "false");
    expect(summary()).toBe("10.28 (수) · 하루 끝까지");
    ok();
    expect(parts(onChange.mock.calls[0][0])).toEqual([10, 28, 23, 59, 59]);
  });

  test("다음 주 follows the week start", () => {
    open({ now: at(10, 25, 10), weekStart: 1 });
    typeIn("다음 주");
    expect(summary()).toBe("10.26 (월) · 하루 끝까지");
  });

  test("not understood: no hint while typing; Enter shows it and keeps the text and the pick", () => {
    const { onChange } = open();
    type("내일 3시 회의");
    expect(line()).not.toHaveClass("got");
    expect(line()).toHaveTextContent(HINT);
    enter();
    expect(onChange).not.toHaveBeenCalled();
    expect(line()).toHaveClass("bad");
    expect(line()).toHaveTextContent("알아듣지 못했어요 · 예: 내일 3시, 11/20, 11/20~11/23");
    expect(field()).toHaveValue("내일 3시 회의");
    expect(summary()).toBe("10.21 (수) · 하루 끝까지");
    type("내일 4시");
    expect(line()).toHaveTextContent("10.22 (목) 오전 4:00 · Enter");
  });

  test("written like a date but no such date: Enter says it is not valid (#113)", () => {
    const { onChange } = open();
    for (const text of ["270229", "2/30", "13/1", "25:00", "2/30~3/2"]) {
      type(text);
      expect(line()).toHaveTextContent(HINT);
      enter();
      expect(line()).toHaveClass("bad");
      expect(line()).toHaveTextContent("유효한 날짜가 아니에요 · 예: 내일 3시, 11/20, 11/20~11/23");
      expect(field()).toHaveValue(text);
    }
    expect(onChange).not.toHaveBeenCalled();
    expect(summary()).toBe("10.21 (수) · 하루 끝까지");
  });

  test("Enter while composing does nothing", () => {
    const { onChange } = open();
    type("11/20 오후 2시");
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    expect(summary()).toBe("10.21 (수) · 하루 끝까지");
    enter();
    expect(summary()).toBe("11.20 (금) 오후 2:00");
    expect(onChange).not.toHaveBeenCalled();
  });

  test("Enter on an empty field applies the current pick", () => {
    const { onChange } = open();
    enter();
    expect(parts(onChange.mock.calls[0][0])).toEqual([10, 21, 23, 59, 59]);
  });

  test("a chip or a calendar day clears the text", () => {
    open();
    type("모레");
    fireEvent.click(screen.getByRole("button", { name: "오늘" }));
    expect(field()).toHaveValue("");
    expect(line()).toHaveTextContent(HINT);
    type("모레");
    fireEvent.click(document.querySelector('[data-day="2026-10-30"]'));
    expect(field()).toHaveValue("");
    expect(summary()).toBe("10.30 (금) · 하루 끝까지");
  });

  test("clearing the text brings back the hint; the pick is unchanged", () => {
    open({ value: at(10, 25, 9, 30) });
    type("내일 15시");
    type("");
    expect(line()).toHaveTextContent(HINT);
    expect(summary()).toBe("10.25 (일) 오전 9:30");
  });
});

describe("month grid", () => {
  test("starts on 주 시작 요일 and covers whole weeks", () => {
    const sun = monthCells(2026, 9, 0), mon = monthCells(2026, 9, 1);
    expect([sun[0].getMonth() + 1, sun[0].getDate(), sun.length]).toEqual([9, 27, 35]);
    expect([mon[0].getMonth() + 1, mon[0].getDate(), mon.length]).toEqual([9, 28, 35]);
    expect(monthCells(2026, 7, 0).length).toBe(42); // August 2026 starts on a Saturday
    expect(monthCells(2026, 1, 0).length).toBe(28); // February 2026 fits four weeks
  });

  test("weekday header and weekend colours follow the week start", () => {
    open({ weekStart: 1 });
    const heads = [...document.querySelectorAll(".tp-mm-w")];
    expect(heads.map((h) => h.textContent).join("")).toBe("월화수목금토일");
    expect(heads[5]).toHaveClass("sat");
    expect(heads[6]).toHaveClass("sun");
    const first = document.querySelector(".tp-mm-c");
    expect(first).toHaveAttribute("data-day", "2026-9-28");
    expect(first).toHaveClass("out");
  });

  test("today has the ring, the picked day the fill, both together the halo", () => {
    open({ value: at(10, 28, 23, 59, 59) });
    expect(document.querySelector('[data-day="2026-10-21"]')).toHaveClass("today");
    expect(document.querySelector('[data-day="2026-10-21"]')).not.toHaveClass("picked");
    expect(document.querySelector('[data-day="2026-10-28"]')).toHaveClass("picked");
    fireEvent.click(document.querySelector('[data-day="2026-10-21"]'));
    expect(document.querySelector('[data-day="2026-10-21"]')).toHaveClass("today", "picked");
  });

  test("‹ › change the month; picking an outside day moves to its month", () => {
    open();
    expect(screen.getByText("2026년 10월")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다음 달" }));
    expect(screen.getByText("2026년 11월")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "이전 달" }));
    fireEvent.click(screen.getByRole("button", { name: "이전 달" }));
    expect(screen.getByText("2026년 9월")).toBeInTheDocument();
    fireEvent.click(document.querySelector('[data-day="2026-10-1"]'));
    expect(screen.getByText("2026년 10월")).toBeInTheDocument();
  });

  test("arrow keys move the picked day", () => {
    const { onChange } = open();
    const grid = screen.getByRole("group", { name: "2026년 10월" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    ok();
    expect(parts(onChange.mock.calls[0][0]).slice(0, 2)).toEqual([10, 29]);
  });
});

describe("time", () => {
  test("off by default: the end of the day (23:59:59)", () => {
    const { onChange } = open();
    expect(timeSwitch()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(/시간 없이 그날 끝\(오후 11:59\)까지예요/)).toBeInTheDocument();
    expect(summary()).toBe("10.21 (수) · 하루 끝까지");
    ok();
    expect(parts(onChange.mock.calls[0][0])).toEqual([10, 21, 23, 59, 59]);
  });

  test("turning it on starts at 23:59", () => {
    open();
    fireEvent.click(timeSwitch());
    expect(screen.getByRole("button", { name: "오후" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("textbox", { name: "시" })).toHaveValue("11");
    expect(screen.getByRole("textbox", { name: "분" })).toHaveValue("59");
    expect(summary()).toBe("10.21 (수) 오후 11:59");
  });

  test("a due with a set time opens with the switch on; 23:59 opens it off", () => {
    const { unmount } = render(<DatePicker now={WED} value={at(10, 25, 14, 32)} anchor={{ x: 0, y: 0 }} />);
    expect(timeSwitch()).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("textbox", { name: "시" })).toHaveValue("2");
    expect(screen.getByRole("textbox", { name: "분" })).toHaveValue("32");
    expect(summary()).toBe("10.25 (일) 오후 2:32");
    unmount();
    render(<DatePicker now={WED} value={at(10, 25, 23, 59, 59)} anchor={{ x: 0, y: 0 }} />);
    expect(timeSwitch()).toHaveAttribute("aria-checked", "false");
    expect(datePickerStart(at(10, 25, 23, 59, 0), null, WED)).toMatchObject({ on: false, minutes: 1439 });
  });

  test("12h: typing the hour and minute, 오전/오후, invalid digits start over", () => {
    const { onChange } = open();
    fireEvent.click(timeSwitch());
    const hour = screen.getByRole("textbox", { name: "시" }), minute = screen.getByRole("textbox", { name: "분" });
    fireEvent.change(hour, { target: { value: "9" } });
    expect(summary()).toBe("10.21 (수) 오후 9:59");
    expect(document.activeElement).toBe(minute); // 9 cannot start a two-digit hour
    fireEvent.change(minute, { target: { value: "0" } });
    fireEvent.change(minute, { target: { value: "05" } });
    fireEvent.click(screen.getByRole("button", { name: "오전" }));
    expect(summary()).toBe("10.21 (수) 오전 9:05");
    fireEvent.change(hour, { target: { value: "1" } });
    fireEvent.change(hour, { target: { value: "13" } }); // not an hour: the 3 starts again
    expect(hour).toHaveValue("3");
    fireEvent.change(hour, { target: { value: "12" } });
    expect(summary()).toBe("10.21 (수) 오전 12:05");
    ok();
    expect(parts(onChange.mock.calls[0][0])).toEqual([10, 21, 0, 5, 0]);
  });

  test("12h: a typed 0 hour is 12 of that half, so 오전 0 is 0:00 (#113)", () => {
    const { onChange } = open();
    fireEvent.click(timeSwitch());
    fireEvent.click(screen.getByRole("button", { name: "오전" }));
    const hour = screen.getByRole("textbox", { name: "시" }), minute = screen.getByRole("textbox", { name: "분" });
    fireEvent.change(hour, { target: { value: "0" } });
    expect(summary()).toBe("10.21 (수) 오전 12:59");
    fireEvent.change(hour, { target: { value: "00" } });
    fireEvent.blur(hour);
    expect(hour).toHaveValue("12");
    fireEvent.change(minute, { target: { value: "00" } });
    expect(summary()).toBe("10.21 (수) 오전 12:00");
    ok();
    expect(parts(onChange.mock.calls[0][0])).toEqual([10, 21, 0, 0, 0]);
    // 0 then another digit is that hour; in 오후 a 0 is 12 (noon).
    fireEvent.change(hour, { target: { value: "0" } });
    fireEvent.change(hour, { target: { value: "05" } });
    expect(summary()).toBe("10.21 (수) 오전 5:00");
    fireEvent.click(screen.getByRole("button", { name: "오후" }));
    fireEvent.change(hour, { target: { value: "0" } });
    expect(summary()).toBe("10.21 (수) 오후 12:00");
  });

  test("the start's time typed as 0:00 stays 0:00 (.001), in 12h and 24h (#113)", () => {
    const startField = () => document.querySelector(".dp-fields .dp-fd");
    for (const timeFormat of ["12", "24"]) {
      const { onChange } = open({ value: at(10, 25, 18), focus: "addStart", timeFormat });
      fireEvent.click(screen.getByRole("button", { name: "오늘" }));
      fireEvent.click(timeSwitch()); // on at 오전 9시
      const hour = screen.getByRole("textbox", { name: "시" });
      fireEvent.change(hour, { target: { value: "0" } });
      fireEvent.blur(hour);
      expect(hour).toHaveValue(timeFormat === "24" ? "00" : "12");
      expect(startField()).toHaveTextContent(timeFormat === "24" ? "00:00" : "오전 12:00");
      ok();
      expect(onChange).toHaveBeenCalledWith(at(10, 25, 18), new Date(2026, 9, 21, 0, 0, 0, 1).getTime());
      cleanup();
    }
  });

  test("24h: no 오전/오후, hours 0–23, two-digit fields", () => {
    const { onChange } = open({ timeFormat: "24" });
    fireEvent.click(timeSwitch());
    expect(screen.queryByRole("button", { name: "오전" })).toBeNull();
    const hour = screen.getByRole("textbox", { name: "시" }), minute = screen.getByRole("textbox", { name: "분" });
    expect(hour).toHaveValue("23");
    fireEvent.change(hour, { target: { value: "0" } });
    fireEvent.change(hour, { target: { value: "08" } });
    fireEvent.change(minute, { target: { value: "30" } });
    fireEvent.blur(hour);
    expect(hour).toHaveValue("08");
    expect(summary()).toBe("10.21 (수) 08:30");
    ok();
    expect(parts(onChange.mock.calls[0][0])).toEqual([10, 21, 8, 30, 0]);
  });

  test("arrow keys step with wrap-around", () => {
    open({ timeFormat: "24" });
    fireEvent.click(timeSwitch());
    const minute = screen.getByRole("textbox", { name: "분" }), hour = screen.getByRole("textbox", { name: "시" });
    fireEvent.keyDown(minute, { key: "ArrowUp" });
    expect(minute).toHaveValue("00");
    fireEvent.keyDown(hour, { key: "ArrowUp" });
    expect(hour).toHaveValue("00");
    fireEvent.keyDown(hour, { key: "ArrowDown" });
    expect(hour).toHaveValue("23");
  });

  test("no presets (#113): the time is the hour and minute only; off is 하루 시작 / 하루 끝", () => {
    open({ value: at(10, 25, 18), start: new Date(2026, 9, 23).getTime() });
    const time = () => document.querySelector(".dp-time");
    const startField = () => document.querySelector(".dp-fields .dp-fd");
    const endField = () => document.querySelectorAll(".dp-fields .dp-fd")[1];
    expect(time().querySelector(".dp-quick, .dp-chip")).toBeNull();
    for (const name of ["오전 9:00", "오후 12:00", "오후 6:00", "오후 9:00", "하루 끝", "하루 시작"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(within(time()).getAllByRole("button").map((b) => b.textContent)).toEqual(["12h", "24h", "오전", "오후"]);
    fireEvent.click(timeSwitch()); // the end's time off: 하루 끝
    expect(endField()).toHaveTextContent("끝10.25 (일)하루 끝");
    expect(time().querySelector(".dp-quick, .dp-chip")).toBeNull();
    fireEvent.click(startField());
    expect(startField()).toHaveTextContent("시작10.23 (금)하루 시작");
    expect(screen.getByText(/시간 없이 그날 시작\(오전 12:00\)부터예요/)).toBeInTheDocument();
    fireEvent.click(timeSwitch());
    expect(time().querySelector(".dp-quick, .dp-chip")).toBeNull();
    expect(startField()).toHaveTextContent("시작10.23 (금)오전 9:00");
  });

  test("12h | 24h by the time switch (#113): opens on 시각 형식, a choice is kept for the picker only", () => {
    const toggle = () => within(screen.getByRole("group", { name: "날짜 고르기 시간 형식" })).getAllByRole("button");
    const { unmount } = render(<DatePicker now={WED} value={at(10, 25, 14, 32)} timeFormat="12" anchor={{ x: 0, y: 0 }} />);
    expect(screen.getByRole("group", { name: "날짜 고르기 시간 형식" })).toHaveAttribute("data-tip", "날짜 고르기에서 쓸 시간 형식");
    expect(screen.getByRole("group", { name: "날짜 고르기 시간 형식" }).nextElementSibling).toBe(timeSwitch());
    expect(toggle().map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["12h", "true"], ["24h", "false"]]);
    fireEvent.click(toggle()[1]);
    // Only the picker's own pref is set; 시각 형식 (timeFormat) is not touched.
    expect(mockDispatch).toHaveBeenLastCalledWith({ type: "prefs/setPrefs", payload: { pickerTimeFormat: "24" } });
    unmount();
    // Kept: it wins over the format the caller gives (the app's 시각 형식).
    mockPrefs = { ...mockPrefs, pickerTimeFormat: "24" };
    render(<DatePicker now={WED} value={at(10, 25, 14, 32)} timeFormat="12" anchor={{ x: 0, y: 0 }} />);
    expect(toggle().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
    expect(screen.queryByRole("button", { name: "오전" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "시" })).toHaveValue("14");
    expect(summary()).toBe("10.25 (일) 14:32");
    fireEvent.click(timeSwitch());
    expect(screen.getByText(/23:59/, { selector: ".dp-note" })).toBeInTheDocument();
  });

  test("하루 끝 is the end of the day", () => {
    expect(parts(composeDue(new Date(2026, 9, 21), true, 1439))).toEqual([10, 21, 23, 59, 59]);
  });
});

describe("closing", () => {
  test("취소, × and Esc cancel without a change; only 정하기 applies", () => {
    const { onChange, onCancel } = open();
    fireEvent.click(document.querySelector('[data-day="2026-10-30"]'));
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(3);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("a press outside cancels", () => {
    const { onCancel } = open();
    fireEvent.mouseDown(document.body);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  test("no value starts on initialDay, else today", () => {
    const { onChange } = open({ initialDay: at(11, 3) });
    expect(summary()).toBe("11.03 (화) · 하루 끝까지");
    expect(screen.getByText("2026년 11월")).toBeInTheDocument();
    ok();
    expect(parts(onChange.mock.calls[0][0])).toEqual([11, 3, 23, 59, 59]);
  });

  test("12/24h and week start come from the prefs when not given", () => {
    mockPrefs = { weekStart: 1, timeFormat: "24" };
    open();
    expect(document.querySelector(".tp-mm-w").textContent).toBe("월");
    expect(screen.getByText(/시간 없이 그날 끝\(23:59\)까지예요/)).toBeInTheDocument();
  });
});

describe("unchanged values", () => {
  test("정하기 without a change gives back the original value (an old 23:59:59.999 stays equal)", () => {
    const old = new Date(2026, 9, 28, 23, 59, 59, 999).getTime();
    const { onChange } = open({ value: old });
    ok();
    expect(onChange).toHaveBeenCalledWith(old);
  });

  test("a Date value and a set time come back as the same ms; a change composes a new one", () => {
    const due = new Date(2026, 9, 28, 17, 30, 0, 0);
    const { onChange } = open({ value: due });
    ok();
    expect(onChange).toHaveBeenLastCalledWith(due.getTime());
    fireEvent.click(screen.getByRole("button", { name: "내일" }));
    ok();
    expect(parts(onChange.mock.calls[1][0])).toEqual([10, 22, 17, 30, 0]);
  });

  test("0 means no due: it starts on today with the time off", () => {
    open({ value: 0 });
    expect(summary()).toBe("10.21 (수) · 하루 끝까지");
  });
});

describe("periods (#109)", () => {
  const startField = () => document.querySelector(".dp-fields .dp-fd");
  const endField = () => document.querySelectorAll(".dp-fields .dp-fd")[1];
  const day = (key) => document.querySelector(`[data-day="${key}"]`);
  const title = () => document.querySelector(".dp-h span").textContent;

  test("without a start: an empty, dashed start and 끝 active; the title says 기한", () => {
    open({ value: at(10, 25, 18) });
    expect(startField()).toHaveClass("empty");
    expect(startField()).toHaveTextContent("시작없음눌러서 추가");
    expect(endField()).toHaveClass("on");
    expect(endField()).toHaveTextContent("끝10.25 (일)오후 6:00");
    expect(title()).toBe("기한 정하기");
  });

  test("a start day keeps 시작 active for its time (#113); the calendar shows the band; 정하기 gives both", () => {
    const { onChange } = open({ value: at(10, 25, 18) });
    fireEvent.click(startField());
    expect(startField()).toHaveClass("on");
    expect(startField()).toHaveTextContent("달력에서 골라요");
    expect(screen.getByText("시작 날을 고르면 시작 시간도 정할 수 있어요.")).toBeInTheDocument();
    fireEvent.click(day("2026-10-22"));
    expect(startField()).toHaveClass("on");
    expect(endField()).not.toHaveClass("on");
    expect(screen.getByText("시작 시간")).toBeInTheDocument();
    expect(day("2026-10-22")).toHaveClass("picked");
    // Another start day still moves only the start.
    fireEvent.click(day("2026-10-23"));
    expect(startField()).toHaveClass("on");
    fireEvent.click(day("2026-10-22"));
    fireEvent.click(endField());
    expect(endField()).toHaveClass("on");
    expect(title()).toBe("기간 정하기");
    expect(day("2026-10-22")).toHaveClass("rs");
    expect(day("2026-10-23")).toHaveClass("inr");
    expect(day("2026-10-25")).toHaveClass("re", "picked");
    expect(day("2026-10-25").querySelector(".band")).not.toBeNull();
    expect(summary()).toBe("10.22 (목) ~ 10.25 (일) 오후 6시");
    ok();
    expect(onChange).toHaveBeenCalledWith(at(10, 25, 18), at(10, 22, 0));
  });

  test("addStart opens on the empty start; the start's time switch is its own", () => {
    const { onChange } = open({ value: at(10, 25, 18), focus: "addStart" });
    expect(startField()).toHaveClass("empty", "on");
    fireEvent.click(screen.getByRole("button", { name: "오늘" }));
    expect(startField()).toHaveClass("on");
    expect(screen.getByText("시작 시간")).toBeInTheDocument();
    expect(screen.getByText(/시간 없이 그날 시작\(오전 12:00\)부터예요/)).toBeInTheDocument();
    fireEvent.click(timeSwitch());
    expect(startField()).toHaveTextContent("오전 9:00");
    fireEvent.click(screen.getByRole("button", { name: "오후" }));
    fireEvent.change(screen.getByRole("textbox", { name: "시" }), { target: { value: "2" } });
    expect(startField()).toHaveTextContent("오후 2:00");
    fireEvent.click(endField());
    expect(screen.getByText("끝 시간")).toBeInTheDocument();
    expect(timeSwitch()).toHaveAttribute("aria-checked", "true");
    ok();
    expect(onChange).toHaveBeenCalledWith(at(10, 25, 18), at(10, 21, 14));
  });

  test("a period opens with both fields; × takes the start out (start null)", () => {
    const { onChange } = open({ value: at(10, 25, 23, 59, 59), start: at(10, 22, 0) });
    expect(startField()).toHaveTextContent("시작10.22 (목)하루 시작");
    expect(endField()).toHaveTextContent("하루 끝");
    fireEvent.click(screen.getByRole("button", { name: "시작 빼기" }));
    expect(startField()).toHaveClass("empty");
    ok();
    expect(onChange).toHaveBeenCalledWith(at(10, 25, 23, 59, 59), null);
  });

  test("unchanged sides come back as they were; focus start opens the start", () => {
    const start = at(10, 22, 9, 30), due = new Date(2026, 9, 25, 23, 59, 59, 999).getTime();
    const { onChange } = open({ value: due, start, focus: "start" });
    expect(startField()).toHaveClass("on");
    ok();
    expect(onChange).toHaveBeenCalledWith(due, start);
  });

  test("the start must be before the end: a warning and 정하기 off", () => {
    const { onChange } = open({ value: at(10, 25, 9), start: at(10, 25, 8) });
    fireEvent.click(startField());
    fireEvent.change(screen.getByRole("textbox", { name: "시" }), { target: { value: "9" } });
    expect(screen.getByRole("alert")).toHaveTextContent("시작이 끝보다 늦어요");
    expect(screen.getByRole("button", { name: "정하기" })).toBeDisabled();
    ok();
    expect(onChange).not.toHaveBeenCalled();
    // A later start day moves the end along.
    fireEvent.click(day("2026-10-28"));
    expect(endField()).toHaveTextContent("10.28 (수)");
  });

  test("the text field reads a period, else a date for the active field, on Enter", () => {
    const { onChange } = open({ value: at(10, 25, 18) });
    const field = screen.getByRole("textbox", { name: "날짜 직접 입력" });
    fireEvent.change(field, { target: { value: "11/20~23" } });
    expect(document.querySelector(".dp-line")).toHaveTextContent("11.20 (금) ~ 11.23 (월)");
    expect(startField()).toHaveClass("empty"); // a preview only
    fireEvent.keyDown(field, { key: "Enter" });
    expect(startField()).toHaveTextContent("11.20 (금)");
    expect(endField()).toHaveTextContent("11.23 (월)하루 끝");
    expect(endField()).toHaveClass("on");
    fireEvent.change(field, { target: { value: "11/25" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(startField()).toHaveTextContent("11.20 (금)");
    expect(endField()).toHaveTextContent("11.25 (수)하루 끝");
    fireEvent.change(field, { target: { value: "내일부터 금요일까지" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(at(10, 23, 23, 59, 59), at(10, 22, 0));
  });

  test("text entered after choosing 시작 goes to 시작, even after a text for 끝", () => {
    const { onChange } = open({ value: at(10, 25, 18) });
    const field = screen.getByRole("textbox", { name: "날짜 직접 입력" });
    fireEvent.change(field, { target: { value: "10/30" } });
    fireEvent.click(startField());
    expect(field).toHaveValue("");
    expect(endField()).toHaveTextContent("10.25 (일)"); // 10/30 was never entered
    fireEvent.change(field, { target: { value: "10/26" } });
    expect(startField()).toHaveClass("on");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(startField()).toHaveClass("on");
    expect(startField()).toHaveTextContent("10.26 (월)");
    fireEvent.click(endField());
    fireEvent.change(field, { target: { value: "10/30" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(endField()).toHaveTextContent("10.30 (금)");
    ok();
    expect(onChange).toHaveBeenCalledWith(at(10, 30, 18), at(10, 26, 0));
  });
});

describe("numeric dates and a start at 0:00 (#111)", () => {
  const startField = () => document.querySelector(".dp-fields .dp-fd");
  const endField = () => document.querySelectorAll(".dp-fields .dp-fd")[1];
  const y = (year, m, d, h = 12, min = 0, s = 0) => new Date(year, m - 1, d, h, min, s).getTime();

  test("the fields follow the date setting; a period with another year has it on both sides", () => {
    open({ value: y(2028, 1, 2, 23, 59, 59), start: y(2027, 12, 30, 0) });
    expect(startField()).toHaveTextContent("시작27.12.30 (목)하루 시작");
    expect(endField()).toHaveTextContent("끝28.01.02 (일)하루 끝");
    expect(summary()).toBe("27.12.30 (목) ~ 28.01.02 (일)");
    // The two sides never break inside; the summary may wrap between them.
    expect(document.querySelectorAll(".dp-sum .nw")).toHaveLength(2);
  });

  test("this year: month and day only; four digits, a slash and no padding from the prefs", () => {
    open({ value: at(11, 5, 18), start: at(11, 3, 9) });
    expect(startField()).toHaveTextContent("11.03 (화)");
    expect(summary()).toBe("11.03 (화) 오전 9시 ~ 11.05 (목) 오후 6시");
    cleanup();
    mockPrefs = { weekStart: 0, timeFormat: "12", dateSep: "/", yearDigits: 4, datePad: false };
    open({ value: y(2027, 3, 5, 18), start: at(11, 3, 9) });
    expect(startField()).toHaveTextContent("2026/11/3 (화)");
    expect(endField()).toHaveTextContent("2027/3/5 (금)");
  });

  test("a due in another year has the year in the summary too (#113: the date setting)", () => {
    open({ value: y(2028, 3, 1, 23, 59, 59) });
    expect(endField()).toHaveTextContent("끝28.03.01 (수)하루 끝");
    expect(summary()).toBe("28.03.01 (수) · 하루 끝까지");
  });

  test("년 월 일 (#113): fields in full, the summary's end shortened unless 줄여 쓰기 is off", () => {
    mockPrefs = { weekStart: 0, timeFormat: "12", dateSep: "ymd" };
    open({ value: at(12, 9, 23, 59, 59), start: at(12, 7, 0) });
    expect(startField()).toHaveTextContent("시작12월 7일 (월)하루 시작");
    expect(endField()).toHaveTextContent("끝12월 9일 (수)하루 끝");
    expect(summary()).toBe("12월 7일 (월) ~ 9일 (수)");
    expect(within(document.querySelector(".dp-quick.days")).getByRole("button", { name: "오늘" })).toHaveAttribute("data-tip", "10월 21일 (수)");
    cleanup();
    open({ value: at(12, 3, 18), start: at(11, 30, 9) });
    expect(summary()).toBe("11월 30일 (월) 오전 9시 ~ 12월 3일 (목) 오후 6시");
    cleanup();
    open({ value: y(2028, 3, 3, 23, 59, 59), start: y(2028, 3, 1, 0) });
    expect(summary()).toBe("28년 3월 1일 (수) ~ 3일 (금)");
    cleanup();
    open({ value: y(2027, 1, 8, 23, 59, 59), start: at(12, 28, 0) }); // over a new year: in full
    expect(summary()).toBe("26년 12월 28일 (월) ~ 27년 1월 8일 (금)");
    cleanup();
    open({ value: at(11, 5, 23, 59, 59) });
    expect(summary()).toBe("11월 5일 (목) · 하루 끝까지");
    cleanup();
    mockPrefs = { ...mockPrefs, dateCompact: false, yearDigits: 4 };
    open({ value: at(12, 9, 23, 59, 59), start: at(12, 7, 0) });
    expect(summary()).toBe("12월 7일 (월) ~ 12월 9일 (수)");
    cleanup();
    open({ value: y(2028, 3, 3, 23, 59, 59), start: y(2028, 3, 1, 0) });
    expect(summary()).toBe("2028년 3월 1일 (수) ~ 2028년 3월 3일 (금)");
  });

  test("a chosen 00:00 start is stored at 00:00:00.001 and opens with its time on", () => {
    const { onChange } = open({ value: at(10, 25, 3), focus: "addStart" });
    fireEvent.click(screen.getByRole("button", { name: "오늘" }));
    fireEvent.click(timeSwitch());
    fireEvent.click(screen.getByRole("button", { name: "오후" }));
    fireEvent.click(screen.getByRole("button", { name: "오전" }));
    fireEvent.change(screen.getByRole("textbox", { name: "시" }), { target: { value: "12" } });
    fireEvent.change(screen.getByRole("textbox", { name: "분" }), { target: { value: "00" } });
    expect(startField()).toHaveTextContent("오전 12:00");
    ok();
    const start = onChange.mock.calls[0][1];
    expect(start).toBe(new Date(2026, 9, 21, 0, 0, 0, 1).getTime());
    cleanup();
    open({ value: at(10, 21, 3), start, focus: "start" });
    expect(startField()).toHaveTextContent("오전 12:00");
    expect(timeSwitch()).toHaveAttribute("aria-checked", "true");
  });

  test("direct input 0시~3시 keeps the 0:00 start a time; a date-only start stays .000", () => {
    const { onChange } = open({ value: at(10, 25, 18) });
    const field = screen.getByRole("textbox", { name: "날짜 직접 입력" });
    fireEvent.change(field, { target: { value: "0시~3시" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(startField()).toHaveTextContent("오전 12:00");
    fireEvent.keyDown(field, { key: "Enter" });
    const [due, start] = onChange.mock.calls[0];
    expect(due - start).toBe(3 * 3600000 - 1);
    expect(new Date(start).getMilliseconds()).toBe(1);
    expect(composeStart(new Date(2026, 9, 22), false, 0)).toBe(new Date(2026, 9, 22).getTime());
    expect(composeStart(new Date(2026, 9, 22), true, 0)).toBe(new Date(2026, 9, 22).getTime() + 1);
    expect(composeStart(new Date(2026, 9, 22), true, 90)).toBe(new Date(2026, 9, 22, 1, 30).getTime());
    expect(startFieldOf(new Date(2026, 9, 22).getTime() + 1)).toMatchObject({ on: true, minutes: 0 });
    expect(startFieldOf(new Date(2026, 9, 22).getTime())).toMatchObject({ on: false, minutes: 0 });
  });
});
