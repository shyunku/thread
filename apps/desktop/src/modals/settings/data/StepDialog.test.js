import { fireEvent, render, screen } from "@testing-library/react";
import ConfirmDialog from "../../../molecules/pickers/ConfirmDialog";
import StepDialog from "./StepDialog";

// Esc belongs to what is on top (#117.3): a question asked over a step dialog closes alone.
test("Esc closes a question over the dialog first, then the dialog", () => {
  const onClose = jest.fn(), onCancel = jest.fn();
  const dialog = <StepDialog title="단계" onClose={onClose}><button type="button">안</button></StepDialog>;
  const { rerender } = render(<>{dialog}<ConfirmDialog title="본인 확인" body="확인이 필요해요." choices={[{ id: "ok", label: "확인" }]} onChoose={() => {}} onCancel={onCancel} /></>);
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
  rerender(<>{dialog}</>);
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});
test("the × can say what it does here", () => {
  render(<StepDialog title="요청" closeLabel="나중에" onClose={() => {}} />);
  expect(screen.getByRole("button", { name: "나중에" })).toBeInTheDocument();
});
