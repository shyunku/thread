import { useEffect, useSyncExternalStore } from "react";
import IpcSender from "utils/IpcSender";
import { openSettingsPage } from "../photo/photoStore";

// The quick add's AI mode in the renderer (#114.5): requests to main (IpcSender.ai), the settings
// view shared by the quick add, the confirm window and 설정 > AI, and the failure texts. The API
// keys never come here: the view has per company { hasKey, hint, check }.

// An IpcSender.ai request as a promise: the reply's data, or Error(code). Without the AI bridge
// (tests, previews without AI) it fails with AI_BRIDGE_UNAVAILABLE.
export function aiCall(name, ...args) {
  return new Promise((resolve, reject) => {
    const fn = IpcSender.ai?.[name];
    if (typeof fn !== "function") return reject(Error("AI_BRIDGE_UNAVAILABLE"));
    try {
      fn(...args, (reply = {}) => {
        if (reply.success) resolve(reply.data);
        else reject(Error(reply.data?.code || "AI_FAILED"));
      });
    } catch {
      reject(Error("AI_BRIDGE_UNAVAILABLE"));
    }
  });
}

/* ------------------------------ Settings view ------------------------------ */
export const PROVIDERS = ["openai", "anthropic", "google"];
export const PROVIDER_NAMES = {
  openai: { name: "GPT", corp: "OpenAI" },
  anthropic: { name: "Claude", corp: "Anthropic" },
  google: { name: "Gemini", corp: "Google" },
};
// What the screens show before main answers (and in tests): the confirm window on, no key.
export const EMPTY_VIEW = Object.freeze({
  provider: "openai", models: {}, confirm: true, noticeSeen: false, attachPhotos: false, catalog: {}, names: PROVIDER_NAMES,
  keys: {}, locked: false, loaded: false,
});
let view = EMPTY_VIEW;
let loading = null;
// Bumped by resetAiStore: an answer to a request sent before it (the account before) is dropped.
let generation = 0;
const listeners = new Set();
const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export function setAiView(next) {
  if (!next || typeof next !== "object") return;
  view = { ...EMPTY_VIEW, ...next, loaded: true };
  listeners.forEach((fn) => fn());
}
export const aiView = () => view;
// Back to "not loaded" (tests; another account, the lock closed): the screens showing it load it
// again.
export function resetAiStore() {
  generation += 1;
  const was = view;
  view = EMPTY_VIEW;
  loading = null;
  listeners.forEach((fn) => fn());
  // Shown but already unloaded (a load the reset dropped): no render reloads it, so it loads here.
  if (listeners.size && was === EMPTY_VIEW) void loadAiSettings();
}
// Asks main for the view (one request at a time); resolves with the view either way.
export function loadAiSettings() {
  if (!loading) {
    const gen = generation;
    const request = aiCall("settings").then((data) => { if (gen === generation) setAiView(data); return view; }, () => view).finally(() => {
      if (loading === request) loading = null;
    });
    loading = request;
  }
  return loading;
}
// The view, loaded when a screen shows it unloaded (the first time, after a reset) and kept current
// by every answer that carries it.
export function useAiSettings() {
  const current = useSyncExternalStore(subscribe, aiView);
  const loaded = current.loaded;
  useEffect(() => {
    if (!loaded) void loadAiSettings();
  }, [loaded]);
  return current;
}
// patch: { provider?, models?, confirm?, noticeSeen? }. Shown at once; main's answer follows.
export function saveAiSettings(patch) {
  const before = view;
  const gen = generation;
  setAiView({ ...view, ...patch, models: { ...view.models, ...(patch.models ?? {}) } });
  return aiCall("setSettings", patch).then((data) => { if (gen === generation) setAiView(data); return data; }, (error) => {
    if (gen === generation) setAiView(before);
    throw error;
  });
}

// "GPT", "OpenAI" and the model for a view.
export const providerOf = (v = view) => (PROVIDERS.includes(v.provider) ? v.provider : "openai");
export const nameOf = (v = view) => PROVIDER_NAMES[providerOf(v)];
export const modelOf = (v = view) => v.models?.[providerOf(v)] ?? "";
// "GPT · gpt-6-luna" (the confirm window's corner, the QR).
export const sourceText = (v = view) => [nameOf(v).name, modelOf(v)].filter(Boolean).join(" · ");

// "설정 > AI": the settings open on the AI page.
export const openAiSettings = () => openSettingsPage("AI");

/* ------------------------------ Failures ------------------------------ */
// The red tooltip above the field: one short line, and a link to 설정 > AI where that fixes it.
const FAILURES = {
  AI_NO_TASK: { text: "할 일로 볼 내용이 없어요" },
  AI_KEY_INVALID: { text: "API 키가 올바르지 않아요", settings: true },
  AI_KEY_MISSING: { text: "API 키를 먼저 넣어 주세요", settings: true },
  AI_FORBIDDEN: { text: "이 키로는 이 모델을 쓸 수 없어요", settings: true },
  AI_MODEL_NOT_FOUND: { text: "모델을 찾지 못했어요", settings: true },
  AI_QUOTA: { text: "AI 사용 한도를 다 썼어요 · 결제나 한도를 확인해 주세요" },
  AI_RATE_LIMIT: { text: "요청이 많아 잠시 막혔어요 · 조금 뒤에 다시 해 주세요" },
  AI_NETWORK: { text: "AI 회사에 연결하지 못했어요 · 인터넷을 확인해 주세요" },
  AI_TIMEOUT: { text: "답이 너무 늦어서 멈췄어요 · 다시 해 주세요" },
  AI_UNAVAILABLE: { text: "AI 회사 서버가 바빠요 · 조금 뒤에 다시 해 주세요" },
  AI_REFUSED: { text: "AI가 이 내용은 정리하지 않았어요" },
  AI_BAD_RESPONSE: { text: "AI 답을 읽지 못했어요 · 다시 해 주세요" },
  AI_BAD_REQUEST: { text: "AI가 요청을 받지 않았어요 · 모델을 바꿔 보세요", settings: true },
  AI_TOO_LARGE: { text: "사진이 너무 커서 보내지 못했어요" },
  VAULT_LOCKED: { text: "보관함이 잠겨 있어요" },
};
export function aiFailure(code) {
  return FAILURES[code] ?? { text: "AI로 정리하지 못했어요 · 다시 해 주세요" };
}

// 설정 > AI and the QR dialogs.
const SETTINGS_ERRORS = {
  AI_KEY_FORMAT: "API 키 모양이 아니에요. 받은 키를 그대로 붙여 넣어 주세요.",
  AI_KEY_MISSING: "먼저 API 키를 넣어 주세요.",
  AI_NETWORK: "AI 회사에 연결하지 못했어요. 인터넷을 확인해 주세요.",
  AI_TIMEOUT: "답이 너무 늦어서 멈췄어요. 다시 해 주세요.",
  AI_RATE_LIMIT: "요청이 많아 잠시 막혔어요. 조금 뒤에 다시 확인해 주세요.",
  AI_UNAVAILABLE: "AI 회사 서버가 바빠요. 조금 뒤에 다시 확인해 주세요.",
  AI_QR_OTHER_ACCOUNT: "다른 계정의 QR이에요. 같은 계정으로 로그인한 기기의 QR만 불러올 수 있어요.",
  AI_QR_EXPIRED: "만료된 QR이에요. 쓰던 기기에서 QR을 다시 보여 주세요.",
  AI_QR_DAMAGED: "QR을 읽지 못했어요. 쓰던 기기의 설정 > AI에서 보여 준 QR을 캡처해 주세요.",
  AI_QR_KEY_REFRESH: "이 기기가 아직 최신 키를 받지 못했어요. 동기화한 뒤 다시 불러와 주세요.",
  AI_QR_UNAVAILABLE: "이 기기에서는 QR을 만들거나 열 수 없어요. 동기화한 뒤 다시 해 주세요.",
  AI_QR_NOT_FOUND: "이미지에서 QR을 찾지 못했어요. QR이 잘 보이게 캡처해 주세요.",
  AI_QR_IMAGE: "이 이미지는 열 수 없어요. PNG나 JPG로 캡처한 이미지를 골라 주세요.",
  KEYSTORE_UNAVAILABLE: "이 PC에서 키를 암호화할 수 없어요.",
  VAULT_LOCKED: "보관함이 잠겨 있어요.",
};
export const aiSettingsError = (code, fallback = "처리하지 못했어요. 다시 해 주세요.") => SETTINGS_ERRORS[code] ?? fallback;
