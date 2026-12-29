// 설정 > MCP in main (#117): the switch, the connections and what the window hears of them. The
// window asks through agent/* (request) and gets agent/state, agent/changes and agent/open back.
// Rights are kept only in the vault (AgentVault, agentVault.js); the pipe is AgentHost (agentHost.js).
//
// What widens access needs the user: main checks it itself (workspace.verifyUser) and answers with a
// ticket for one purpose, and for one connection where there is one. A ticket lives in memory, for ten
// minutes from its last use, in the vault that was open then; a lock drops them all. The window can
// repeat an action with it as long as its dialog is open.
//
// A request for the secret categories (request_secret_access) waits here, in memory only. The AI app
// always gets the same answer, so nothing here may depend on it the other way round either.
// Nothing here is logged.
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { AgentHost, HELPER } = require("./agentHost");
const { oneLine } = require("@thread/e2ee/src/agent/text");

const ACTIONS = ["state", "verify", "release", "switch", "connect", "update", "cut", "activity", "undo", "clear", "answer"];
// Codes the window may see; anything else is AGENT_FAILED.
const CODES = new Set([
  "INVALID_AGENT_INPUT", "VAULT_LOCKED", "VAULT_BUSY", "AGENT_OFF", "AGENT_CHECK_NEEDED", "AGENT_NOT_FOUND", "AGENT_TOO_MANY",
  "AGENT_FOLDER_OPEN", "AGENT_HELPER_MISSING", "AGENT_PIPE_FAILED", "AGENT_READONLY", "CHANGE_REVEALS",
]);
// The open vault is gone or another one, whatever the vault code calls it.
const GONE = new Set(["VAULT_SESSION_CHANGED", "VAULT_SESSION_CLOSED", "VAULT_NOT_ENABLED", "AUTH_REQUIRED"]);
// What a check can be for, and whether it is about one connection.
const PURPOSES = { on: false, connect: false, rights: true, secret: true, request: true };
const APPS = { claude: "Claude Code", codex: "Codex", desktop: "Claude Desktop", other: "새 연결" };
const RIGHTS = ["read", "write", "delete"];
const TICKET_MS = 10 * 60000, TICKETS = 20, REFUSED_MS = 60 * 60000, DAY_MS = 86400000, STATE_MS = 200;
const MAX_CONNECTIONS = 20, MAX_NAME = 40, MAX_ACTIVITY = 500, ACTIVITY = 20;
const ID = /^[A-Za-z0-9_-]{1,100}$/, TICKET = /^[0-9a-f]{32}$/;

const invalid = () => Error("INVALID_AGENT_INPUT");
const plain = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const ids = (value, max) => {
  if (!Array.isArray(value) || value.length > max || value.some((id) => typeof id !== "string" || !ID.test(id))) throw invalid();
  return [...new Set(value)];
};
// The three rights as they may stand together: something at all, and deleting only with reading.
function rightsOf(value) {
  if (RIGHTS.some((right) => typeof value[right] !== "boolean")) throw invalid();
  if ((!value.read && !value.write) || (value.delete && !value.read)) throw invalid();
  return { read: value.read, write: value.write, delete: value.delete };
}
// 22 characters. It becomes an argument of a command, so it must not look like an option.
function newId() {
  for (;;) {
    const id = randomBytes(16).toString("base64url");
    if (/^[A-Za-z0-9]/.test(id)) return id;
  }
}
// A name with 이 or 가, as the window says it: a copy of endsClosed and subjectParticle in
// src/molecules/pickers/deleteConfirm.js, which main cannot load. A test compares the two.
function endsClosed(name) {
  const tail = name.replace(/[^가-힣A-Za-z0-9]+$/, ""), last = tail.slice(-1), code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 > 0;
  if (/[0-9]/.test(last)) return "013678".includes(last);
  if (/(^|[^A-Za-z]|[A-Z])[A-Z]$/.test(tail)) return /[LMNR]/.test(last);
  return /([lmn]|ng|(^|[^aeiou])([aeiou]|oo)(pp|ck|tt|[pkt]))$/i.test(tail);
}
const subject = (name) => name + (endsClosed(name) ? "이" : "가");

// Where the helper lives. The folder does not change with the version: AI apps keep the path. The
// development app has its own folder and name, so both can be registered next to each other.
function places() {
  const { app } = require("electron"), home = app.getPath("home"), dev = !app.isPackaged;
  return {
    folder: path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), dev ? "Thread-dev" : "Thread", "agent"),
    source: dev ? path.resolve(__dirname, "../../resources/native", HELPER) : path.join(process.resourcesPath, "resources/native", HELPER),
    server: dev ? "thread-dev" : "thread", home,
  };
}

class AgentService {
  // options, for tests: places, settings(), saveAccess(on), vault, electron(), now() and what AgentHost takes.
  constructor(workspace, options = {}) {
    this.workspace = workspace;
    this.options = options;
    this.now = options.now ?? Date.now;
    this.tickets = new Map(); // ticket -> { purpose, connection, entry, at, newId?, made? }
    this.requests = new Map(); // connection id -> { reason, at }
    this.refused = new Map(); // connection id -> when the user refused; outlives a lock
    this.notes = new Map(); // connection id -> Notification: Electron drops one that nobody holds
    this.sent = null; // the last agent/state, as JSON
    this.sentAt = -Infinity;
    this.afterLock = false;
    this.tidied = null; // { entry, at } of the last cleaning
  }
  runtime() { return this.workspace.runtime(); }
  settings() { return this.options.settings?.() ?? require("../modules/appSettings").getSettings(); }
  saveAccess(on) { return this.options.saveAccess ? this.options.saveAccess(on) : require("../modules/appSettings").setAgentAccess(on); }
  on() { return this.settings().agentAccess === true; }
  places() { return this.where ??= this.options.places ?? places(); }
  vault() { return this.store ??= this.options.vault ?? new (require("./agentVault").AgentVault)(this.workspace); }
  host() {
    return this.pipe ??= new AgentHost({
      ...this.options.host, now: this.now, folder: this.places().folder, source: this.places().source, vault: this.vault(), whyClosed: () => this.whyClosed(),
      events: {
        used: () => { this.tidy(); this.stateSoon(); },
        changed: ({ change, undone }) => { this.send("agent/changes", { added: undone ? [] : [change], updated: undone ? [change] : [] }); this.stateSoon(); },
        full: () => this.stateSoon(),
        limited: (until) => { this.stateSoon(); setTimeout(() => this.stateSoon(), until - this.now() + 50).unref?.(); },
        asked: (row, reason) => this.asked(row.id, reason),
      },
    });
  }

  // The open vault of the signed-in account, or null.
  opened() {
    const entry = this.workspace.active;
    return entry && entry.unlocked && entry.applicationActive && entry.uid === this.runtime().getAccount() ? entry : null;
  }
  current() {
    const entry = this.opened();
    if (!entry) throw Error("VAULT_LOCKED");
    return entry;
  }
  // Why an AI app gets nothing. From main's record of the sign-in and not from who is current: before
  // the window has loaded nobody is, and after signing out it is the account that left. Many calls can
  // ask at once; they share one look.
  whyClosed() {
    return this.asking ??= (async () => {
      try {
        const { signedIn, getAccount } = this.runtime();
        return signedIn && await signedIn(getAccount() || this.workspace.leftAccount || null) === false ? "signed_out" : "locked";
      } catch { return "locked"; }
    })().finally(() => { this.asking = null; });
  }

  /* ------------------------------ Hooks of the app and the vault ------------------------------ */
  // The app starts. Nothing waits for it and nothing it does can stop the start.
  start() {
    try {
      if (!this.on()) return Promise.resolve();
      return this.host().start().then(() => this.stateSoon());
    } catch { return Promise.resolve(); }
  }
  // The app ends (workspaceService saveBeforeExit), in one go.
  closing() {
    this.dropRequests();
    this.pipe?.quit();
  }
  // The vault locked: a screen lock, by hand, signing out, another or a deleted account.
  locked() {
    this.tickets.clear();
    this.dropRequests();
    this.pipe?.refuseWaiting("locked");
    this.afterLock = true;
    this.stateSoon();
  }
  // The visible rows of the open vault changed (applicationRouting publish), also right after it
  // opened: a category that is not secret any more has to be allowed again. Never breaks a publish.
  rowsChanged(entry) {
    if (!entry || entry !== this.opened()) return;
    try { this.vault().keepGrants(); } catch { /* every read and change does it again */ }
    this.tidy(entry);
    this.stateSoon();
  }
  // What is older than 14 days goes when the vault opens and then once a day.
  tidy(entry = this.opened()) {
    if (!entry) return;
    const now = this.now(), last = this.tidied;
    if (last?.entry === entry && Math.abs(now - last.at) < DAY_MS) return;
    this.tidied = { entry, at: now };
    // Not inside the publish that called: it may be many rows.
    setTimeout(() => { try { if (this.opened() === entry) { this.vault().expire(this.now()); this.stateSoon(); } } catch { this.tidied = null; } }, 0);
  }

  /* ------------------------------ What the window hears ------------------------------ */
  window() {
    const window = this.runtime().getWindow?.();
    return window && !window.isDestroyed?.() ? window : null;
  }
  // On the screen at all: not in the tray and not minimised. The window cannot tell by itself.
  seen() {
    const window = this.window();
    if (window && this.watched !== window) {
      this.watched = window;
      for (const event of ["show", "hide", "minimize", "restore"]) window.on?.(event, () => this.stateSoon());
    }
    return !!window && window.isVisible?.() !== false && window.isMinimized?.() !== true;
  }
  view() {
    const { folder, server, home } = this.places(), on = this.on();
    const view = {
      on, problem: on ? this.pipe?.problem ?? null : null, locked: true, visible: this.seen(),
      server, helper: path.join(folder, HELPER), home, connections: [], requests: [],
    };
    if (!this.opened()) return view;
    const vault = this.vault();
    try {
      const connections = vault.connections().map((row) => ({ ...row, limited: this.pipe?.limitedUntil(row.id) ?? null, full: vault.full(row.id) }));
      const requests = [...this.requests].map(([id, { reason, at }]) => ({ id, reason, at }));
      return { ...view, locked: false, connections, requests };
    } catch (error) {
      if (error?.message === "VAULT_LOCKED" || GONE.has(error?.message)) return view;
      throw error;
    }
  }
  // The view as an answer. An event that says the same as the last one is not sent; so when the window
  // hears something else here in between, the next event counts again.
  viewNow() {
    const view = this.view();
    if (JSON.stringify(view) !== this.sent) this.sent = null;
    return view;
  }
  // The answer to an action that changed something: other parts of the window hear it as well.
  changedView() { this.stateSoon(); return this.viewNow(); }
  stateSoon() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try { this.sendState(); } catch { /* the window asks for its state itself when it needs it */ }
    }, Math.max(0, STATE_MS - (performance.now() - this.sentAt)));
    this.timer.unref?.();
  }
  sendState() {
    if (!this.opened() && !this.afterLock) return;
    this.afterLock = false;
    const view = this.view(), text = JSON.stringify(view);
    if (text === this.sent || !this.post("agent/state", view)) return;
    this.sent = text;
    this.sentAt = performance.now();
  }
  send(topic, data) { return !!this.opened() && this.post(topic, data); }
  post(topic, data) {
    try {
      const window = this.window();
      if (!window) return false;
      window.webContents.send(topic, null, { success: true, data });
      return true;
    } catch { return false; }
  }

  /* ------------------------------ Requests for the secret categories ------------------------------ */
  // reason: cleaned and at most 200 characters long already (packages/e2ee/src/agent/input.js).
  asked(id, reason) {
    try {
      const row = this.opened() && this.vault().connection(id), now = this.now();
      if (!row || row.ask === false || this.requests.has(id)) return;
      if (this.refused.has(id) && Math.abs(now - this.refused.get(id)) < REFUSED_MS) return;
      this.requests.set(id, { reason: oneLine(reason), at: now });
      this.stateSoon();
      if (!this.seen()) this.notify(id, row.name);
    } catch { /* the AI app is told the same either way */ }
  }
  dropRequest(id) {
    this.requests.delete(id);
    const note = this.notes.get(id);
    this.notes.delete(id);
    try { note?.close?.(); } catch { /* it is gone already */ }
  }
  dropRequests() { for (const id of [...this.requests.keys(), ...this.notes.keys()]) this.dropRequest(id); }
  // Only while nobody can see the window. It says who asks, never what there is to see.
  notify(id, name) {
    const { Notification } = this.options.electron?.() ?? require("electron");
    if (!Notification?.isSupported?.()) return;
    const note = new Notification({ title: `${subject(name)} 비밀 카테고리를 보게 해 달라고 요청했어요`, body: "눌러서 Thread에서 확인해 주세요." });
    const done = () => { if (this.notes.get(id) === note) this.notes.delete(id); };
    this.notes.set(id, note);
    note.on("click", () => { done(); this.open(id); });
    note.on("close", done);
    note.show();
  }
  open(id) {
    const window = this.window();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    if (this.requests.has(id)) this.send("agent/open", { id });
  }

  /* ------------------------------ Tickets ------------------------------ */
  // Throws AGENT_CHECK_NEEDED unless the user was checked for just this, in this vault, not long ago.
  need(ticket, purposes, connection = null) {
    const found = typeof ticket === "string" ? this.tickets.get(ticket) : null, now = this.now();
    if (!found || found.entry !== this.opened() || Math.abs(now - found.at) >= TICKET_MS) {
      this.tickets.delete(ticket);
      throw Error("AGENT_CHECK_NEEDED");
    }
    if (!purposes.includes(found.purpose) || found.connection !== connection) throw Error("AGENT_CHECK_NEEDED");
    found.at = now;
    return found;
  }
  async verify(input) {
    if (!plain(input) || !Object.hasOwn(PURPOSES, input.purpose) || !["os", "password"].includes(input.method)) throw invalid();
    const { purpose, method } = input, entry = this.current(), connection = PURPOSES[purpose] ? this.known(input.connection).id : null;
    // Not worth a question to the user when it cannot be done afterwards.
    if (purpose === "connect") this.mayConnect();
    if (purpose === "request" && !this.requests.has(connection)) throw Error("AGENT_NOT_FOUND");
    const asked = { method, password: input.password };
    input.password = undefined;
    const answer = await this.workspace.verifyUser(asked, { reason: typeof input.why === "string" ? oneLine(input.why) : undefined });
    if (answer?.verified !== true) return answer;
    if (this.opened() !== entry) throw Error("VAULT_LOCKED"); // locked while the question was open
    const ticket = randomBytes(16).toString("hex"), made = purpose === "on" || purpose === "connect" ? { newId: newId() } : {};
    this.tickets.set(ticket, { purpose, connection, entry, at: this.now(), ...made });
    if (this.tickets.size > TICKETS) this.tickets.delete(this.tickets.keys().next().value);
    return { verified: true, ticket, ...made };
  }

  /* ------------------------------ The connections ------------------------------ */
  known(id) {
    if (typeof id !== "string" || !ID.test(id)) throw invalid();
    const row = this.vault().connection(id);
    if (!row) throw Error("AGENT_NOT_FOUND");
    return row;
  }
  // It can only be used while the feature runs, and the command names a helper that has to be there.
  mayConnect() {
    if (!this.on()) throw Error("AGENT_OFF");
    if (this.pipe?.problem) throw Error(this.pipe.problem);
    if (this.vault().connections().length >= MAX_CONNECTIONS) throw Error("AGENT_TOO_MANY");
  }
  freeName(app, id) {
    const taken = new Set(this.vault().connections().filter((row) => row.id !== id).map((row) => row.name));
    for (let n = 1; ; n++) {
      const name = n === 1 ? APPS[app] : `${APPS[app]} ${n}`;
      if (!taken.has(name)) return name;
    }
  }
  // Those of the given categories that are secret now. The others are left out without a word.
  secretOf(entry, value) {
    if (!Array.isArray(value) || value.length > 1000) throw invalid();
    const secret = this.workspace.photoService().lists(entry).categories.filter((category) => category.secret === true).map((category) => category.cid);
    return secret.filter((id) => value.includes(id));
  }
  // The first copy of a command makes its connection; until the AI app comes in, another copy from the
  // same dialog changes it. After that this ticket changes nothing any more.
  connect(input) {
    if (!plain(input) || !Object.hasOwn(APPS, input.app)) throw invalid();
    const rights = rightsOf(input), { app } = input, vault = this.vault();
    this.current();
    if (!this.on()) throw Error("AGENT_OFF");
    const ticket = this.need(input.ticket, ["on", "connect"]), row = vault.connection(ticket.newId);
    if (row) {
      if (row.client || row.lastUsedAt) return this.viewNow();
      vault.putConnection({ ...row, ...rights, ...(row.app === app ? {} : { app, name: this.freeName(app, row.id) }) });
    } else {
      if (ticket.made) throw Error("AGENT_NOT_FOUND"); // cut meanwhile: one check, one connection
      this.mayConnect();
      vault.putConnection({ id: ticket.newId, name: this.freeName(app), app, ...rights, grants: [], ask: true, createdAt: this.now(), lastUsedAt: null, client: null });
      ticket.made = true;
    }
    return this.changedView();
  }
  update(input) {
    if (!plain(input) || !plain(input.patch)) throw invalid();
    const { patch } = input, keys = Object.keys(patch).sort().join(","), entry = this.current(), vault = this.vault();
    if (keys === "grants") vault.keepGrants();
    const row = this.known(input.id);
    if (keys === "name") {
      const name = typeof patch.name === "string" ? oneLine(patch.name) : "";
      if (!name || name.length > MAX_NAME) throw invalid();
      vault.putConnection({ ...row, name });
    } else if (keys === "delete,read,write") {
      const rights = rightsOf(patch);
      if (RIGHTS.some((right) => rights[right] && !row[right])) this.need(input.ticket, ["rights"], row.id);
      vault.putConnection({ ...row, ...rights });
      if (!rights.read) this.dropRequest(row.id); // nothing it could be shown any more
    } else if (keys === "grants") {
      const grants = this.secretOf(entry, patch.grants);
      if (grants.some((id) => !row.grants.includes(id))) this.need(input.ticket, ["secret"], row.id);
      this.allow(row, grants);
    } else if (keys === "ask") {
      if (typeof patch.ask !== "boolean") throw invalid();
      vault.putConnection({ ...row, ask: patch.ask });
      if (!patch.ask) this.dropRequest(row.id);
    } else throw invalid();
    return this.changedView();
  }
  allow(row, grants) {
    const vault = this.vault(), added = grants.filter((id) => !row.grants.includes(id));
    vault.putConnection({ ...row, grants });
    if (added.length) vault.addGrant(row.id, added, this.now());
  }
  cut(id) {
    this.current();
    this.known(id);
    this.vault().removeConnection(id);
    this.pipe?.forget(id);
    this.dropRequest(id);
    this.refused.delete(id);
    return this.changedView();
  }
  // The user's answer to a request. "later" is not one: the request stays, and the window hides it.
  answer(input) {
    if (!plain(input) || !["allow", "deny", "never", "done"].includes(input.answer)) throw invalid();
    const entry = this.current(), vault = this.vault();
    vault.keepGrants();
    const row = this.known(input.id);
    if (!this.requests.has(row.id)) throw Error("AGENT_NOT_FOUND");
    if (input.answer === "allow") {
      this.need(input.ticket, ["request"], row.id);
      const chosen = this.secretOf(entry, input.categories);
      if (!chosen.length) throw invalid();
      this.allow(row, [...new Set([...row.grants, ...chosen])]);
    } else if (input.answer !== "done") {
      if (input.answer === "never") vault.putConnection({ ...row, ask: false });
      this.refused.set(row.id, this.now());
    }
    this.dropRequest(row.id);
    return this.changedView();
  }

  /* ------------------------------ The switch ------------------------------ */
  async switch(input) {
    if (!plain(input) || typeof input.on !== "boolean") throw invalid();
    if (input.on) {
      this.current();
      this.need(input.ticket, ["on"]);
      this.saveAccess(true);
      await this.host().start();
    } else {
      // Off whatever else fails, also while locked.
      void this.pipe?.stop();
      this.dropRequests();
      this.saveAccess(false);
    }
    return this.changedView();
  }

  /* ------------------------------ What the AI apps did ------------------------------ */
  activity(input = {}) {
    if (input !== null && !plain(input)) throw invalid();
    const { ids: only, limit = ACTIVITY } = input ?? {}, entry = this.current();
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ACTIVITY) throw invalid();
    // Whether names of secret tasks may go out is main's own knowledge, not the window's word.
    return this.vault().activity({ ...(only == null ? {} : { ids: ids(only, MAX_ACTIVITY) }), limit, secretOpen: this.workspace.photoService().secretUnlocked(entry), now: this.now() });
  }
  async undo(input) {
    if (!plain(input) || !Array.isArray(input.ids) || !input.ids.length) throw invalid();
    const only = ids(input.ids, MAX_ACTIVITY), entry = this.current();
    const done = await this.vault().undo(only, { reveal: input.reveal === true, secretOpen: this.workspace.photoService().secretUnlocked(entry), now: this.now() });
    this.stateSoon();
    return done;
  }
  clear() {
    this.current();
    this.vault().clear();
    return this.changedView();
  }

  /* ------------------------------ IPC ------------------------------ */
  // One agent/* request of the main window: {success, data}, data a result or {code}. Never throws.
  async request(action, args) {
    try {
      const data = await this.dispatch(action, Array.isArray(args) ? args[0] : undefined);
      return { success: true, data: data === undefined ? null : data };
    } catch (error) {
      const code = GONE.has(error?.message) ? "VAULT_LOCKED" : CODES.has(error?.message) ? error.message : "AGENT_FAILED";
      return { success: false, data: { code, ...(code === "CHANGE_REVEALS" ? { count: error.count } : {}) } };
    }
  }
  async dispatch(action, input) {
    switch (action) {
      case "state": return this.viewNow();
      case "verify": return this.verify(input);
      case "release": if (typeof input === "string" && TICKET.test(input)) this.tickets.delete(input); return true;
      case "switch": return this.switch(input);
      case "connect": return this.connect(input);
      case "update": return this.update(input);
      case "cut": return this.cut(input);
      case "activity": return this.activity(input);
      case "undo": return this.undo(input);
      case "clear": return this.clear();
      case "answer": return this.answer(input);
      default: throw invalid();
    }
  }
}

module.exports = { AgentService, ACTIONS, CODES, subject };
