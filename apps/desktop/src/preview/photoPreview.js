// Development-only synthetic photos for #/__app-preview?photos=1 (#114): the tasks and photos of
// docs/designs/pc-2.7.0-ai-photo-mock.html (its today: 2026-12-02 14:30) and a stand-in for
// IpcSender.photo, so the photo screens can be looked at and captured without a vault. The
// pictures are the mock's SVG drawings; nothing is read from or written to disk.

// The mock's drawings (phSvg), as they are.
function phSvg(k) {
  const R = (x, y, w, h, f, ex = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${f}" ${ex}/>`;
  const L = (x, y, ws, gap, h, f) => ws.map((w, i) => R(x, y + i * gap, w, h, f, 'rx="1"')).join('');
  const G = (a, b, v) => `<defs><linearGradient id="g" x1="0" y1="0" x2="${v ? 0 : 1}" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>`;
  const ink = (dd, c, w = 2.6) => `<path d="${dd}" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
  let d = '';
  if (k.startsWith('receipt')) {
    const [bg, rot] = { receipt: ['#3a2f27', -4], receipt2: ['#2c3440', 3], receipt3: ['#43362b', -2] }[k];
    let p = 'M54 6h52v104'; for (let i = 0; i < 13; i++) p += i % 2 ? 'l-4 3' : 'l-4-3';
    d = R(0, 0, 160, 120, bg) + `<g transform="rotate(${rot} 80 60)"><path d="${p}z" fill="#f3f0e8"/>${R(67, 14, 26, 5, '#333', 'rx="1"')}${L(60, 27, [40, 30, 36, 26, 38, 32], 8, 3, '#a3a097')}${R(60, 78, 40, 1, '#77736b')}${R(60, 84, 16, 5, '#2b2b2b')}${R(82, 84, 18, 5, '#2b2b2b')}${R(64, 96, 32, 2, '#bdb9b0')}</g>`;
  } else if (k === 'board3') {
    d = R(0, 0, 160, 120, '#4a3a2c') + R(8, 8, 144, 98, '#2f4a3d', 'rx="2"') + ink('M20 26h34M20 36h46M20 46h28', '#e8efe9', 2.2) + ink('M88 22h44v24H88zM96 70h36v22H96z', '#e8efe9', 2) + ink('M110 46v22l-4-5M110 68l4-5', '#f6e58d', 2) + ink('M20 70c8-6 18-6 26 0s18 6 26 0', '#f7a8a8', 2.2);
  } else if (k.startsWith('board')) {
    d = R(0, 0, 160, 120, '#59616c') + R(6, 8, 148, 96, '#eef1f4', 'rx="2"') + R(6, 104, 148, 5, '#b9c0c8');
    if (k === 'board') d += ink('M18 24c10-1 25 1 38 0M18 34c14 1 34-1 52 0M18 44c9 0 21 1 30 0M18 60c12-1 30 1 44 0M18 70c10 1 26-1 36 0', '#2f6fd6') + `<circle cx="118" cy="38" r="16" stroke="#d64545" stroke-width="2.6" fill="none"/>` + ink('M80 84h34l-6-5M114 84l-6 5', '#2b2b2b', 2.2) + R(124, 66, 22, 20, '#ffe27a') + R(96, 62, 18, 14, '#9fe3b8');
    else d += ink('M18 20h34v20H18zM64 20h34v20H64zM110 20h34v20h-34zM52 30h12M98 30h12', '#2f6fd6', 2.2) + ink('M81 40v18M81 58H35v14M81 58h46v14', '#2b2b2b', 2) + ink('M22 76h26v18H22zM114 76h26v18h-26z', '#2e9e62', 2.2) + ink('M60 86c6-4 14-4 20 0', '#d64545', 2.2);
  } else if (k.startsWith('doc')) {
    d = R(0, 0, 160, 120, '#c9d0d9') + R(32, 4, 96, 116, '#ffffff');
    if (k === 'doc') d += R(42, 14, 46, 6, '#26303d') + L(42, 28, [76, 68, 72], 7, 2.4, '#b7bec8') + [52, 62, 72, 82].map(y => `<circle cx="45" cy="${y + 1}" r="1.6" fill="#4b5563"/>` + R(50, y, 56 - (y % 3) * 6, 2.4, '#8b95a3', 'rx="1"')).join('') + R(42, 96, 30, 3, '#b7bec8');
    else if (k === 'doc2') d += R(32, 4, 96, 16, '#3c6fd1') + R(40, 9, 40, 5, '#ffffff') + `<path d="M42 30h76v56H42zM42 44h76M42 58h76M42 72h76M70 30v56M96 30v56" stroke="#9aa3af" stroke-width="1" fill="none"/>` + L(46, 35, [18, 18, 18, 18], 14, 3, '#4b5563') + L(74, 49, [16, 12, 18], 14, 3, '#9aa3af') + R(86, 96, 32, 6, '#26303d');
    else d += R(42, 14, 52, 6, '#26303d') + L(42, 26, [70, 60], 7, 2.4, '#b7bec8') + R(46, 74 - 26, 10, 26, '#7fb3e8') + R(62, 74 - 34, 10, 34, '#7fb3e8') + R(78, 74 - 20, 10, 20, '#7fb3e8') + R(94, 74 - 40, 10, 40, '#e66a6a') + R(42, 74, 74, 1, '#9aa3af') + L(42, 84, [66, 54, 60], 7, 2.4, '#b7bec8');
  } else if (k.startsWith('poster')) {
    const [a, b, c] = { poster: ['#2a1b4d', '#c2415d', '#f6c453'], poster2: ['#0f4c5c', '#1b2a4a', '#ffd166'], poster3: ['#1d3557', '#e76f51', '#f1faee'] }[k];
    d = G(a, b) + R(0, 0, 160, 120, '#1c1a22') + R(38, 6, 84, 108, 'url(#g)', 'rx="3"') + `<circle cx="80" cy="44" r="20" fill="${c}" fill-opacity=".92"/>` + (k === 'poster2' ? `<circle cx="56" cy="22" r="2" fill="#fff"/><circle cx="104" cy="28" r="1.6" fill="#fff"/><circle cx="98" cy="64" r="1.4" fill="#fff"/>` : '') + R(50, 74, 60, 7, '#ffffff', 'rx="2"') + R(56, 86, 48, 4, '#ffffff', 'rx="2" fill-opacity=".7"') + R(60, 95, 40, 4, '#ffffff', 'rx="2" fill-opacity=".55"');
  } else if (k === 'chat' || k === 'chat2' || k === 'sms') {
    if (k === 'chat') d = R(0, 0, 160, 120, '#101318') + R(10, 10, 84, 16, '#2a2f3a', 'rx="8"') + R(60, 32, 90, 16, '#f7d54a', 'rx="8"') + R(10, 54, 100, 16, '#2a2f3a', 'rx="8"') + R(74, 76, 76, 16, '#f7d54a', 'rx="8"') + R(10, 98, 60, 14, '#2a2f3a', 'rx="7"');
    else if (k === 'chat2') d = R(0, 0, 160, 120, '#b2c7d9') + R(10, 12, 70, 16, '#ffffff', 'rx="8"') + R(10, 32, 96, 16, '#ffffff', 'rx="8"') + R(70, 56, 80, 16, '#fee500', 'rx="8"') + R(10, 80, 88, 16, '#ffffff', 'rx="8"') + R(96, 100, 54, 14, '#fee500', 'rx="7"');
    else d = R(0, 0, 160, 120, '#f2f3f5') + R(0, 0, 160, 18, '#ffffff') + R(64, 6, 32, 6, '#9aa3af', 'rx="2"') + R(12, 28, 112, 62, '#e3e5e9', 'rx="10"') + L(22, 38, [80, 92, 70, 86], 9, 3, '#5b6472') + R(22, 76, 56, 3, '#2f6fd6', 'rx="1"') + R(110, 96, 40, 14, '#2f6fd6', 'rx="7"');
  } else if (k.startsWith('land')) {
    if (k === 'land') d = G('#9cc3e6', '#f3d6a4', 1) + R(0, 0, 160, 120, 'url(#g)') + `<circle cx="120" cy="34" r="11" fill="#fff3c4"/><path d="M0 84l26-26 18 14 26-30 30 34 18-12 42 30V120H0z" fill="#b5532f"/><path d="M0 98l40-16 30 10 40-14 50 16V120H0z" fill="#7a3b22"/>`;
    else if (k === 'land2') d = G('#8ec5f0', '#d9eefc', 1) + R(0, 0, 160, 120, 'url(#g)') + `<circle cx="40" cy="30" r="10" fill="#fffbe0"/>` + R(0, 62, 160, 26, '#2f7fb8') + `<path d="M0 66c20 3 40-3 60 0s40 3 60 0 30-2 40 0" stroke="#bfe3ff" stroke-width="1.6" fill="none"/><path d="M0 88c40-8 90-6 160 2V120H0z" fill="#e8d3a3"/>`;
    else d = G('#3b2a5a', '#f08a5d', 1) + R(0, 0, 160, 120, 'url(#g)') + `<circle cx="104" cy="70" r="16" fill="#ffd58a" fill-opacity=".9"/><path d="M0 92l30-4 22-30h22l20 28 66 6V120H0z" fill="#1f1a2e"/>`;
  } else if (k.startsWith('ticket')) {
    const c = k === 'ticket' ? '#2fa58f' : '#3a6fd8';
    d = R(0, 0, 160, 120, '#24303a') + R(14, 30, 132, 60, c, 'rx="6"') + `<circle cx="104" cy="30" r="5" fill="#24303a"/><circle cx="104" cy="90" r="5" fill="#24303a"/><path d="M104 38v44" stroke="#24303a" stroke-width="1.4" stroke-dasharray="3 3"/>` + R(24, 40, 40, 6, '#ffffff', 'rx="1"') + L(24, 54, [56, 44, 50], 9, 3, '#ffffff', 'rx="1"') + [0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => R(112 + i * 3.4, 46, i % 3 ? 1.4 : 2.4, 28, '#ffffff')).join('');
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120" preserveAspectRatio="xMidYMid slice">${d}</svg>`;
}

const svgUrl = (k) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(phSvg(k))}`;

// The mock's dates (its today is 2026-12-02 14:30); a day without a time is its end (23:59:59).
const at = (y, m, d, h = 23, mi = 59) => new Date(y, m - 1, d, h, mi, h === 23 && mi === 59 ? 59 : 0).getTime();
const day0 = (y, m, d) => new Date(y, m - 1, d).getTime();
const KB = 1024, GB = 1024 * 1024 * 1024;

// Photos: k = drawing, kb = stored size, at = when attached; exp: the task was done over a year ago
// (the server keeps only the preview); local: this PC still has the original.
const PH = {
  p1: { k: "receipt", n: "영수증.jpg", kb: 920, at: at(2026, 11, 27, 19, 12), task: "o1" },
  p2: { k: "board", n: "화이트보드 1.jpg", kb: 1840, at: at(2026, 12, 2, 11, 5), task: "t1" },
  p3: { k: "board2", n: "화이트보드 2.jpg", kb: 1710, at: at(2026, 12, 2, 11, 6), task: "t1" },
  p4: { k: "doc", n: "안건.png", kb: 640, at: at(2026, 12, 1, 9, 40), task: "t1" },
  p5: { k: "poster", n: "송년회 포스터.png", kb: 1320, at: at(2026, 11, 20, 13, 0), task: "n2" },
  p6: { k: "chat", n: "선물 목록 캡처.png", kb: 410, at: at(2026, 11, 30, 22, 15), task: "l1" },
  p7: { k: "doc2", n: "원천징수 영수증.jpg", kb: 780, at: at(2026, 11, 15, 10, 0), task: "l2" },
  p8: { k: "receipt2", n: "기부금 영수증.jpg", kb: 860, at: at(2026, 11, 15, 10, 2), task: "l2" },
  p9: { k: "doc3", n: "검진 결과.jpg", kb: 1050, at: at(2026, 11, 25, 16, 20), task: "h1" },
  p10: { k: "land", n: "단풍.jpg", kb: 2310, at: at(2026, 10, 12, 15, 30), task: "z1" },
  p11: { k: "land2", n: "바다.jpg", kb: 2150, at: at(2026, 10, 12, 17, 2), task: "z1" },
  p12: { k: "ticket", n: "기차표.png", kb: 380, at: at(2026, 10, 3, 9, 0), task: "z1" },
  p13: { k: "chat2", n: "김장 재료.png", kb: 350, at: at(2026, 11, 6, 20, 40), task: "z2" },
  p14: { k: "board3", n: "발표 흐름.jpg", kb: 1620, at: at(2026, 9, 14, 18, 0), task: "z3" },
  p15: { k: "land3", n: "성산 일출.jpg", kb: 48, at: at(2025, 7, 28, 5, 40), task: "y1", exp: true, local: true },
  p16: { k: "ticket2", n: "항공권.png", kb: 22, at: at(2025, 7, 20, 11, 0), task: "y1", exp: true, local: false },
  p17: { k: "receipt3", n: "수리 접수증.jpg", kb: 31, at: at(2025, 6, 3, 14, 10), task: "y2", exp: true, local: true },
  p18: { k: "poster2", n: "공연 포스터.png", kb: 40, at: at(2025, 5, 11, 12, 0), task: "y3", exp: true, local: false },
  // A photo just pasted into the memo (dstate=uploading|failed|quota|limit).
  pn: { k: "board3", n: "칠판.jpg", kb: 1530, at: at(2026, 12, 2, 14, 28), task: "t1", pending: true },
};
// Pictures pasted in a capture get the mock's sizes by name (예약 문자.png 210KB).
const PASTE_KB = { "예약 문자.png": 210, "공연 포스터.png": 1180, "칠판.jpg": 1530, "기차표.png": 360 };
const SECRET_CATS = new Set(["health"]);

const CATEGORIES = [
  { cid: "work", title: "업무", color: "#4fc3d9" },
  { cid: "home", title: "개인", color: "#44c98b" },
  { cid: "study", title: "공부", color: "#f2c14e" },
  { cid: "gym", title: "운동", color: "#ff9f5a" },
  { cid: "health", title: "건강", color: "#c58af9", secret: true, locked: true },
].map((c, i) => ({ secret: false, locked: false, ...c, created_at: day0(2026, 11, 1) + (i + 1) * 60000 }));

const TASKS = [
  { tid: "o1", title: "전기 요금 납부", cat: "home", due: at(2026, 11, 28, 18, 0), ph: ["p1"] },
  { tid: "t0", title: "연말 대청소", cat: "home", start: day0(2026, 11, 30), due: at(2026, 12, 3) },
  { tid: "t1", title: "팀 회의 회의록 정리", cat: "work", due: at(2026, 12, 2, 17, 0), memo: "화이트보드 사진 보고 정한 것만 추려서\n공유 폴더에 올리기.", ph: ["p2", "p3", "p4"] },
  { tid: "t2", title: "장보기 · 우유, 달걀", cat: "home", due: at(2026, 12, 2, 20, 0), repeat: "week" },
  { tid: "w1", title: "디자인 리뷰", cat: "work", due: at(2026, 12, 4, 10, 0) },
  { tid: "h1", title: "건강 검진 결과 확인", cat: "health", due: at(2026, 12, 5), ph: ["p9"] },
  { tid: "n1", title: "사내 세미나", cat: "work", start: day0(2026, 12, 7), due: at(2026, 12, 9) },
  { tid: "n2", title: "송년회", cat: "home", due: at(2026, 12, 11, 19, 0), important: true, ph: ["p5"] },
  { tid: "l1", title: "크리스마스 선물 사기", cat: "home", due: at(2026, 12, 20), memo: "조카 둘, 부모님", ph: ["p6"] },
  { tid: "l2", title: "연말 정산 서류 준비", cat: "work", start: day0(2026, 12, 28), due: at(2027, 1, 8), ph: ["p7", "p8"] },
  { tid: "x1", title: "읽을 책 목록 정리", cat: "study", due: null },
  { tid: "z2", title: "김장 재료 사기", cat: "home", due: at(2026, 11, 8), done: true, ph: ["p13"] },
  { tid: "z1", title: "가을 여행 계획", cat: "home", due: at(2026, 10, 10), done: true, ph: ["p10", "p11", "p12"] },
  { tid: "z3", title: "세미나 발표 준비", cat: "study", due: at(2026, 9, 18), done: true, ph: ["p14"] },
  { tid: "y1", title: "제주 여행", cat: "home", due: at(2025, 7, 30), done: true, ph: ["p15", "p16"] },
  { tid: "y2", title: "노트북 수리 맡기기", cat: "home", due: at(2025, 6, 5), done: true, ph: ["p17"] },
  { tid: "y3", title: "동아리 공연 홍보", cat: "study", due: at(2025, 5, 12), done: true, ph: ["p18"] },
];
const taskOf = (tid) => TASKS.find((t) => t.tid === tid);
const isSecret = (tid) => SECRET_CATS.has(taskOf(tid)?.cat);

// A row photo as main lists it (no keys).
function rowPhoto(id) {
  const p = PH[id];
  return { id, mime: /\.png$/.test(p.n) ? "image/png" : "image/jpeg", width: 2560, height: 1920, size: p.kb * KB, name: p.n, added_at: p.at,
    ...(p.exp ? { expired_at: at(2026, 8, 1, 3, 0) } : {}) };
}

// The tasks, in the shape appPreview's previewRows takes (+ photos).
export function photoPreviewView() {
  const tasks = TASKS.map((t) => ({
    tid: t.tid, title: t.title, due: t.due, start: t.start, cats: [t.cat], memo: t.memo, important: t.important, repeat: t.repeat,
    done: t.done, doneAt: t.done ? t.due : undefined, photos: (t.ph ?? []).map(rowPhoto),
  }));
  const subtasks = [["결정 사항 정리", true], ["담당자 표시", false], ["공유 폴더에 올리기", false]]
    .map(([title, done], i) => ({ sid: `ts${i}`, tid: "t1", title, done, done_at: done ? at(2026, 12, 2, 11, 30) : null, due_date: null, created_at: at(2026, 12, 1, 9, 0) + i * 1000 }));
  return { categories: CATEGORIES, tasks, subtasks };
}

const toDataUrl = (part) => {
  let text = "";
  const bytes = part.bytes;
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return `data:${part.mime};base64,${btoa(text)}`;
};

// IpcSender.photo for the preview. dstate=uploading|failed|quota|limit puts 칠판.jpg on 팀 회의 회의록
// 정리 in that state; full=1 fills the 1GB space.
export function installPhotoPreviewIpc(IpcSender, params = new URLSearchParams()) {
  const answer = (callback, data) => setTimeout(() => callback?.({ success: true, data }), 20);
  const refuse = (callback, code) => setTimeout(() => callback?.({ success: false, data: { code } }), 20);
  const listeners = new Set();
  const emit = (view) => listeners.forEach((fn) => fn(view));
  const pasted = new Map(); // id → { name, size, width, height, preview, full, added_at }
  const queue = new Map(); // photoId → state view
  let seq = 0, secretOpen = false;
  // Photos deleted in the preview (its task rows stay as they are; the gallery leaves them out).
  const removed = new Set();
  const settings = { copy: true, folder: "C:\\Users\\haneul\\Pictures\\Thread", defaultFolder: "C:\\Users\\haneul\\Pictures\\Thread", customFolder: false, attachAi: false, copyError: null };
  const dstate = params.get("dstate");
  if (["uploading", "failed", "quota", "limit"].includes(dstate)) {
    queue.set("pn", { photoId: "pn", taskId: "t1", state: dstate, code: dstate === "failed" ? "BLOB_UNAVAILABLE" : null, attempts: 1,
      ...(dstate === "uploading" ? { progress: 0.45 } : {}), photo: rowPhoto("pn") });
  }
  const pastedView = (id, extra) => {
    const p = pasted.get(id);
    return { photoId: id, attempts: 0, code: null, ...extra, photo: { id, mime: p.mime, width: p.width, height: p.height, size: p.size, name: p.name, added_at: p.added_at } };
  };
  const keep = (images) => images.map((image) => {
    const id = `s${++seq}`;
    pasted.set(id, { name: image.name, mime: image.full.mime, width: image.full.width, height: image.full.height,
      size: (PASTE_KB[image.name] ?? Math.round(image.full.bytes.length / KB)) * KB, preview: toDataUrl(image.preview), full: toDataUrl(image.full), added_at: Date.now() });
    return id;
  });
  // A memo paste goes up in a few steps, then is done (the preview's rows do not change).
  const upload = (id) => {
    let progress = 0;
    const step = () => {
      const view = queue.get(id);
      if (!view) return;
      progress = Math.min(1, progress + 0.2);
      const next = { ...view, state: progress < 1 ? "uploading" : "done", progress: progress < 1 ? progress : undefined };
      if (progress >= 1) queue.delete(id);
      else queue.set(id, next);
      emit(next);
      if (progress < 1) setTimeout(step, 600);
    };
    setTimeout(step, 400);
  };
  IpcSender.photo = {
    onState: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    states: (callback) => answer(callback, [...queue.values()].filter((v) => secretOpen || !isSecret(v.taskId))),
    stage: (images, _options, callback) => answer(callback, keep(images).map((id) => pastedView(id, { stageId: id, state: "ready" }))),
    add: (taskId, images, callback) => {
      const views = keep(images).map((id) => pastedView(id, { taskId, state: "queued" }));
      for (const view of views) { queue.set(view.photoId, view); upload(view.photoId); }
      answer(callback, views);
    },
    attach: (taskId, ids, callback) => answer(callback, ids.map((id) => pastedView(id, { taskId, state: "queued" }))),
    discard: (ids, callback) => { ids.forEach((id) => pasted.delete(id)); answer(callback, true); },
    remove: (_taskId, id, callback) => {
      if (queue.delete(id)) emit({ photoId: id, state: "removed" });
      removed.add(id);
      answer(callback, true);
    },
    purge: (items, callback) => answer(callback, { deleted: (items ?? []).length * 2, pending: 0 }),
    restore: (items, callback) => {
      const restored = (items ?? []).filter((it) => removed.delete(it.photoId)).map(({ taskId, photoId }) => ({ taskId, photoId }));
      answer(callback, { restored, failed: [] });
    },
    retry: (id, callback) => {
      const view = queue.get(id);
      if (view) { queue.set(id, { ...view, state: "queued", code: null }); emit(queue.get(id)); upload(id); }
      answer(callback, true);
    },
    image: (id, options, callback) => {
      const p = PH[id];
      if (p) {
        if (p.task && isSecret(p.task) && !secretOpen) return refuse(callback, "SECRET_LOCKED");
        const expired = !!p.exp, local = p.local !== false;
        const full = options?.variant === "full" && !(expired && !local);
        return answer(callback, { photoId: id, url: svgUrl(p.k), variant: full ? "full" : "preview", mime: "image/jpeg", width: full ? 2560 : 320, height: full ? 1920 : 240,
          name: p.n, size: p.kb * KB, expired, hasLocalOriginal: expired ? local : true });
      }
      const q = pasted.get(id);
      if (!q) return refuse(callback, "PHOTO_NOT_FOUND");
      const full = options?.variant === "full";
      return answer(callback, { photoId: id, url: full ? q.full : q.preview, variant: full ? "full" : "preview", mime: q.mime, width: q.width, height: q.height,
        name: q.name, size: q.size, expired: false, hasLocalOriginal: true });
    },
    download: (_id, _options, callback) => answer(callback, { saved: false }),
    gallery: (callback) => {
      const photos = Object.keys(PH).filter((id) => PH[id].task && !PH[id].pending && !removed.has(id)).map((id) => {
        const p = PH[id], t = taskOf(p.task);
        // Locked: a secret photo's place only.
        if (isSecret(t.tid) && !secretOpen) return { photoId: id, secret: true, locked: true, addedAt: p.at, size: p.kb * KB, expired: !!p.exp };
        return { photoId: id, taskId: t.tid, title: t.title, done: !!t.done, addedAt: p.at, mime: "image/jpeg", width: 2560, height: 1920, size: p.kb * KB,
          name: p.n, expired: !!p.exp, secret: isSecret(t.tid), hasLocalOriginal: p.exp ? p.local !== false : true, state: "synced", tasks: 1, taskIds: [t.tid] };
      }).sort((a, b) => b.addedAt - a.addedAt);
      answer(callback, { photos });
    },
    usage: (callback) => {
      const listed = Object.keys(PH).filter((id) => PH[id].task && !PH[id].pending && !removed.has(id));
      const used = params.get("full") === "1" ? GB : listed.reduce((sum, id) => sum + PH[id].kb * KB, 0);
      answer(callback, { used, limit: GB, blobCount: listed.length * 2, count: listed.length, expiredCount: listed.filter((id) => PH[id].exp).length, localOnly: 0, offline: false });
    },
    secretSession: (unlocked, callback) => { secretOpen = unlocked === true; answer(callback, { unlocked: secretOpen }); },
    sweep: (callback) => answer(callback, { expired: 0, deleted: 0, reuploaded: 0, repaired: 0, cacheRemoved: 0, tracked: 0 }),
    settings: (callback) => answer(callback, { ...settings }),
    setSettings: (patch, callback) => { Object.assign(settings, patch); answer(callback, { ...settings }); },
    folder: (action, callback) => answer(callback, action === "choose" ? { ...settings, changed: false } : { ...settings }),
  };
}
