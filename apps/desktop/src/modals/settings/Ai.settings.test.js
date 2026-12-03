import { act, fireEvent, render, screen, within } from "@testing-library/react";
import QRCode from "qrcode";
import IpcSender from "../../utils/IpcSender";
import { readQrImage } from "../../utils/pairingQrImage";
import { resetAiStore } from "../../components/ai/aiStore";
import SettingAi from "./Ai.settings";

jest.mock("qrcode", () => ({ toDataURL: jest.fn(async () => "data:image/png;base64,QR") }));
jest.mock("../../utils/pairingQrImage", () => ({ readQrImage: jest.fn() }));

// 설정 > AI (#114.5): company, model (list + 직접 입력), the key (hint only), its check, 추가 전에
// 확인, and the QR dialogs. IpcSender.ai is a stand-in for main.
const CATALOG = { openai: ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.2-astra"], anthropic: ["claude-haiku-5-5", "claude-sonnet-5-5"], google: ["gemini-3.5-flash-lite"] };
let state, calls, checkAnswer;
const view = () => JSON.parse(JSON.stringify({ ...state, catalog: CATALOG, locked: false }));
const saved = IpcSender.ai;
beforeEach(() => {
  resetAiStore();
  QRCode.toDataURL.mockResolvedValue("data:image/png;base64,QR");
  calls = [];
  checkAnswer = "bad";
  state = {
    provider: "openai", models: { openai: "gpt-6-luna", anthropic: "claude-haiku-5-5", google: "gemini-3.5-flash-lite" }, confirm: true, noticeSeen: true,
    keys: { openai: { hasKey: true, hint: "sk-proj-••••••••••••••••••••7Qx2", check: "ok" }, anthropic: { hasKey: false, hint: "", check: null }, google: { hasKey: false, hint: "", check: null } },
  };
  IpcSender.ai = {
    settings: (cb) => cb({ success: true, data: view() }),
    setSettings: (patch, cb) => { calls.push(["set", patch]); if (patch.provider) state.provider = patch.provider; if (patch.models) Object.assign(state.models, patch.models); if ("confirm" in patch) state.confirm = patch.confirm; cb({ success: true, data: view() }); },
    setKey: (provider, key, cb) => { calls.push(["key", provider, key]); state.keys[provider] = { hasKey: true, hint: "sk-ant-api03-••••••••••••••••••••abcd", check: null }; cb({ success: true, data: view() }); },
    checkKey: (provider, cb) => { calls.push(["check", provider]); state.keys[provider].check = checkAnswer; setTimeout(() => cb({ success: true, data: view() }), 40); },
    transfer: (action, input, cb) => {
      calls.push(["transfer", action, input]);
      if (action === "create") cb({ success: true, data: { qr: "thread-ai:v1:abc", expiresAt: Date.now() + 600000, provider: "openai", model: "gpt-6-luna" } });
      else if (input.qr === "thread-ai:v1:other") cb({ success: false, data: { code: "AI_QR_OTHER_ACCOUNT" } });
      else cb({ success: true, data: { ...view(), imported: { provider: "openai", model: "gpt-6.2-sol" } } });
    },
  };
});
afterEach(() => { IpcSender.ai = saved; });
async function page() {
  const utils = render(<SettingAi />);
  await act(async () => {});
  return utils;
}

test("the page: company, the model list with the fast one tagged, a typed model, 추가 전에 확인 and the privacy line", async () => {
  await page();
  expect(screen.getByRole("heading", { name: "AI" })).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "GPT" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByText("OpenAI에서 받은 키 · 이 PC의 이 계정에만 암호화해서 둬요")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "모델 gpt-6-luna" }));
  const menu = screen.getByRole("menu", { name: "모델" });
  const items = within(menu).getAllByRole("menuitemradio");
  expect(items.map((i) => i.textContent)).toEqual(["gpt-6-luna빠르고 싸요", "gpt-6.2-sol", "gpt-6.2-astra"]);
  await act(async () => { fireEvent.click(items[1]); });
  expect(calls).toContainEqual(["set", { models: { openai: "gpt-6.2-sol" } }]);
  fireEvent.click(screen.getByRole("button", { name: "모델 gpt-6.2-sol" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "직접 입력…" }));
  const typed = screen.getByRole("textbox", { name: "모델 이름" });
  expect(screen.getByText(/OpenAI의 모델 이름을 그대로 적어요/)).toBeInTheDocument();
  fireEvent.change(typed, { target: { value: "gpt-6.3-preview" } });
  await act(async () => { fireEvent.keyDown(typed, { key: "Enter" }); });
  expect(calls).toContainEqual(["set", { models: { openai: "gpt-6.3-preview" } }]);
  fireEvent.click(screen.getByRole("button", { name: "목록에서 고르기" }));
  expect(screen.getByRole("button", { name: "모델 gpt-6.3-preview" })).toBeInTheDocument();
  // 추가 전에 확인
  expect(screen.getByText("AI가 정리한 할 일을 추가하기 전에 한 번 보여 줘요")).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole("switch", { name: "추가 전에 확인" })); });
  expect(screen.getByText("꺼져 있어요 · 바로 추가하고 되돌리기 알림을 띄워요")).toBeInTheDocument();
  expect(screen.getByText(/이 PC에서 바로/).textContent).toContain("OpenAI로 보내요");
  // Another company: its own model and key line.
  await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "Claude" })); });
  expect(screen.getByRole("button", { name: "모델 claude-haiku-5-5" })).toBeInTheDocument();
  expect(screen.getByText("Anthropic에서 받은 키 · 이 PC의 이 계정에만 암호화해서 둬요")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "QR 보여 주기" })).toBeDisabled();
});

test("the key: only its hint is shown; a new one is kept and checked (확인하는 중, then the result)", async () => {
  await page();
  const field = screen.getByRole("textbox", { name: "OpenAI API 키" });
  expect(field).toHaveValue("sk-proj-••••••••••••••••••••7Qx2");
  expect(screen.getByText("확인됨")).toBeInTheDocument();
  fireEvent.focus(field);
  expect(field).toHaveValue("");
  fireEvent.change(field, { target: { value: "sk-ant-api03-NEWKEY000000000000abcd" } });
  expect(field).toHaveAttribute("type", "password");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "확인" })); });
  expect(calls.slice(-2)).toEqual([["key", "openai", "sk-ant-api03-NEWKEY000000000000abcd"], ["check", "openai"]]);
  expect(screen.getByText("확인하는 중")).toBeInTheDocument();
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  expect(screen.getByText("올바르지 않아요")).toBeInTheDocument();
  // Checking again with the kept key.
  checkAnswer = "ok";
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "확인" })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  expect(calls.at(-1)).toEqual(["check", "openai"]);
  expect(screen.getByText("확인됨")).toBeInTheDocument();
});

test("QR: shown with company, model and expiry; loaded from an image, another account's says so", async () => {
  await page();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "QR 보여 주기" })); });
  let dialog = screen.getByRole("dialog", { name: "QR로 AI 키 옮기기" });
  expect(QRCode.toDataURL).toHaveBeenCalledWith("thread-ai:v1:abc", expect.any(Object));
  expect(within(dialog).getByRole("img", { name: "AI 키를 옮기는 QR" })).toHaveAttribute("src", "data:image/png;base64,QR");
  expect(dialog).toHaveTextContent("GPT · gpt-6-luna · 10분 뒤 만료");
  expect(dialog).toHaveTextContent("같은 계정으로 로그인한 기기만 풀 수 있게 암호화했어요.");
  fireEvent.click(dialog.querySelector(".step-dialog__foot .settings-button"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "QR 불러오기" })); });
  dialog = screen.getByRole("dialog", { name: "QR로 AI 키 불러오기" });
  expect(dialog).toHaveTextContent("방금 캡처했다면 Ctrl V");
  const file = new File(["x"], "qr.png", { type: "image/png" });
  readQrImage.mockResolvedValueOnce("thread-ai:v1:other");
  await act(async () => { fireEvent.change(dialog.querySelector("input[type=file]"), { target: { files: [file] } }); });
  expect(dialog).toHaveTextContent("다른 계정의 QR이에요.");
  // Ctrl V with a captured image.
  readQrImage.mockResolvedValueOnce("thread-ai:v1:good");
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  paste.clipboardData = { items: [{ kind: "file", type: "image/png", getAsFile: () => file }] };
  checkAnswer = "ok";
  await act(async () => { window.dispatchEvent(paste); });
  expect(calls).toContainEqual(["transfer", "open", { qr: "thread-ai:v1:good" }]);
  dialog = screen.getByRole("dialog", { name: "QR로 AI 키 불러오기" });
  expect(dialog).toHaveTextContent("✓ AI 키를 불러왔어요.");
  expect(dialog).toHaveTextContent("GPT · gpt-6.2-sol · 이 PC의 이 계정에만 암호화해서 둬요.");
  // The imported key's check answers (40 ms) here, not in the next test.
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
});

// #114.5 review: Enter in the key field while it checks does not ask again.
test("Enter in the key field while 확인하는 중 does not check the key again", async () => {
  let answer;
  IpcSender.ai.checkKey = (provider, cb) => { calls.push(["check", provider]); state.keys[provider].check = "bad"; answer = () => cb({ success: true, data: view() }); };
  await page();
  const field = screen.getByRole("textbox", { name: "OpenAI API 키" });
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "sk-proj-NEWKEY000000000000abcd" } });
  await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
  expect(screen.getByText("확인하는 중")).toBeInTheDocument();
  await act(async () => {
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "Enter" });
  });
  expect(calls.filter((c) => c[0] === "check")).toHaveLength(1);
  await act(async () => { answer(); });
  expect(screen.getByText("올바르지 않아요")).toBeInTheDocument();
  expect(calls.filter((c) => c[0] === "check")).toHaveLength(1);
});

// #114.5 review: the view belongs to the account; opening the settings again shows the current one.
test("the page loads the view again each time the settings window opens", async () => {
  const host = document.createElement("div");
  host.className = "modal active";
  document.body.appendChild(host);
  render(<SettingAi />, { container: host });
  await act(async () => {});
  expect(screen.getByRole("radio", { name: "GPT" })).toHaveAttribute("aria-checked", "true");
  await act(async () => { host.className = "modal"; });
  // Another account signed in while it was closed.
  state.provider = "anthropic";
  await act(async () => { host.className = "modal active"; });
  expect(screen.getByRole("radio", { name: "Claude" })).toHaveAttribute("aria-checked", "true");
});
