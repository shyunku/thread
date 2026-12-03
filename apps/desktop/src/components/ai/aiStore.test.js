import { act, render, screen } from "@testing-library/react";
import IpcSender from "utils/IpcSender";
import { aiView, loadAiSettings, resetAiStore, saveAiSettings, useAiSettings } from "./aiStore";

// The AI settings view (#114.5 review): it belongs to the account, so a reset (another account,
// the lock) drops answers to requests sent before it and the screens showing it load it again.
const saved = IpcSender.ai;
afterEach(() => {
  IpcSender.ai = saved;
  resetAiStore();
});

function Probe() {
  const view = useAiSettings();
  return <span>{view.loaded ? view.provider : "loading"}</span>;
}

test("an answer for the account before a reset is dropped; a shown view loads again", async () => {
  const answers = [];
  IpcSender.ai = { settings: jest.fn((callback) => answers.push(callback)) };
  resetAiStore();
  render(<Probe />);
  expect(IpcSender.ai.settings).toHaveBeenCalledTimes(1);
  // Another account before the first answer: it asks again, and the late answer is not shown.
  act(() => resetAiStore());
  expect(IpcSender.ai.settings).toHaveBeenCalledTimes(2);
  await act(async () => { answers[0]({ success: true, data: { provider: "anthropic" } }); });
  expect(screen.getByText("loading")).toBeInTheDocument();
  await act(async () => { answers[1]({ success: true, data: { provider: "google" } }); });
  expect(screen.getByText("google")).toBeInTheDocument();
  // A loaded view loads again after a reset too.
  act(() => resetAiStore());
  expect(screen.getByText("loading")).toBeInTheDocument();
  expect(IpcSender.ai.settings).toHaveBeenCalledTimes(3);
  await act(async () => { answers[2]({ success: true, data: { provider: "openai" } }); });
  expect(screen.getByText("openai")).toBeInTheDocument();
});

test("a save answered after a reset does not bring the account before's view back", async () => {
  let answer;
  IpcSender.ai = {
    settings: (callback) => callback({ success: true, data: { provider: "openai" } }),
    setSettings: jest.fn((patch, callback) => { answer = callback; }),
  };
  resetAiStore();
  await loadAiSettings();
  const saving = saveAiSettings({ confirm: false });
  expect(aiView().confirm).toBe(false); // shown at once
  resetAiStore();
  answer({ success: true, data: { provider: "openai", confirm: false } });
  await saving;
  expect(aiView().loaded).toBe(false);
});
