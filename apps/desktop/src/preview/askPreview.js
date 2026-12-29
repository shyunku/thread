// Development-only stand-in for main behind the window that asks for an AI app (#117.6), in
// #/__ask-preview?ask=<scene>: the texts of electron/agent/agentAsk.js for the synthetic tasks of the
// mock (docs/designs/pc-2.8.0-agent-approval-mock.html), no pipe and no AI app.
//
// ask=del, late, many, hidden, add, edit, read, long, password, wrong, secret, seclate, noreason, pick,
//   picked, had, all, none. Open it in a window of 420 px. vault=password asks for the password
//   ("preview").
const DAY = 86400000;
const due = (n) => { const d = new Date(); d.setHours(18, 0, 0, 0); return d.getTime() + n * DAY; };
const LONG = "주말에 가족 일정 정리할 때 쓰는 Claude Desktop 채팅";
const CATEGORIES = [["health", "건강", "#6cc5d9"], ["diary", "일기", "#c39af0"], ["money", "재무", "#f0a06c"], ["care", "부모님 돌봄과 병원 예약", "#8fd1a8"]].map(([id, title, color]) => ({ id, title, color, had: false }));
const right = (more) => ({
  id: "q1", kind: "right", late: false, icon: "delete", title: "Claude Desktop이 할 일 2개를 지우려고 해요", note: "이 연결은 삭제가 꺼져 있어요. 지운 것은 14일 동안 되돌릴 수 있어요.",
  items: [{ title: "안 쓰는 구독 해지하기", due: due(2) }, { title: "자전거 바퀴 바람 넣기", due: null }], more: 0, always: "이 연결의 삭제 권한을 켜요. 설정에서 끌 수 있어요", ...more,
});
const secret = (more) => ({ id: "q1", kind: "secret", late: false, name: "Claude Desktop", title: "Claude Desktop이 비밀 카테고리를 보게 해 달라고 요청했어요", reason: "이번 주 병원 예약이 회의와 겹치는지 확인하려고 합니다.", ...more });
const SCENES = {
  del: right(), late: right({ late: true }), password: right(), wrong: right(),
  many: right({ title: "Claude Desktop이 할 일 63개를 지우려고 해요", items: Array.from({ length: 50 }, (_, i) => ({ title: `분기 보고서 초안 ${i + 1}`, due: due(i * 9) })), more: 13 }),
  hidden: right({ items: [{ title: null, due: due(2) }, { title: "다음 주 월요일 회의 전까지 분기별 마케팅 성과 보고서 초안 작성해서 팀에 공유하기", due: due(400) }] }),
  add: right({ icon: "add", title: "Claude Desktop이 할 일 3개를 추가하려고 해요", note: "이 연결은 추가·수정이 꺼져 있어요. 바꾼 것은 14일 동안 되돌릴 수 있어요.", items: ["여행 짐 목록 만들기", "숙소 예약 확인하기", "기차표 알아보기"].map((title) => ({ title })), always: "이 연결의 추가·수정 권한을 켜요. 설정에서 끌 수 있어요" }),
  edit: right({ icon: "edit", title: "Claude Desktop이 하위 할 일을 바꾸려고 해요", note: "이 연결은 추가·수정이 꺼져 있어요. 바꾼 것은 14일 동안 되돌릴 수 있어요.", items: [{ title: "연말 정산 서류 모으기", due: due(2) }] }),
  read: right({ icon: "read", title: "Claude Desktop이 할 일을 읽으려고 해요", note: "이 연결은 읽기가 꺼져 있어요. 읽은 내용은 AI 앱을 만든 회사로 전송돼요.", items: [], always: "이 연결의 읽기 권한을 켜요. 설정에서 끌 수 있어요" }),
  long: right({ title: `${LONG}이 카테고리를 지우려고 해요`, note: "이 연결은 읽기, 추가·수정, 삭제가 꺼져 있어요. 카테고리에 있던 할 일은 남아요.", items: [{ title: "모임" }] }),
  secret: secret(), seclate: secret({ late: true }), noreason: secret({ reason: "" }), pick: secret(), picked: secret(), had: secret(), all: secret(), none: secret(),
  longwhy: secret({ name: LONG, title: `${LONG}이 비밀 카테고리를 보게 해 달라고 요청했어요`, reason: "이번 주 병원 예약이 회의와 겹치는지 확인하고 겹치면 옮길 수 있는 시간을 찾으려고 합니다. ".repeat(4) }),
};

export function installAskPreviewIpc(IpcSender, params = new URLSearchParams()) {
  const scene = params.get("ask") || "del", password = params.get("vault") === "password" || scene === "password" || scene === "wrong", asks = new Set();
  const had = { had: ["money"], all: CATEGORIES.map((one) => one.id) }[scene] ?? [];
  let view = SCENES[scene];
  const done = () => { view = null; document.getElementById("root").style.opacity = ".25"; return { done: true }; };
  const answer = (input) => {
    if (["always", "check"].includes(input.answer) && password && input.password !== "preview") return input.password === undefined ? { password: true } : { wrong: true };
    if (input.answer === "check") return { categories: scene === "none" ? [] : CATEGORIES.map((one) => ({ ...one, had: had.includes(one.id) })) };
    return done();
  };
  const reply = (make) => (...args) => { const callback = args.pop(); setTimeout(() => callback({ success: true, data: make(...args) }), 15); };
  IpcSender.agent = {
    ask: reply(() => view), answerAsk: reply(answer), askSize: reply((height) => { window.__askHeight = height; return true; }),
    onAsk: (fn) => { asks.add(fn); return () => asks.delete(fn); },
  };
  window.__askPreview = { next: (name) => { view = { ...SCENES[name], id: `${name}-${Date.now()}` }; document.getElementById("root").style.opacity = ""; asks.forEach((fn) => fn()); } };
  document.documentElement.style.background = "#1c2638";
  void play(scene);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function press(text) {
  for (let i = 0; i < 80; i++) {
    const found = [...document.querySelectorAll("button, .settings-check input")].find((one) => !one.disabled && (one.closest("label") ?? one).textContent.includes(text));
    if (found) { found.click(); await wait(560); return; } // new buttons take a press only after ARMED_MS
    await wait(50);
  }
  console.error(`askPreview: no ${text}`);
}
async function play(scene) {
  const steps = { password: ["계속 허용"], wrong: ["계속 허용", "비밀번호", "확인"], pick: ["확인하기"], picked: ["확인하기", "건강", "재무"], had: ["확인하기"], all: ["확인하기"], none: ["확인하기"] }[scene];
  if (!steps) return;
  await wait(1200); // it takes no press right after it came up
  for (const step of steps) {
    if (step !== "비밀번호") { await press(step); continue; }
    const input = document.querySelector(".aw input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "nope");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(50);
  }
}
