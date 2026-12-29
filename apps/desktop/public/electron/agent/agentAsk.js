// What an AI app may not do on its own, asked of the user (#117.6): a call whose right is turned off for
// its connection, and a request for the secret categories. AgentHost waits here for the answer of a call;
// the window is agentAskWindow.js, over the AI app at the bottom right of the screen.
//
// A missing right is asked in the AI app's own chat where it can show a question (MCP elicitation, the
// helper does it), else in Thread's window. The AI app carries the answer from its chat, so it is
// believed only as far as that goes: for the one call it was about, never for reading (what was read
// cannot be taken back) and never for more rights. An answer faster than a person can read comes from
// a program (approve everything, or no way to show it), and then Thread's window asks. What that window
// answers comes from the user alone; more rights and secret categories need the user check on top.
//
// A call waits ASK_MS for the window. Then the AI app is told that the user has not answered yet, and the
// window stays: what is allowed then is good for the same call when the AI app sends it again. All of it
// is in memory only and goes with a lock. Nothing here is logged.
//
// request_secret_access must not tell the AI app whether there is anything secret. So its answer has
// always the same words, and it comes when the user is done with the window or after ASK_MS: a request
// the user does not see (refused within the hour, 요청 받지 않기) waits just as long as one they leave alone.
// And one they see only because there is a new secret category waits as if they had not seen it.
const { randomBytes } = require("node:crypto");
require("../e2ee/platform");
const { missing } = require("@thread/e2ee/src/agent");
const { oneLine, cut } = require("@thread/e2ee/src/agent/text");

// The helper gives up after 45 s and AI apps after 60 s; the change itself needs a moment too.
const ASK_MS = 38000;
// How long an open question of a chat, a window nobody answers and an allowed call that did not come
// again are kept.
const KEEP_MS = 10 * 60000;
const QUICK_MS = 1000;
// Windows of one connection that may wait, and after how many refusals it is not asked again for a while.
const MAX_ASKS = 5, MAX_REFUSED = 3, MAX_QUESTIONS = 16;
const SECRET_REFUSED_MS = 60 * 60000;
// How long the names of the secret categories stay on the screen, and may be allowed, after the user check.
const CHECKED_MS = 5 * 60000;
const IN_CHAT = 10, TITLE_IN_CHAT = 80, IN_WINDOW = 50;

const elapsed = () => performance.now();
const token = () => randomBytes(16).toString("hex");
// The same call again: ids in another order are the same.
const keyOf = (connection, tool, input) => JSON.stringify([connection, tool, { ...input, ...Object.fromEntries(["task_ids", "subtask_ids"].filter((name) => input[name]).map((name) => [name, [...input[name]].sort()])) }]);

/* ------------------------------ The words ------------------------------ */
// [what, the question of the chat, what the AI app is about to do, icon]
const ACTS = {
  create_tasks: (n) => [`할 일 ${n}개를`, "추가할까요?", "추가하려고 해요", "add"],
  update_tasks: (n) => [`할 일 ${n}개를`, "고칠까요?", "고치려고 해요", "edit"],
  complete_tasks: (n, input) => (input.done === false ? [`할 일 ${n}개의 완료를`, "취소할까요?", "취소하려고 해요", "edit"] : [`할 일 ${n}개를`, "완료할까요?", "완료하려고 해요", "done"]),
  update_subtasks: () => ["하위 할 일을", "바꿀까요?", "바꾸려고 해요", "edit"],
  create_category: () => ["카테고리를", "추가할까요?", "추가하려고 해요", "add"],
  update_category: () => ["카테고리를", "고칠까요?", "고치려고 해요", "edit"],
  reorder_categories: () => ["카테고리 순서를", "바꿀까요?", "바꾸려고 해요", "edit"],
  undo_change: () => ["전에 바꾼 것을", "되돌릴까요?", "되돌리려고 해요", "undo"],
  delete_tasks: (n) => [`할 일 ${n}개를`, "지울까요?", "지우려고 해요", "delete"],
  delete_subtasks: (n) => [`하위 할 일 ${n}개를`, "지울까요?", "지우려고 해요", "delete"],
  delete_category: () => ["카테고리를", "지울까요?", "지우려고 해요", "delete"],
  list_categories: () => ["카테고리를", "읽을까요?", "읽으려고 해요", "read"],
};
const actOf = (tool, what, input) => (ACTS[tool] ?? (() => ["할 일을", "읽을까요?", "읽으려고 해요", "read"]))(what.count, input);
const RIGHTS = { read: "읽기", write: "추가·수정", delete: "삭제" };
const namesOf = (lacks) => lacks.map((right) => RIGHTS[right]).join(", ");
// 읽기, 추가·수정, 삭제: only the second ends in a consonant.
const offLine = (lacks) => `이 연결은 ${namesOf(lacks)}${lacks.at(-1) === "write" ? "이" : "가"} 꺼져 있어요.`;
function laterLine(tool, lacks) {
  if (tool === "delete_category") return "카테고리에 있던 할 일은 남아요.";
  if (lacks.includes("delete")) return "지운 것은 14일 동안 되돌릴 수 있어요.";
  if (lacks.includes("read")) return "읽은 내용은 AI 앱을 만든 회사로 전송돼요.";
  return tool === "undo_change" ? "" : "바꾼 것은 14일 동안 되돌릴 수 있어요.";
}
const sentences = (...parts) => parts.filter(Boolean).join(" ");

function chatText(tool, input, lacks, what) {
  const [object, question] = actOf(tool, what, input), shown = what.items.slice(0, IN_CHAT), rest = what.count - shown.length;
  return [
    `Thread가 물어봐요: ${object} ${question}`,
    ...shown.map(({ title }) => `• ${cut(title, TITLE_IN_CHAT)}`), ...(shown.length && rest > 0 ? [`외 ${rest}개`] : []),
    sentences(offLine(lacks), "허용하면 이번 한 번만 해요.", laterLine(tool, lacks)),
  ].join("\n");
}

/* ------------------------------ The questions ------------------------------ */
class AgentAsk {
  // service: AgentService, for the open vault, the user check and the connections.
  // show(): something else is to be shown, or nothing any more (AgentService puts it on the screen).
  constructor(service, show) {
    this.service = service;
    this.show = show;
    this.questions = new Map(); // token -> { key, lacks, at, since }: open in a chat
    this.passes = new Map(); // key -> { lacks, at }: allowed once and not used yet
    this.refusals = new Map(); // connection id -> [when]
    this.quiet = new Map(); // connection id -> { until, nothing }: no request for secret categories; outlives a lock
    this.asks = []; // what Thread's window asks, one after another
    this.shown = null;
  }
  now() { return this.service.now(); }
  fresh(at, ms = KEEP_MS) { return Math.abs(this.now() - at) < ms; }

  /* ---------------- For AgentHost ---------------- */

  // A call brings a no from the chat. It is one whatever happened meanwhile: the right may be on by now, or
  // the question forgotten. Only one that came too fast for a person goes on, to Thread's window, and only
  // while there is something to ask. Returns the code of the answer, or null.
  saidNo({ row, tool, input, lacks, asked }) {
    if (!["decline", "cancel"].includes(asked.action)) return null;
    const key = keyOf(row.id, tool, input), question = this.questions.get(asked.token);
    if (lacks.length && question?.key === key && elapsed() - question.since < QUICK_MS) return null;
    this.questions.delete(asked.token);
    this.passes.delete(key);
    this.refuse(row.id);
    return asked.action === "decline" ? "refused_by_user" : "closed_by_user";
  }
  // A call lacks rights. what: outline() of it. chat: the AI app can show a question. asked: { token,
  // action } when it brings the answer to one. Resolves with { ask: { token, message } } for the chat,
  // { pass() } (the rights for this call, for as long as nobody used them; spent() when it is made), or
  // { code } with why not. Throws what the call would answer when it cannot work any more.
  async right({ row, tool, input, lacks, what, chat = false, asked = null, signal }) {
    const key = keyOf(row.id, tool, input), go = { pass: () => this.passFor(key), spent: () => this.passes.delete(key) };
    // A window that asks this already stays the place for it.
    let inWindow = !chat || lacks.includes("read") || this.asks.some((one) => one.key === key);
    if (asked) {
      const question = this.questions.get(asked.token);
      if (question?.key === key && this.fresh(question.at)) {
        this.questions.delete(asked.token);
        if (asked.action !== "accept" || elapsed() - question.since < QUICK_MS) inWindow = true;
        else this.passes.set(key, { lacks: question.lacks, at: this.now() });
      }
    }
    // Good only for what the user was told: a right turned off since then is asked again.
    if (lacks.every((right) => this.passFor(key).includes(right))) {
      const left = this.asks.find((one) => one.key === key && !one.waiting.size && !one.begun);
      if (left) this.remove(left); // asked and allowed elsewhere
      return go;
    }
    if (this.refusedOften(row.id)) return { code: "refused_often" };
    if (!inWindow) {
      const id = token();
      this.questions.set(id, { key, lacks, at: this.now(), since: elapsed() });
      const mine = [...this.questions].filter(([, question]) => JSON.parse(question.key)[0] === row.id);
      if (mine.length > MAX_QUESTIONS) this.questions.delete(mine[0][0]);
      return { ask: { token: id, message: chatText(tool, input, lacks, what) } };
    }
    let ask = this.asks.find((one) => one.key === key);
    if (!ask) {
      if (this.asks.filter((one) => one.connection === row.id && one.kind === "right").length >= MAX_ASKS) return { code: "asking_already" };
      ask = this.add({ kind: "right", key, connection: row.id, tool, input, lacks });
    }
    ask.what = what;
    const answer = await this.wait(ask, signal);
    if (answer instanceof Error) throw answer;
    return answer === "go" ? go : { code: answer };
  }
  passFor(key) {
    const pass = this.passes.get(key);
    if (pass && this.fresh(pass.at)) return pass.lacks;
    this.passes.delete(key);
    return [];
  }

  // request_secret_access. Resolves when the AI app may be answered, with nothing that tells why.
  async secret({ row, reason, signal }) {
    const begun = elapsed();
    if (this.quiet.has(row.id)) { const { until } = this.quiet.get(row.id); if (this.now() >= until || until - this.now() > SECRET_REFUSED_MS) this.quiet.delete(row.id); }
    const quiet = this.quiet.get(row.id), slow = !!quiet?.nothing;
    if (row.ask === false || (quiet && !(slow && this.offer(row).some((category) => !category.had)))) return void await this.wait(null, signal);
    const ask = this.asks.find((one) => one.kind === "secret" && one.connection === row.id) ?? this.add({ kind: "secret", key: null, connection: row.id, reason: oneLine(reason) });
    const answer = await this.wait(ask, signal);
    // Not after a full wait: even an empty timer more could be measured.
    if (slow && answer !== "allowed" && answer !== "not_allowed_yet") await this.wait(null, signal, Math.max(0, this.askMs() - (elapsed() - begun)));
  }

  /* ---------------- Waiting ---------------- */

  add(ask) {
    Object.assign(ask, { id: token(), waiting: new Set(), late: false, begun: false });
    this.asks.push(ask);
    return ask;
  }
  askMs() { return this.service.options.askMs ?? ASK_MS; }
  // Resolves with the answer, or with "not_allowed_yet" after ASK_MS: then the window stays for a while.
  wait(ask, signal, ms = this.askMs()) {
    return new Promise((resolve) => {
      const done = (answer) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", gone);
        ask?.waiting.delete(done);
        resolve(answer);
      };
      const late = () => { done("not_allowed_yet"); if (ask && !ask.waiting.size && this.asks.includes(ask)) this.keep(ask); };
      // The AI app took its call back or was closed: nothing left to ask. But a window the user is typing
      // the password in must not go: the rest of it would land in whatever is behind.
      const gone = () => { done("gone"); if (!ask || ask.waiting.size || ask.late || !this.asks.includes(ask)) return; if (ask.begun) this.keep(ask); else this.remove(ask); };
      const timer = setTimeout(late, ms);
      if (signal?.aborted) return gone();
      signal?.addEventListener("abort", gone);
      if (!ask) return;
      clearTimeout(ask.expiry);
      ask.late = false;
      ask.waiting.add(done);
      this.changed();
    });
  }
  keep(ask) {
    ask.late = true;
    ask.expiry = setTimeout(() => { if (ask.late) this.remove(ask); }, KEEP_MS);
    ask.expiry.unref?.();
    this.changed();
  }
  remove(ask, answer = "gone") {
    clearTimeout(ask.expiry);
    clearTimeout(ask.hide);
    this.asks = this.asks.filter((one) => one !== ask);
    for (const done of [...ask.waiting]) done(answer);
    this.changed();
  }
  // Thread was locked, or the switch went off.
  clear() {
    this.questions.clear();
    this.passes.clear();
    this.refusals.clear();
    for (const ask of this.asks) { clearTimeout(ask.expiry); clearTimeout(ask.hide); for (const done of [...ask.waiting]) done("gone"); }
    this.asks = [];
    this.changed();
  }
  // The connection was cut.
  forget(connection) {
    const mine = (key) => JSON.parse(key)[0] === connection;
    for (const [id, question] of this.questions) if (mine(question.key)) this.questions.delete(id);
    for (const key of this.passes.keys()) if (mine(key)) this.passes.delete(key);
    this.refusals.delete(connection);
    this.quiet.delete(connection);
    this.dropSecret(connection);
    for (const ask of this.asks.filter((one) => one.connection === connection)) this.remove(ask);
  }
  dropSecret(connection) { for (const ask of this.asks.filter((one) => one.kind === "secret" && one.connection === connection)) this.remove(ask, "done"); }
  // The rights of a connection were changed: calls that lack nothing any more go on, others may lack more.
  rightsChanged(row) {
    for (const ask of this.asks.filter((one) => one.connection === row.id && one.kind === "right")) {
      ask.lacks = missing(ask.tool, row);
      if (ask.lacks.length) this.look(ask); else this.remove(ask, "go");
    }
    this.changed();
  }
  // Tasks, categories or the secret lock changed: what the window shows is of now, and a call that cannot
  // work any more is not asked.
  rowsChanged() {
    if (!this.asks.length) return;
    for (const ask of this.asks.filter((one) => one.kind === "right")) this.look(ask);
    this.changed();
  }
  look(ask) {
    try { ask.what = this.service.vault().preview(ask.connection, ask.tool, ask.input, ask.lacks, this.now()); }
    catch (error) {
      if (!error?.agent) return;
      if (!ask.begun) return this.remove(ask, error);
      // As in wait(): the window stays, without what it was about.
      ask.what = { ...ask.what, items: [] };
      for (const done of [...ask.waiting]) done(error);
      if (!ask.late) this.keep(ask);
    }
  }
  refuse(connection) { this.refusals.set(connection, [...(this.refusals.get(connection) ?? []).filter((at) => this.fresh(at)), this.now()]); }
  refusedOften(connection) { return (this.refusals.get(connection) ?? []).filter((at) => this.fresh(at)).length >= MAX_REFUSED; }

  /* ---------------- For the window ---------------- */

  // The window stays with what it shows until that is answered. Only one that nobody waits for and the
  // user has not touched gives way to a newer one.
  current() {
    if (!this.asks.includes(this.shown) || (this.shown.late && !this.shown.begun)) this.shown = this.asks.find((ask) => !ask.late) ?? this.asks[0] ?? null;
    return this.shown;
  }
  changed() { this.show(this.current()); }
  // What the window shows, or null.
  view() {
    const ask = this.current(), row = ask && this.service.vault().connection(ask.connection);
    if (!row) return null;
    const { subject } = require("./agentService"), base = { id: ask.id, kind: ask.kind, late: ask.late };
    if (ask.kind === "secret") return { ...base, checked: this.fresh(ask.checked, CHECKED_MS), ...(this.fresh(ask.checked, CHECKED_MS) ? { categories: this.offer(row) } : {}), name: row.name, title: `${subject(row.name)} 비밀 카테고리를 보게 해 달라고 요청했어요`, reason: ask.reason };
    const [object, , plan, icon] = actOf(ask.tool, ask.what, ask.input), open = this.service.secretOpen(), items = ask.what.items.slice(0, IN_WINDOW), again = ask.lacks.includes("read") ? row.grants.length : 0;
    return {
      ...base, icon, title: `${subject(row.name)} ${object} ${plan}`, note: sentences(offLine(ask.lacks), laterLine(ask.tool, ask.lacks)),
      // Of a task that Thread's own secret lock hides, neither the title nor the date.
      items: items.map(({ title, due, secret, category }) => (secret && !open ? { title: null, ...(category ? { category } : {}) } : { title, ...(due === undefined ? {} : { due }) })), more: items.length ? ask.what.count - items.length : 0,
      always: sentences(`이 연결의 ${namesOf(ask.lacks)} 권한을 켜요.`, again && `전에 허용한 비밀 카테고리 ${again}개도 다시 보여요.`, "설정에서 끌 수 있어요"),
    };
  }
  // The secret categories, and which of them the connection sees already.
  offer(row) { return this.service.secretCategories().map(({ id, title, color }) => ({ id, title, color, had: row.grants.includes(id) })); }

  // The user's answer in the window: { id, answer, password?, categories? }. Returns { done: true }, the
  // categories to pick from after "check", or what is missing for the user check: { password: true },
  // { wrong: true }, { busy: true }, { cancelled: true }, { failed: true }, { again: true } when that was
  // too long ago.
  async answer(input) {
    const ask = this.asks.find((one) => one.id === input?.id), { service } = this;
    if (!ask) return { done: true }; // answered, locked or taken back meanwhile
    const row = service.known(ask.connection), { answer } = input;
    // A no also ends what was allowed before for this call and not used yet.
    if (ask.kind === "right" && ["later", "deny"].includes(answer)) this.passes.delete(ask.key);
    if (answer === "later") {
      if (ask.kind === "secret") this.hush(row.id, KEEP_MS); else this.refuse(row.id);
      this.remove(ask, "closed_by_user");
    } else if (answer === "deny") {
      if (ask.kind === "secret") this.hush(row.id); else this.refuse(row.id);
      this.remove(ask, "refused_by_user");
    } else if (ask.kind === "right" && answer === "once") {
      this.passes.set(ask.key, { lacks: ask.lacks, at: this.now() });
      this.remove(ask, "go");
    } else if (ask.kind === "right" && answer === "always") {
      const lacks = ask.lacks, checked = await this.check(ask, input, `${row.name}의 권한을 늘리려면 확인이 필요해요.`);
      if (checked !== true) return checked;
      if (String(ask.lacks) !== String(lacks)) return { cancelled: true }; // the settings were changed meanwhile, and the window says so
      service.widen(row.id, ask.lacks);
    } else if (ask.kind === "secret" && answer === "check") {
      // Whether there are any is the user's own knowledge, but not everybody's at the PC.
      const checked = await this.check(ask, input, "비밀 카테고리 요청을 보려면 확인이 필요해요.");
      if (checked !== true) return checked;
      ask.checked = this.now();
      clearTimeout(ask.hide);
      ask.hide = setTimeout(() => { ask.checked = null; this.changed(); }, CHECKED_MS);
      ask.hide.unref?.();
      return { categories: this.offer(service.known(row.id)) };
    } else if (ask.kind === "secret" && ask.checked !== undefined && ["allow", "done"].includes(answer) && !this.fresh(ask.checked, CHECKED_MS)) {
      ask.checked = null;
      this.changed();
      return { again: true };
    } else if (ask.kind === "secret" && ask.checked && answer === "allow") {
      service.grant(row.id, input.categories);
      this.quiet.delete(row.id);
      this.remove(ask, "allowed");
    } else if (ask.kind === "secret" && ask.checked && answer === "done") {
      this.hush(row.id, SECRET_REFUSED_MS, true);
      this.remove(ask, "done");
    } else throw Error("INVALID_AGENT_INPUT");
    return { done: true };
  }
  // nothing: there was nothing left to allow, so the first new secret category ends it.
  hush(connection, ms = SECRET_REFUSED_MS, nothing = false) { this.quiet.set(connection, { until: this.now() + ms, nothing }); }
  async check(ask, input, why) {
    const { service } = this, entry = service.current(), password = input.password;
    input.password = undefined;
    ask.begun = true;
    const answer = await service.checkUser(password === undefined ? { method: "os" } : { method: "password", password }, why);
    if (service.opened() !== entry || !this.asks.includes(ask)) return { done: true };
    if (answer?.verified === true) return true;
    const code = answer?.code;
    if (code === "BUSY" || code === "OS_AUTH_BUSY") return { busy: true };
    if (password !== undefined) return { wrong: true };
    if (code === "OS_AUTH_CANCELLED") return { cancelled: true };
    return answer?.passwordAvailable ? { password: true } : { failed: true };
  }
}

module.exports = { AgentAsk, ASK_MS, KEEP_MS, QUICK_MS, MAX_ASKS, MAX_REFUSED, SECRET_REFUSED_MS, CHECKED_MS, chatText };
