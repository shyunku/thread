import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Dialog from "./Dialog";

function Page({ children }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button>Logout</button>
      <button onClick={() => setOpen(true)}>열기</button>
      <button>취소하고 지우기</button>
      {open && <Dialog title="게시할까요?" onClose={() => setOpen(false)}>{children}</Dialog>}
    </>
  );
}
const button = (name) => screen.getByRole("button", { name });
const tabs = (count, options) => Array.from({ length: count }, () => {
  userEvent.tab(options);
  return document.activeElement.textContent || document.activeElement.tagName;
});

test("Tab stays inside, both ways, and skips what is switched off", () => {
  render(<Page><input autoFocus /><button>취소</button><button disabled>게시</button></Page>);
  userEvent.click(button("열기"));
  expect(screen.getByRole("textbox")).toHaveFocus();
  expect(tabs(3)).toEqual(["취소", "INPUT", "취소"]);
  expect(tabs(3, { shift: true })).toEqual(["INPUT", "취소", "INPUT"]);
  // A click next to the window takes the focus away; the next Tab brings it back.
  act(() => document.activeElement.blur());
  expect(tabs(1)).toEqual(["INPUT"]);
});

test("without an input the window has the focus, and closing gives it back", () => {
  render(<Page><button>취소</button><button>게시</button></Page>);
  act(() => userEvent.click(button("열기")));
  expect(screen.getByRole("dialog")).toHaveFocus();
  expect(tabs(1, { shift: true })).toEqual(["게시"]);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("열기")).toHaveFocus();
});
