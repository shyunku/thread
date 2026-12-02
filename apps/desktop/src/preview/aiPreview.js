// Development-only stand-in for IpcSender.ai in #/__app-preview (#114.5): synthetic answers, no
// network and no keys, so every AI state can be looked at and captured. The answers follow
// docs/designs/pc-2.7.0-ai-photo-mock.html (its today: 2026-12-02 14:30; photos=1 has its
// categories: work 업무, home 개인, …).
// Params: aiseen=0 (the first-time notice shows), aikey=bad|none (the key fails / is missing),
// aiwait=1 (it keeps reading until Esc), confirm=0 (추가 전에 확인 off), aiattach=1 (AI가 읽은
// 사진도 붙이기 on), aifail=<code> (any AI_* failure).
// Text answers: "ㅋㅋ", "날씨" or a note without Korean words → 할 일로 볼 내용이 없어요; "다음 주 할
// 일" or a list of three or more → the mock's four tasks; the mock's dentist note → one task;
// anything else → one task named after the note.
const CATALOG = {
  openai: ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.2-astra"],
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
  google: ["gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-4-carbon"],
};
const NAMES = { openai: { name: "GPT", corp: "OpenAI" }, anthropic: { name: "Claude", corp: "Anthropic" }, google: { name: "Gemini", corp: "Google" } };
const HINT = { openai: "sk-proj-••••••••••••••••••••7Qx2", anthropic: "sk-ant-api03-••••••••••••••••••••a91F", google: "AIza••••••••••••••••••••3kQ" };
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// A day `n` days from today (the mock's next Monday is today + 5 on its Wednesday).
const dayFrom = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return ymd(d); };
// The next week's weekday (1 = Monday … 5 = Friday), as "다음 주 월요일".
const nextWeek = (weekday) => { const d = new Date(); const toMonday = ((8 - d.getDay()) % 7) || 7; return dayFrom(toMonday + weekday - 1); };
const task = (title, extra = {}) => ({ title, due: null, start: null, repeat: null, categoryIds: [], important: false, memo: "", subtasks: [], ...extra });

function answerFor(text, photoCount) {
  const note = text.trim();
  if (!photoCount && (!/[가-힣]{2,}/.test(note) || /ㅋㅋ|ㅎㅎ|날씨/.test(note))) return { code: "AI_NO_TASK" };
  if (/다음 주 할 일/.test(note) || note.split(/[,\n]/).length >= 4) {
    return { tasks: [
      task("견적서 보내기", { due: { date: nextWeek(1), time: null }, categoryIds: ["work"] }),
      task("디자인 리뷰 자료 준비", { due: { date: nextWeek(3), time: null }, categoryIds: ["work"], subtasks: ["시안 캡처", "피드백 정리"] }),
      task("고객사 미팅", { due: { date: nextWeek(4), time: "10:00" }, categoryIds: ["work"], memo: "3층 B 회의실" }),
      task("회식 장소 예약", { due: { date: nextWeek(5), time: "12:00" }, categoryIds: ["work"], important: true }),
    ] };
  }
  if (/치과/.test(note) || (!note && photoCount)) {
    return { tasks: [task("치과 정기 검진", { due: { date: nextWeek(2), time: "15:00" }, categoryIds: ["home"], memo: "보험증 챙기기" })] };
  }
  return { tasks: [task(Array.from(note).slice(0, 40).join(""))] };
}

export function installAiPreviewIpc(IpcSender, params = new URLSearchParams()) {
  const answer = (callback, data, ms = 20) => setTimeout(() => callback?.({ success: true, data }), ms);
  const refuse = (callback, code, ms = 20) => setTimeout(() => callback?.({ success: false, data: { code } }), ms);
  const keyMode = params.get("aikey");
  const state = {
    provider: "openai",
    models: Object.fromEntries(Object.entries(CATALOG).map(([p, list]) => [p, list[0]])),
    confirm: params.get("confirm") !== "0",
    noticeSeen: params.get("aiseen") !== "0",
    attachPhotos: params.get("aiattach") === "1",
    keys: Object.fromEntries(Object.keys(CATALOG).map((p) => [p, p === "openai" && keyMode !== "none"
      ? { hasKey: true, hint: HINT[p], check: keyMode === "bad" ? "bad" : "ok" } : { hasKey: false, hint: "", check: null }])),
  };
  const view = () => ({ ...state, models: { ...state.models }, keys: JSON.parse(JSON.stringify(state.keys)), catalog: CATALOG, names: NAMES, locked: false });
  const pending = new Map(); // requestId → timer / callback
  IpcSender.ai = {
    settings: (callback) => answer(callback, view()),
    setSettings: (patch, callback) => {
      if (patch.provider) state.provider = patch.provider;
      if (patch.models) Object.assign(state.models, patch.models);
      if ("confirm" in patch) state.confirm = patch.confirm;
      if ("noticeSeen" in patch) state.noticeSeen = patch.noticeSeen;
      answer(callback, view());
    },
    setKey: (provider, key, callback) => {
      const text = String(key ?? "").trim();
      if (text && !/^[\x21-\x7e]{16,512}$/.test(text)) return refuse(callback, "AI_KEY_FORMAT");
      state.keys[provider] = text ? { hasKey: true, hint: `${/^(sk-proj-|sk-ant-[a-z]+\d*-|sk-|AIza)/.exec(text)?.[1] ?? ""}${"•".repeat(20)}${text.slice(-4)}`, check: null } : { hasKey: false, hint: "", check: null };
      answer(callback, view());
    },
    checkKey: (provider, callback) => {
      if (!state.keys[provider]?.hasKey) return refuse(callback, "AI_KEY_MISSING");
      state.keys[provider].check = keyMode === "bad" ? "bad" : "ok";
      answer(callback, view(), 900);
    },
    extract: (input, requestId, callback) => {
      if (keyMode === "none") return refuse(callback, "AI_KEY_MISSING", 600);
      const result = params.get("aifail") ? { code: params.get("aifail") } : keyMode === "bad" ? { code: "AI_KEY_INVALID" } : answerFor(input?.text ?? "", input?.stageIds?.length ?? 0);
      if (params.get("aiwait") === "1") { pending.set(requestId, { callback }); return; }
      const timer = setTimeout(() => {
        pending.delete(requestId);
        if (result.code) {
          if (result.code === "AI_KEY_INVALID") state.keys[state.provider].check = "bad";
          callback?.({ success: false, data: { code: result.code } });
        } else callback?.({ success: true, data: { tasks: result.tasks, provider: state.provider, model: state.models[state.provider] } });
      }, 1200);
      pending.set(requestId, { timer, callback });
    },
    cancel: (requestId, callback) => {
      const run = pending.get(requestId);
      if (run) {
        clearTimeout(run.timer);
        pending.delete(requestId);
        run.callback?.({ success: false, data: { code: "AI_CANCELLED" } });
      }
      answer(callback, !!run);
    },
    transfer: (action, input, callback) => {
      if (action === "create") {
        if (!state.keys[state.provider]?.hasKey) return refuse(callback, "AI_KEY_MISSING");
        let body = "";
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        for (let i = 0; i < 355; i++) body += alphabet[(i * 7919 + 13) % alphabet.length];
        return answer(callback, { qr: `thread-ai:v1:${body}`, expiresAt: Date.now() + 600000, provider: state.provider, model: state.models[state.provider] }, 150);
      }
      if (action === "open") {
        if (!String(input?.qr ?? "").startsWith("thread-ai:v1:")) return refuse(callback, "AI_QR_DAMAGED");
        state.keys.openai = { hasKey: true, hint: HINT.openai, check: null };
        state.provider = "openai";
        return answer(callback, { ...view(), imported: { provider: "openai", model: state.models.openai } }, 300);
      }
      refuse(callback, "INVALID_AI_ACTION");
    },
  };
}
