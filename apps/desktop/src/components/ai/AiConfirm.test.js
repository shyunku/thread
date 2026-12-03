import { configureStore } from "@reduxjs/toolkit";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Provider } from "react-redux";
import prefsReducer from "store/prefsSlice";
import { openPopupCount } from "molecules/pickers";
import { SETTINGS_PAGE_EVENT } from "../photo/photoStore";
import AiConfirm from "./AiConfirm";

// The AI add-confirm window (#114.5) on its own: the backdrop with a picker open, 설정 > 사진, the
// rows' checkbox beside their open button, and the edits going back to the caller.
const draft = (key, title, extra = {}) => ({
  key, on: true, title, due: null, start: null, repeat: null, categoryIds: [], important: false, memo: "", subtasks: [], ...extra,
});
const ONE = [draft("k1", "치과")];
const TWO = [draft("k1", "견적서 보내기"), draft("k2", "디자인 리뷰 자료")];

function show(props) {
  return render(
    <Provider store={configureStore({ reducer: { prefs: prefsReducer } })}>
      <AiConfirm drafts={ONE} onAdd={() => {}} onCancel={() => {}} {...props} />
    </Provider>,
  );
}

test("a press on the backdrop with a picker open closes only the picker; the next one cancels", () => {
  const onCancel = jest.fn();
  show({ onCancel });
  const dialog = screen.getByRole("dialog", { name: "이렇게 추가할까요?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "반복 정하기" }));
  expect(openPopupCount()).toBe(2); // the window and the repeat picker
  const scrim = document.querySelector(".aic-scrim");
  fireEvent.mouseDown(scrim);
  expect(onCancel).not.toHaveBeenCalled();
  expect(openPopupCount()).toBe(1);
  expect(screen.getByRole("dialog", { name: "이렇게 추가할까요?" })).toBeInTheDocument();
  fireEvent.mouseDown(scrim);
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test("설정 > 사진: the window closes before the settings open (they would open under it)", () => {
  const order = [];
  const onCancel = jest.fn(() => order.push("cancel"));
  const onSettings = (event) => order.push(`settings:${event.detail.page}`);
  window.addEventListener(SETTINGS_PAGE_EVENT, onSettings);
  const { unmount } = show({ photos: ["a".repeat(32)], onCancel });
  fireEvent.click(screen.getByRole("button", { name: "설정 > 사진" }));
  expect(order).toEqual(["cancel", "settings:PHOTO"]);
  unmount();
  // With the caller's own handler (the quick add keeps the note and closes it), only that runs.
  const onPhotoSettings = jest.fn();
  order.length = 0;
  show({ photos: ["a".repeat(32)], onCancel, onPhotoSettings });
  fireEvent.click(screen.getByRole("button", { name: "설정 > 사진" }));
  expect(onPhotoSettings).toHaveBeenCalledTimes(1);
  expect(order).toEqual([]);
  window.removeEventListener(SETTINGS_PAGE_EVENT, onSettings);
});

test("a collapsed row: its checkbox and its open button sit side by side, not one inside the other", () => {
  show({ drafts: TWO });
  const dialog = screen.getByRole("dialog", { name: "할 일 2개를 찾았어요" });
  const check = within(dialog).getByRole("checkbox", { name: "이 할 일 빼기: 견적서 보내기" });
  const open = within(dialog).getByRole("button", { name: "고치기: 견적서 보내기" });
  expect(open.contains(check)).toBe(false);
  expect(check.contains(open)).toBe(false);
  expect(check.parentElement).toBe(open.parentElement);
  expect(open.parentElement.closest("[role=button], button")).toBeNull();
  // The checkbox only takes it out; the button opens its editor.
  fireEvent.click(check);
  expect(within(dialog).getByRole("checkbox", { name: "다시 넣기: 견적서 보내기" })).toHaveAttribute("aria-checked", "false");
  expect(within(dialog).queryByRole("textbox", { name: "할 일 이름" })).toBeNull();
  fireEvent.click(open);
  expect(within(dialog).getByRole("textbox", { name: "할 일 이름" })).toHaveValue("견적서 보내기");
});

test("every edit goes back to the caller (a window drawn again opens with it)", () => {
  const onChange = jest.fn();
  show({ onChange });
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox", { name: "할 일 이름" }), { target: { value: "치과 검진" } });
  expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ key: "k1", title: "치과 검진" })]);
});

test("the backdrop keeps the title bar search out (Ctrl K)", () => {
  show();
  expect(document.querySelector(".aic-scrim")).toHaveAttribute("data-blocks-search");
});
