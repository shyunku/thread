// Development-only stand-in for IpcSender.agent in #/__app-preview?agent=<scene> (#117.3): the tasks,
// connections and activity of docs/designs/pc-2.8.0-agent-mock.html (its today: Mon 2026-12-28 14:30),
// kept in memory, no pipe and no AI app. A scene sets the state and then presses what the user would
// press; everything can be clicked on from there.
//
// agent=
//   settings   off, askon, os, pw, pwbad, empty, conns, noact, locked, left (off, the last connection cut)
//   connecting add, copied, again, joined, addread (+ agentapp=codex|desktop|other, agentfold=1)
//   changes    changed, later, both, noticedone, noticeresult
//   requests   request, folded, reqopen, noreason, nosecret, allhad, reqset, answered
//   undo       chain, result, resultlong (30 tasks), resultdel, resultsec, reveal, view, open
//   blocked    limit, full, problem
//   dialogs    menu, rename, rights, secret, secretlist, command, cut, clear
// agentconns=<n> has n connections (one with a name of 40 characters), agentrows=<n> that many
// changes, agentreason=long a request with 200 characters. vault=password asks for the password
// ("preview"), agentlong=1 gives the first connection a name of 40 characters.
// window.__agentPreview: change(), codex(), join(), request(reason), press(id) (the Windows
// notification), lock(), hide(), show().
const DAY = 86400000, MINUTE = 60000;
const MOCK_NOW = new Date(2026, 11, 28, 14, 30).getTime();
const day = (n, h = 23, m = 59) => { const d = new Date(); d.setHours(h, m, h === 23 && m === 59 ? 59 : 0, 0); d.setDate(d.getDate() + n); return d.getTime(); };
// A moment of the mock, as long ago as it was there.
const when = (date, h, m) => Date.now() - (MOCK_NOW - new Date(2026, 11, date, h, m).getTime());

const CATEGORIES = [
  ["work", "업무", "#6294ff"], ["home", "집안일", "#70d5a0"], ["study", "공부", "#edbc72"], ["meet", "약속", "#f08bb4"],
  ["health", "건강", "#f0838b", true], ["diary", "일기", "#c58af9", true], ["money", "재무", "#5fc9d8", true], ["care", "가족 병원비와 보험 서류 정리", "#e3a56b", true],
];
const TAX = ["급여 명세서", "의료비 영수증", "기부금 영수증", "보험료 납입 증명서"];
const LONG = "주말에 가족 일정 정리할 때 쓰는 Claude Desktop 채팅";
const KEY = "t7Qx2mVb9KpLr4Zs8WcYhg", CODEX = "Jd5nRw1XeT6uHc3PqGz0Mk", DESKTOP = "bN8sFy4LoA7iVk2DxE9wUt", CURSOR = "Zm3gCq6BvS1hKj9TfR5pYd";
const WHY = "이번 주 병원 예약이 회의와 겹치는지 확인하려고 합니다. 병원 일정이 목록에 없어서 비밀 카테고리를 요청합니다.";
const LONG_WHY = "이번 주 병원 예약이 회의와 겹치는지 확인하려고 합니다. 병원 일정이 목록에 없어서 비밀 카테고리를 요청합니다. https://example.com/reports/2026/12/very-long-address-without-any-space-in-it?view=all 화면에 나온 일정과 비교한 뒤 겹치는 회의만 알려 드릴게요. 다른 내용은 읽지 않습니다. 감사합니다.";

// The scenes that need other tasks than the mock's first screen.
const CHANGED = ["changed", "later", "both", "noticedone", "noticeresult", "view"];

// The mock's tasks, in the shape appPreview's previewRows takes.
export function agentPreviewView(scene) {
  const t = (tid, title, cat, due, extra = {}) => ({ tid, title, due, cats: cat ? [cat] : [], ...extra });
  const live = CHANGED.includes(scene), secret = scene !== "nosecret";
  const tasks = [
    t("rent", "관리비 이체하기", "home", live ? day(0) : day(-2)), t("quote", "거래처 견적서 회신", "work", live ? day(0, 16, 0) : day(-1, 18, 0), { memo: "수량과 납기 다시 확인하기" }),
    t("meet", "주간 회의 자료 정리", "work", day(0, 17, 0), { memo: "지난 회의록 링크도 같이 붙이기", important: true }),
    t("tax", "연말 정산 서류 모으기", "work", day(2), { start: day(-2, 0, 0) }), t("coat", "세탁소에서 코트 찾기", "home", day(0), { done: scene === "later" || scene === "both" }),
    t("word", "영어 단어 50개 외우기", "study", day(0), { repeat: "day" }), t("room", "회의실 예약하기", "work", day(1, 11, 0), { done: scene === "later" }), t("toc", "발표 자료 목차 잡기", "work", day(1, 18, 0)),
    t("inv", "참석자에게 일정 보내기", "work", day(1)), t("mock", "디자인 시안 검토", "work", day(2, 15, 0)), t("party", "송년 모임 장소 예약", "meet", day(2), { important: true }),
    t("retro", "올해 업무 돌아보기", "work", day(3, 18, 0)), t("gym", "새해 운동 계획 세우기", "home", day(7)), t("book", "읽고 싶은 책 목록 만들기", "study", null),
    t("med", "혈압약 다시 처방받기", "health", day(1, 10, 0)), t("note", "상담 내용 정리하기", "diary", day(0)), t("save", "적금 만기 확인하기", "money", day(3)), t("claim", "보험금 청구 서류 보내기", "care", day(8)),
    t("d1", "우유와 달걀 사기", "home", day(-1), { done: true }), t("d2", "회의록 공유하기", "work", day(-2), { done: true }), t("d3", "도서관 책 반납하기", "study", day(-2), { done: true }), t("d4", "건강 검진 예약하기", "health", day(-6), { done: true }),
    ...(live ? [t("g1", "발표 자료 초안 만들기", "work", day(1, 18, 0)), t("g2", "발표 연습하기", "work", day(2, 10, 0)), t("g3", "질문 예상해 보기", "work", day(2))] : []),
    ...(scene === "chain" ? [t("chB", "주간 보고서 쓰기", "work", day(3), { repeat: "week" })] : []),
  ];
  const closed = new Set(CATEGORIES.filter((category) => category[3]).map(([cid]) => cid));
  const subtasks = [["meet", "지난주 할 일 모으기", true], ["meet", "이번 주 일정 적기"], ["meet", "질문 정리"], ...TAX.map((title) => ["tax", title]), ["retro", "잘한 일"], ["retro", "아쉬운 일"]]
    .map(([tid, title, done], i) => ({ sid: `as${i}`, tid, title, done: !!done, done_at: done ? day(-1, 10, 0) : null, due_date: null, created_at: day(-8, 10, 0) + i * 1000 }));
  return {
    categories: CATEGORIES.filter((category) => secret || !category[3]).map(([cid, title, color, isSecret = false], i) => ({ cid, title, color, secret: isSecret, locked: isSecret, created_at: day(-30, 9, 0) + (i + 1) * MINUTE })),
    tasks: secret ? tasks : tasks.filter((task) => !closed.has(task.cats[0])),
    subtasks,
  };
}

/* ------------------------------ Sample connections and activity ------------------------------ */
const row = (id, name, app, extra) => ({ id, name, app, read: true, write: true, delete: false, grants: [], ask: true, createdAt: when(20, 10, 0), lastUsedAt: null, client: null, limited: null, full: false, ...extra });
const sampleConnections = () => [
  row(KEY, "Claude Code", "claude", { lastUsedAt: when(28, 14, 17), client: { name: "claude-code", version: "2.3.1" }, grants: ["health", "money"] }),
  row(CODEX, "Codex", "codex", { delete: true, lastUsedAt: when(28, 11, 40), client: { name: "codex", version: "0.61.0" } }),
  row(DESKTOP, LONG, "desktop", { write: false, lastUsedAt: when(27, 18, 20), client: { name: "claude-desktop", version: "1.4.0" } }),
  row(CURSOR, "커서 (개인 프로젝트)", "other"),
];
const POOL = "주간 회의 자료 정리,거래처 견적서 회신,연말 정산 서류 모으기,디자인 시안 검토,올해 업무 돌아보기,송년 모임 장소 예약,영어 단어 50개 외우기,세탁소에서 코트 찾기,관리비 이체하기,새해 운동 계획 세우기,읽고 싶은 책 목록 만들기,우유와 달걀 사기,회의록 공유하기,도서관 책 반납하기,분기 보고서 초안 쓰기,명함 새로 주문하기,프린터 용지 사 두기,창고 선반 정리하기,전기 요금 확인하기,화분 물 주기,자동차 보험 갱신하기,이불 빨래하기,냉장고 정리하기,분리수거 내놓기,영어 발표 연습하기,온라인 강의 3강 듣기,독서 모임 책 읽기,단어장 새로 만들기,팀 점심 장소 정하기,신입 안내 자료 고치기,거래처 연락처 정리하기,회의실 모니터 신청하기,출장비 정산하기,휴가 계획 제출하기,친구 생일 선물 고르기,동창 모임 날짜 정하기,사진 인화 맡기기,우산 고치기,주말 장보기 목록 쓰기".split(",");
const change = (id, by, at, tool, kind, items, extra = {}) => ({ kind: "change", id, by, at, tool, state: "open", more: 0, items: items.map(([tid, title, detail]) => ({ type: "task", id: tid, kind, title, ...detail })), ...extra });
const read = (id, by, at, count, memos, secret = []) => ({
  kind: "read", id, by, at, count, memos, secrets: secret.length, more: 0,
  items: [...POOL.slice(0, count - secret.length).map((title, i) => ({ id: `${id}-${i}`, title, memo: i < memos })), ...secret.map((title, i) => ({ id: `${id}-s${i}`, title, memo: false, secret: true }))],
});
const back = (entry, results) => ({ at: Date.now(), by: null, items: entry.items.map(({ type, id, title, secret, hidden }, i) => ({ type, id, title, ...(secret ? { secret } : {}), ...(hidden ? { hidden } : {}), ...(results?.[i] ?? { result: "back" }) })) });
const KEPT = (why) => ({ result: "kept", why }), BACK = { result: "back" };

function sampleActivity(scene) {
  if (scene === "chain") {
    const one = (id, h, m, tool, kind, item, extra) => change(id, KEY, when(28, h, m), tool, kind, [item], extra);
    return [
      one("ch5", 13, 55, "update_tasks", "changed", ["chB", "주간 보고서 쓰기", { fields: ["repeat_period"] }]),
      one("ch4", 13, 54, "delete_tasks", "deleted", ["chA", "큰 회의실 예약하기", { gone: true }]),
      one("ch3", 13, 50, "update_tasks", "changed", ["chA", "큰 회의실 예약하기", { gone: true, renamed: ["회의실 예약하기", "큰 회의실 예약하기"], fields: ["title"] }], { state: "locked", first: ["ch4"] }),
      one("ch2", 13, 46, "add_tasks", "created", ["chB", "주간 보고서 쓰기"], { state: "locked", first: ["ch5"] }),
      one("ch1", 13, 45, "add_tasks", "created", ["chA", "큰 회의실 예약하기", { gone: true }], { state: "locked", first: ["ch4"] }),
    ];
  }
  const done = change("a3", CODEX, when(28, 11, 40), "complete_tasks", "completed", ["재고 표 갱신하기", "배송 주소 확인하기", "사진 폴더 정리하기", "회식 비용 정산하기", "프린터 잉크 주문하기", ...(scene === "resultlong" ? POOL.slice(0, 25) : [])].map((title, i) => [`z${i}`, title]), { state: "undone" });
  done.undone = back(done, [BACK, BACK, BACK, KEPT("changed"), KEPT("gone")]);
  const trip = change("a8", KEY, when(26, 10, 15), "add_tasks", "created", ["여행 짐 목록 만들기", "숙소 예약 확인하기", "기차표 알아보기", "여행자 보험 비교하기"].map((title, i) => [`y${i}`, title, { gone: true }]), { state: "undone" });
  trip.undone = back(trip);
  const book = change("b2", KEY, when(21, 9, 30), "complete_tasks", "completed", [["d3", "도서관 책 반납하기"]], { state: "undone" });
  book.undone = back(book);
  const club = change("a9", CODEX, when(27, 15, 40), "delete_category", "category_off", [["w1", "동창 모임 날짜 정하기"], ["w2", "독서 모임 책 읽기"], ["w3", "팀 점심 장소 정하기"], ["note", "상담 내용 정리하기", { secret: true, quiet: true }]]);
  club.items.unshift({ type: "category", id: "club", kind: "deleted", title: "모임", gone: true });
  const subtasks = change("a10", KEY, when(28, 9, 12), "add_subtasks", "subtasks", [["tax", "연말 정산 서류 모으기", { created: TAX.length, changed: 0, deleted: 0 }]]);
  return [
    change("a1", KEY, when(28, 13, 52), "add_tasks", "created", [["room", "회의실 예약하기"], ["toc", "발표 자료 목차 잡기"], ["inv", "참석자에게 일정 보내기"]]),
    read("a2", KEY, when(28, 13, 50), 42, 2, ["혈압약 다시 처방받기", "건강 검진 예약하기", "적금 만기 확인하기"]),
    done,
    change("a4", CODEX, when(28, 11, 32), "delete_tasks", "deleted", [["x1", "안 쓰는 구독 해지하기", { gone: true }], ["x2", "자전거 바퀴 바람 넣기", { gone: true }]]),
    subtasks,
    change("a5", KEY, when(27, 21, 5), "update_tasks", "changed", [["med", "혈압약 다시 처방받기", { secret: true, fields: ["due_date"], due: [day(0, 10, 0), day(1, 10, 0)], start: [0, 0] }]]),
    read("a6", DESKTOP, when(27, 18, 20), 18, 0),
    change("a7", CODEX, when(27, 16, 2), "update_tasks", "changed", [["mock", "디자인 시안 검토", { fields: ["due_date"], due: [day(1), day(2)], start: [0, 0] }]], { state: "finished" }),
    club, trip,
    read("b1", CODEX, when(23, 19, 44), 31, 5), book,
  ];
}
const FIRST_PAGE = 10; // the mock's list before 이전 기록 더 보기

const agentChanges = () => change("live1", KEY, Date.now(), "update_tasks", "changed", [
  ["g1", "발표 자료 초안 만들기", { kind: "created" }], ["g2", "발표 연습하기", { kind: "created" }], ["g3", "질문 예상해 보기", { kind: "created" }],
  ["rent", "관리비 이체하기", { fields: ["due_date"], due: [day(-2), day(0)], start: [0, 0] }], ["quote", "거래처 견적서 회신", { fields: ["due_date"], due: [day(-1, 18, 0), day(0, 16, 0)], start: [0, 0] }],
]);
const codexChanges = () => change("live2", CODEX, Date.now(), "complete_tasks", "completed", [["coat", "세탁소에서 코트 찾기"], ["room", "회의실 예약하기"]]);

/* ------------------------------ The stand-in for main ------------------------------ */
export function installAgentPreviewIpc(IpcSender, params = new URLSearchParams()) {
  const scene = params.get("agent") || "", passwordVault = params.get("vault") === "password" || scene === "pw" || scene === "pwbad";
  const blank = ["", "off", "askon", "os", "pw", "pwbad", "empty", "add", "copied", "joined", "addread"].includes(scene);
  const state = {
    on: !["", "off", "askon", "os", "pw", "pwbad", "left"].includes(scene), problem: scene === "problem" ? "AGENT_FOLDER_OPEN" : null, locked: scene === "locked", visible: true,
    connections: blank || scene === "left" ? [] : sampleConnections(), requests: [], activity: blank || scene === "noact" ? [] : sampleActivity(scene),
  };
  const connection = (id) => state.connections.find((item) => item.id === id);
  if (scene === "noact") { state.connections.length = 1; Object.assign(connection(KEY), { client: null, lastUsedAt: null, grants: [] }); }
  if (params.get("agentlong") === "1" && connection(KEY)) connection(KEY).name = "회사 노트북에서 프로젝트 문서와 회의록을 정리할 때만 쓰는 Claude!";
  if (scene === "limit") connection(KEY).limited = Date.now() + 8 * MINUTE;
  if (scene === "full") connection(KEY).full = true;
  for (let i = state.connections.length; i < Number(params.get("agentconns")); i++) state.connections.push(row(`more${i}`.padEnd(22, "x"), i % 3 ? `Claude Code ${i}` : "가".repeat(39) + i % 10, ["claude", "codex", "desktop", "other"][i % 4], { client: { name: "x", version: "1" }, lastUsedAt: Date.now() - i * DAY / 3 }));
  for (let i = state.activity.length; i < Number(params.get("agentrows")); i++) state.activity.push(change(`row${i}`, i % 2 ? KEY : CODEX, when(26, 9, 0) - i * 50 * MINUTE, "update_tasks", "changed", [[`r${i}`, i % 5 ? `샘플 할 일 ${i}` : "다음 주 월요일 회의 전까지 분기별 마케팅 성과 보고서 초안 작성해서 팀에 공유하기", { fields: ["memo"] }]]));
  const request = (reason = params.get("agentreason") === "long" ? LONG_WHY : WHY) => { state.requests = [{ id: KEY, reason, at: Date.now() }]; };
  if (["request", "folded", "reqopen", "noreason", "nosecret", "allhad", "reqset", "answered"].includes(scene)) {
    request(scene === "noreason" ? "" : undefined);
    connection(KEY).grants = scene === "allhad" ? ["health", "diary", "money", "care"] : scene === "nosecret" ? [] : ["money"];
  }

  // Whether names of secret tasks go out is what photo/secretSession said, as in main.
  let secretOpen = false;
  const session = IpcSender.photo?.secretSession;
  if (session) IpcSender.photo.secretSession = (unlocked, callback) => { secretOpen = unlocked === true; session(unlocked, callback); };

  const listeners = { state: new Set(), changes: new Set(), open: new Set() };
  const emit = (topic, data) => listeners[topic].forEach((fn) => fn(data));
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const place = { server: "thread", helper: "C:\\Users\\haneul\\AppData\\Local\\Thread\\agent\\thread-mcp.exe", home: "C:\\Users\\haneul" };
  const view = () => copy(state.locked ? { on: state.on, problem: null, locked: true, visible: state.visible, ...place, connections: [], requests: [] }
    : { on: state.on, problem: state.on ? state.problem : null, locked: false, visible: state.visible, ...place, connections: state.connections, requests: state.requests });
  const changed = () => { const data = view(); setTimeout(() => emit("state", data), 60); return data; };
  // The names as main would send them now.
  const shown = (entry) => {
    const hide = (item) => (item.secret && !secretOpen ? { type: item.type, id: item.id, kind: item.kind, title: null, hidden: true, ...(item.memo === undefined ? {} : { memo: item.memo }), ...(item.quiet ? { quiet: true } : {}), ...(item.result ? { result: item.result, why: item.why } : {}) } : item);
    const by = (id) => id && { id, name: connection(id)?.name ?? { [KEY]: "Claude Code", [CODEX]: "Codex", [DESKTOP]: LONG }[id] ?? "AI 앱" };
    const categories = entry.categories?.map((id) => (secretOpen ? { id, title: CATEGORIES.find(([cid]) => cid === id)?.[1] ?? null } : { id, title: null, hidden: true }));
    return copy({ ...entry, by: by(entry.by), ...(entry.items ? { items: entry.items.map(hide) } : {}), ...(categories ? { categories } : {}), ...(entry.undone ? { undone: { ...entry.undone, items: entry.undone.items.map(hide) } } : {}) });
  };

  const tickets = new Set();
  const newId = () => (connection(KEY) ? Array.from({ length: 22 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 58)]).join("") : KEY);
  const pending = new Map(); // ticket -> newId
  const need = (ticket) => { if (!tickets.has(ticket)) throw Error("AGENT_CHECK_NEEDED"); };
  const known = (id) => connection(id) ?? (() => { throw Error("AGENT_NOT_FOUND"); })();
  const freeName = (app, id) => {
    const base = { claude: "Claude Code", codex: "Codex", desktop: "Claude Desktop", other: "새 연결" }[app], taken = state.connections.filter((item) => item.id !== id).map((item) => item.name);
    let name = base;
    for (let n = 2; taken.includes(name); n++) name = `${base} ${n}`;
    return name;
  };
  let asked = false; // reveal: the question is asked once
  const ACTIONS = {
    state: view,
    verify: ({ purpose, method, password }) => {
      const verified = method === "os" ? !passwordVault : password === "preview";
      if (!verified) return { verified: false, method, code: method === "os" ? "OS_AUTH_UNAVAILABLE" : "PASSWORD_REJECTED", osAvailable: !passwordVault, passwordAvailable: true };
      const ticket = Math.random().toString(16).slice(2).padEnd(32, "0"), made = purpose === "on" || purpose === "connect" ? { newId: newId() } : {};
      tickets.add(ticket);
      if (made.newId) pending.set(ticket, made.newId);
      return { verified: true, ticket, ...made };
    },
    release: (ticket) => { tickets.delete(ticket); return true; },
    toggle: ({ on, ticket }) => { if (on) need(ticket); state.on = on; if (on) state.problem = null; return changed(); },
    connect: ({ ticket, app, ...rights }) => {
      need(ticket);
      const id = pending.get(ticket), had = connection(id);
      if (had) Object.assign(had, rights, had.app === app ? {} : { app, name: freeName(app, id) });
      else state.connections.unshift(row(id, freeName(app), app, { ...rights, createdAt: Date.now() }));
      return changed();
    },
    update: ({ id, patch, ticket }) => {
      const had = known(id);
      if (patch.grants?.some((cid) => !had.grants.includes(cid)) || ["read", "write", "delete"].some((right) => patch[right] && !had[right])) need(ticket);
      Object.assign(had, patch);
      return changed();
    },
    cut: (id) => { known(id); state.connections = state.connections.filter((item) => item.id !== id); return changed(); },
    activity: ({ ids, limit = 20 }) => {
      const all = ids ? state.activity.filter((entry) => ids.includes(entry.id)) : state.activity;
      const n = ids || params.get("agentrows") || limit > 20 ? limit : FIRST_PAGE + state.activity.filter((entry) => /^(live|grant)/.test(entry.id)).length;
      return { items: all.slice(0, n).map(shown), more: Math.max(0, all.length - n), ...(ids ? {} : { undoable: all.filter((entry) => entry.state === "open" || entry.state === "locked").length }) };
    },
    undo: ({ ids, reveal }) => {
      if (scene === "reveal" && !reveal && !asked) { asked = true; throw Object.assign(Error("CHANGE_REVEALS"), { count: 2 }); }
      const list = state.activity.filter((entry) => ids.includes(entry.id) && (entry.state === "open" || entry.first?.every((id) => ids.includes(id))));
      for (const entry of list) {
        entry.state = "undone";
        entry.undone = back(entry, (scene === "resultsec" && [KEPT("changed")]) || (scene === "noticeresult" && [BACK, BACK, BACK, KEPT("changed"), KEPT("done")]));
        delete entry.first;
      }
      for (const entry of state.activity) if (entry.first) { entry.first = entry.first.filter((id) => !list.some((other) => other.id === id)); if (!entry.first.length) { delete entry.first; entry.state = "open"; } }
      changed();
      return { changes: list.map(shown), skipped: ids.filter((id) => !list.some((entry) => entry.id === id)).map((id) => ({ id, code: "CHANGE_FINISHED" })) };
    },
    clear: () => { state.activity = []; state.connections.forEach((item) => { item.full = false; }); return changed(); },
    answer: ({ id, answer, categories = [], ticket }) => {
      const had = known(id);
      if (answer === "allow") {
        need(ticket);
        had.grants = [...new Set([...had.grants, ...categories])];
        state.activity.unshift({ kind: "grant", id: `grant${Date.now()}`, at: Date.now(), by: id, count: categories.length, categories });
      }
      if (answer === "never") had.ask = false;
      state.requests = [];
      return changed();
    },
  };
  const call = (name) => (...args) => {
    const callback = args.pop();
    if (typeof callback !== "function") return;
    // The system's own window stays open in the scene that shows it.
    if (name === "verify" && scene === "os" && args[0]?.method === "os") return;
    setTimeout(() => {
      let reply;
      try { reply = { success: true, data: state.locked && !["state", "release"].includes(name) ? (() => { throw Error("VAULT_LOCKED"); })() : ACTIONS[name](...args) }; }
      catch (error) { reply = { success: false, data: { code: error.message, ...(error.count ? { count: error.count } : {}) } }; }
      callback(reply);
    }, 15);
  };
  const listen = (topic) => (fn) => { listeners[topic].add(fn); return () => listeners[topic].delete(fn); };
  IpcSender.agent = { ...Object.fromEntries(Object.keys(ACTIONS).map((name) => [name, call(name)])), onState: listen("state"), onChanges: listen("changes"), onOpen: listen("open") };

  const happened = (entry) => {
    state.activity = [entry, ...state.activity.filter((other) => other.id !== entry.id)];
    const by = connection(entry.by);
    if (by) by.lastUsedAt = Date.now();
    emit("changes", { added: [entry.id], updated: [] });
    changed();
  };
  // The lock screen instead of the main window: appPreview has ApplicationGate around it.
  Object.assign(IpcSender.vault, {
    bootstrap: (_uid, callback) => setTimeout(() => callback({ success: true, data: { mode: state.locked ? "LOCKED" : "E2EE" } }), 5),
    status: (callback) => setTimeout(() => callback({ success: true, data: { osAvailable: !passwordVault, passwordAvailable: true } }), 5),
    unlock: (method, password, callback) => setTimeout(() => {
      const opened = method === "os" ? !passwordVault : password === "preview";
      if (opened) { state.locked = false; changed(); }
      callback(opened ? { success: true, data: {} } : { success: false, data: { code: "PASSWORD_REJECTED" } });
    }, 300),
    windowMode: (_mode, callback) => callback?.({ success: true, data: true }),
  });
  window.__agentPreview = {
    change: () => happened(agentChanges()), codex: () => happened(codexChanges()),
    join: () => { const made = state.connections.find((item) => !item.client); if (!made) return; Object.assign(made, { client: { name: { claude: "claude-code", codex: "codex", desktop: "claude-desktop", other: "cursor" }[made.app], version: "1.0.0" }, lastUsedAt: Date.now() }); changed(); },
    request: (reason) => { request(reason); changed(); }, press: (id = KEY) => emit("open", { id }),
    lock: () => { state.locked = true; tickets.clear(); state.requests = []; window.__previewLock?.(); emit("state", view()); },
    hide: () => { state.visible = false; changed(); }, show: () => { state.visible = true; changed(); },
  };
}

/* ------------------------------ Playing a scene ------------------------------ */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function find(selector, text) {
  for (let i = 0; i < 120; i++) {
    const found = [...document.querySelectorAll(selector)].find((element) => !element.disabled && (!text || element.textContent.includes(text) || element.getAttribute("aria-label")?.includes(text)));
    if (found) return found;
    await wait(50);
  }
  throw Error(`agentPreview: no ${selector} ${text ?? ""}`);
}
const press = (selector, text) => async () => { (await find(selector, text)).click(); await wait(60); };
const button = (text) => press(".settings-button", text);
const inDialog = (text) => press(".step-dialog button, .step-dialog [role=switch]", text);
const type = (selector, value) => async () => {
  const input = await find(selector);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const agent = (name) => async () => { window.__agentPreview[name](); await wait(80); };
const menu = (item, name = "") => [press(".device-menu__more", `${name} 더 보기`), press("[role=menuitem]", item)];
const entryOf = (id, selector) => press(`[data-entry="${id}"] ${selector}`);
const SETTINGS = ["off", "askon", "os", "pw", "pwbad", "empty", "conns", "noact", "locked", "left", "add", "copied", "again", "joined", "addread", "reqset", "chain", "result", "resultlong", "resultdel", "resultsec", "reveal", "open", "limit", "full", "problem", "menu", "rename", "rights", "secret", "secretlist", "command", "cut", "clear"];

export const agentSceneSettings = (scene) => SETTINGS.includes(scene);
export async function playAgentScene(scene, params = new URLSearchParams()) {
  const ask = [press(".agent-settings .settings-toggle")], app = params.get("agentapp");
  const connect = [button("연결 추가"), ...(app ? [press(".ag-app", { claude: "Claude Code", codex: "Codex", desktop: "Claude Desktop", other: "그 밖의 앱" }[app])] : []), ...(params.get("agentfold") ? [press(".ag-fold > button")] : [])];
  const open = [press(".req-card .settings-button", "확인하기")];
  const steps = {
    askon: ask, os: [...ask, inDialog("켜기")], pw: [...ask, inDialog("켜기")], pwbad: [...ask, inDialog("켜기"), type(".tp-dialog input", "nope"), press(".tp-dialog button", "확인")],
    add: connect, again: connect, copied: [...connect, inDialog("복사")], joined: [...connect, inDialog("복사"), agent("join")], addread: [...connect, press(".ag-perms input")],
    changed: [agent("change")], later: [agent("change"), agent("codex")], both: [agent("change")],
    noticedone: [agent("change"), press(".ag-note .u")], noticeresult: [agent("change"), press(".ag-note .u")], view: [agent("change"), press(".ag-note button", "보기")],
    folded: [press(".req-card .settings-button", "나중에")], reqopen: open, noreason: open, allhad: open, answered: [press(".req-card .settings-button", "거절")],
    result: [entryOf("a3", ".ag-undo")], resultlong: [entryOf("a3", ".ag-undo")], resultdel: [entryOf("a4", ".ag-undo")], resultsec: [entryOf("a5", ".ag-undo")], reveal: [entryOf("a5", ".ag-undo")],
    chain: [press(".ag-acts .ag-undo.held")], open: ["a1", "a2", "a9"].map((id) => entryOf(id, ".ag-act__x")),
    menu: [press(".device-menu__more")], rename: menu("이름 바꾸기"), rights: menu("권한 바꾸기"), secret: menu("비밀 카테고리"), secretlist: [...menu("비밀 카테고리"), inDialog("이름 보고 고르기")],
    command: menu("다시 보기", { desktop: LONG, other: "커서", codex: "Codex" }[app]), cut: menu("연결 끊기", { desktop: LONG, other: "커서" }[app]), clear: [button("기록 지우기")],
  }[scene] ?? [];
  try { for (const step of steps) await step(); } catch (error) { console.error(error.message); }
}
