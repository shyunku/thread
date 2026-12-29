// Shared by agentService.test.cjs, agentHost.test.cjs and agentEndToEnd.test.cjs (#117): the app as main
// runs it, without Electron, for synthetic accounts with an in-memory server each, and an AI app that
// starts the helper program and speaks MCP with it. No network, no real folder of Thread.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
// Synthetic endpoint, never contacted.
process.env.REACT_APP_APP_SERVER_ENDPOINT = "https://api.fixture.invalid";
const { VaultWorkspaceService } = require("../public/electron/e2ee/workspaceService");
const { withAdapter } = require("../public/electron/e2ee/applicationRouting");
const { AgentService } = require("../public/electron/agent/agentService");
const { NOW, wait, deferred, folderFor, plainWire, StandInVault, wire: realWire } = require("./agentHostFixtures.cjs");

const PASSWORD = "synthetic test password";

/* The main window and the one that asks, as far as the service looks at them. */
function windowOf(sent) {
  const window = Object.assign(new EventEmitter(), { visible: true, minimized: false, focused: 0, destroyed: false });
  window.webContents = Object.assign(new EventEmitter(), { send: (topic, id, reply) => sent.push([topic, id, reply]) });
  window.isDestroyed = () => window.destroyed;
  window.isVisible = () => window.visible;
  window.isMinimized = () => window.minimized;
  window.show = () => { window.visible = true; window.emit("show"); };
  window.hide = () => { window.visible = false; window.emit("hide"); };
  window.minimize = () => { window.minimized = true; window.emit("minimize"); };
  window.restore = () => { window.minimized = false; window.emit("restore"); };
  window.focus = () => { window.focused++; };
  return window;
}
// The windows that ask for an AI app (agentAskWindow.js), and asked(): the one that is open, or undefined.
function screens() {
  const w = { opened: [], electron: () => ({ screen: { getCursorScreenPoint: () => ({ x: 5, y: 5 }), getDisplayNearestPoint: () => ({ workArea: { x: 100, y: 0, width: 1920, height: 1040 } }), getDisplayMatching: () => ({ workArea: { x: 100, y: 0, width: 1920, height: 1040 } }) } }) };
  w.openWindow = (route, options, role) => {
    const window = Object.assign(new EventEmitter(), { route, options, role, bounds: null, shown: 0, told: 0, destroyed: false });
    window.webContents = Object.assign(new EventEmitter(), { send: () => { window.told++; } });
    window.isDestroyed = () => window.destroyed;
    window.setBounds = (bounds) => { window.bounds = bounds; };
    window.getBounds = () => window.bounds;
    window.showInactive = () => { window.shown++; };
    window.destroy = () => { window.destroyed = true; window.emit("closed"); };
    w.opened.push(window);
    return window;
  };
  w.asked = () => w.opened.find((one) => !one.destroyed);
  return w;
}

// The service on a stand-in for the vault (agentHostFixtures.cjs), with the actions of the main window and of
// the one that asks. A question waits askMs for its answer.
function standInApp(t, { on = false, wire = plainWire, askMs = 5000 } = {}) {
  const sent = [], w = { ...folderFor(t), now: NOW, sent, saved: { agentAccess: on }, checks: [], verdict: { verified: true, method: "os" }, account: "fixture", tokens: true, secretOpen: false, ...screens() };
  w.window = windowOf(sent);
  w.vault = new StandInVault({ now: () => w.now });
  w.entry = { uid: "fixture", unlocked: true, applicationActive: true };
  w.workspace = {
    active: w.entry, leftAccount: null,
    runtime: () => ({ getAccount: () => w.account, getWindow: () => w.window, openWindow: w.openWindow, signedIn: async (uid) => { w.askedFor = uid; return w.tokens; } }),
    verifyUser: async (input, more = {}) => { w.checks.push({ ...input, ...more }); await w.asking?.promise; return w.verdict; },
    photoService: () => ({
      secretUnlocked: () => w.secretOpen,
      lists: () => ({ categories: [...w.vault.world.rows.values()].filter((one) => one.entityType === "category").map((one) => ({ cid: one.entityId, title: one.fields.title, color: one.fields.color, secret: one.fields.secret === true })) }),
    }),
  };
  w.service = new AgentService(w.workspace, {
    places: { folder: w.folder, source: w.source, server: "thread-dev", home: "C:\\Users\\synthetic" }, vault: w.vault, electron: w.electron, askMs, now: () => w.now,
    settings: () => w.saved, saveAccess: (value) => { w.saved = { agentAccess: value }; }, host: { wire },
  });
  t.after(async () => { clearTimeout(w.service.timer); w.service.questions?.clear(); await w.service.pipe?.stop(); });
  w.ask = async (action, input) => { const reply = await w.service.request(action, input === undefined ? [] : [input]); assert.equal(typeof reply.success, "boolean"); return reply; };
  w.ok = async (action, input) => { const reply = await w.ask(action, input); assert.equal(reply.success, true, action + " " + JSON.stringify(reply.data)); return reply.data; };
  w.no = async (code, action, input) => { const reply = await w.ask(action, input); assert.deepEqual([reply.success, reply.data.code], [false, code], action); return reply.data; };
  w.ticket = async (purpose, connection) => { const reply = await w.ok("verify", { purpose, connection, method: "os" }); assert.equal(reply.verified, true); return reply; };
  w.turnOn = async () => { const { ticket, newId } = await w.ticket("on"); const view = await w.ok("switch", { on: true, ticket }); assert.deepEqual([view.on, view.problem], [true, null]); return { ticket, newId }; };
  // The view the window got last, once everything that is due was sent.
  w.events = (topic) => sent.filter(([name]) => name === topic).map(([, id, reply]) => { assert.equal(id, null); assert.equal(reply.success, true); return reply.data; });
  w.heard = async () => { await wait(230); return w.events("agent/state").at(-1); };
  w.lock = () => { w.entry.unlocked = false; w.vault.lock(); w.service.locked(); };
  w.unlock = () => { w.entry = w.workspace.active = { ...w.entry, unlocked: true }; w.vault.locked = false; w.service.rowsChanged(w.entry); };
  w.category = (cid, secret) => w.vault.world.user(["category/createCategory", [{ cid, title: secret ? "SECRET " + cid : cid, ...(secret ? { secret: true, locked: true } : {}) }]]);
  return w;
}

// The app for the accounts a test opens. start() is a new start of the app on the same folders; the
// switch is a setting, so it stays. exe: the real helper with the real folder and pipe, else a file in
// its place. wire: something in between them. askMs: how long a call waits for the user's answer.
async function realApp(t, { on = true, askMs = 10000, exe = null, wire = exe ? realWire : plainWire } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thread-agent-real-")), power = Object.assign(new EventEmitter(), { getSystemIdleTime: () => 0 }), sent = [];
  const w = { ...folderFor(t, { exe }), dir, power, sent, now: NOW, account: "first", tokens: new Set(["first"]), saved: { agentAccess: on }, servers: new Map(), ...screens() };
  w.window = windowOf(sent);
  const root = { all: async (_sql, args) => [...w.tokens].filter((uid) => !args.length || uid === args[0]).map(() => ({ refresh_token: "synthetic" })), run: async (_sql, [uid]) => { w.tokens.delete(uid); } };
  w.deps = {
    enabled: true, baseDirectory: dir, environment: "development", getAccount: () => w.account, getWindow: () => w.window, openWindow: w.openWindow, powerMonitor: power, photoSettings: () => ({ photoCopy: false }),
    protector: { protect: (key) => Buffer.from(key), unprotect: (bytes) => Buffer.from(bytes) }, osAuth: { availability: async () => true, verify: async () => true }, notify: () => {},
    get transport() { return w.servers.get(w.account); }, signedIn: async (uid) => (uid == null ? w.tokens.size > 0 : w.tokens.has(uid)),
    agent: {
      places: { folder: w.folder, source: w.source, server: "thread-dev", home: "C:\\Users\\synthetic" }, electron: w.electron, askMs, now: () => w.now,
      settings: () => w.saved, saveAccess: (value) => { w.saved = { agentAccess: value }; }, host: { wire },
    },
  };
  const group = { userService: { setCurrent: (uid) => { w.account = uid; } }, ipcService: { sender: (...event) => sent.push(event) }, databaseService: { getRootDatabaseContext: async () => root, removeUserDatabases: async () => {} } };
  w.start = async () => { w.s = new VaultWorkspaceService(w.deps); w.s.inject(group); w.runs = []; const sync = w.s.syncEncrypted.bind(w.s); w.s.syncEncrypted = () => { const run = sync(); w.runs.push(run); return run; }; await w.s.agentService().start(); return w.s; };
  // Signs in on this device for the first time: a vault of its own and an empty server.
  w.signUp = async (uid) => {
    const p = require("../public/electron/e2ee/protocol"), owner = require("../public/electron/e2ee/ownerIdentity"), { s } = w, accepted = [];
    w.account = uid;
    w.tokens.add(uid);
    await s.create(PASSWORD);
    await s.unlock("os");
    const use = (work) => s.context().controller.use(work);
    await use(async (store) => { await owner.prepareOwner(store); const kit = owner.recoveryMaterial(store); await owner.confirmOwnerRecovery(store, kit.code, kit.bytes); });
    const saved = use((store) => store.get("recovery", "$owner-identity")), vaultId = use((store) => store.scope().vaultId);
    w.servers.set(uid, {
      accepted,
      accountStatus: async () => ({ vaultId, accountMode: "e2ee", vaultMode: "active", epoch: "1", revision: 0, keyGeneration: 1, head: saved.fingerprint }),
      membership: async () => ({ genesis: p.encode(saved.genesis).toString("base64"), head: { vaultId, revision: 0, digest: saved.fingerprint }, records: [], next: 0, more: false }),
      snapshot: async () => ({ id: "00000000-0000-0000-0000-000000000001", epoch: "1", seq: "0", membershipHead: saved.fingerprint, count: 0, digest: createHash("sha256").digest("hex") }),
      snapshotPage: async () => ({ objects: [], next: "", more: false }),
      pull: async (proof) => { const target = proof.body.parameters.until === "0" ? String(accepted.length) : proof.body.parameters.until; return { changes: accepted.slice(Number(proof.body.parameters.after), Number(target)), next: target, until: target, more: false }; },
      push: async (record) => { const result = { seq: String(accepted.length + 1), versions: Object.fromEntries(record.body.operations.map((op) => [op.objectId, String(BigInt(op.baseVersion) + 1n)])) }; accepted.push({ record: p.encode(record).toString("base64"), result }); return result; },
    });
    await w.come(uid);
  };
  // The window names the account and the vault is open.
  w.come = async (uid) => { w.account = uid; const mode = await w.s.bootstrap(uid); if (w.s.active?.unlocked !== true) { await w.s.unlock("os"); await w.s.bootstrap(uid); } await w.settle(); return mode; };
  w.settle = async () => { for (let seen = -1; seen !== w.runs.length;) { seen = w.runs.length; await Promise.allSettled(w.runs); await wait(60); } };
  // The app ends as every way out of it does.
  w.quit = () => { w.s.saveBeforeExit(); w.s.reset(); };
  w.ask = (action, ...args) => w.s.agentService().request(action, args);
  w.ok = async (action, input) => { const reply = await w.ask(action, input); assert.equal(reply.success, true, action + " " + JSON.stringify(reply.data)); return reply.data; };
  w.no = async (code, action, input) => { const reply = await w.ask(action, input); assert.deepEqual([reply.success, reply.data.code], [false, code], action); return reply.data; };
  w.connect = async (app = "claude", rights = { read: true, write: true, delete: true }) => { const { ticket, newId } = await w.ok("verify", { purpose: "connect", method: "os" }); await w.ok("connect", { ticket, app, ...rights }); return newId; };
  let number = 0;
  w.edit = async (topic, ...args) => { const id = "e" + ++number; await w.s.interceptApplication(topic, id, args); const reply = sent.find((event) => event[1] === id); assert.equal(reply[2], true, topic + " " + JSON.stringify(reply[3])); };
  w.lists = () => withAdapter(w.s, w.s.active, (adapter) => adapter.lists());
  w.titles = () => w.lists().tasks.map((task) => task.title).sort();
  // The lists as the window got them last, and what main told it about the AI apps.
  w.shown = () => sent.findLast(([topic]) => topic === "sync-v2/state")[3];
  w.told = (topic) => sent.filter(([name]) => name === topic).map(([, , reply]) => reply.data);
  // Changes of this device the server does not have yet.
  w.pending = () => w.s.active.controller.use((store) => store.entries("outbox").length);
  // A sync that hangs, so every change has to wait. The answer lets it go on.
  w.hold = () => { const server = w.servers.get(w.account), { push } = server, held = deferred(); server.push = async (record) => { await held.promise; return push(record); }; return () => { server.push = push; held.resolve(); }; };
  t.after(async () => { await w.s?.agent?.pipe?.stop(); clearTimeout(w.s?.agent?.timer); w.s?.reset(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await w.start();
  return w;
}

// An AI app: starts the helper with a connection's id and speaks MCP with it, one JSON object a line.
// closing: of the folder the helper is in, which can only go after it (folderFor). heard: every line it
// got. A helper that ends leaves nobody waiting: the answer is null then. says(message): it can show its
// user a question, and this is what they press; without it, it cannot.
function aiApp(closing, exe, id, { name = "synthetic-ai", version = "9.9", says = null } = {}) {
  const child = spawn(exe, [id], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }), waiting = new Map(), heard = [];
  let text = "", number = 0;
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    text += chunk;
    for (let at; (at = text.indexOf("\n")) >= 0; text = text.slice(at + 1)) { const message = JSON.parse(text.slice(0, at)); heard.push(text.slice(0, at)); if (message.method === "elicitation/create") { void answer(message); continue; } waiting.get(message.id)?.(message); waiting.delete(message.id); }
  });
  const ended = new Promise((resolve) => child.once("exit", (code) => { for (const heard of waiting.values()) heard(null); waiting.clear(); resolve(code); }));
  const tell = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const answer = async ({ id, params }) => { const action = await says(params.message); if (child.exitCode === null) tell({ id, result: { action } }); };
  const ask = (method, params) => new Promise((resolve) => { const id = ++number; waiting.set(id, resolve); tell({ id, method, params }); });
  const self = {
    child, ended, heard, tell, ask,
    async begin() {
      self.server = (await ask("initialize", { protocolVersion: "2025-06-18", capabilities: says ? { elicitation: {} } : {}, clientInfo: { name, version } })).result;
      tell({ method: "notifications/initialized" });
      return self;
    },
    tools: async () => (await ask("tools/list", {})).result.tools,
    async call(tool, args = {}) { const { result } = await ask("tools/call", { name: tool, arguments: args }); return { failed: !!result.isError, text: result.content.map((part) => part.text).join(""), data: result.structuredContent }; },
    end: () => { child.stdin.end(); return ended; },
  };
  closing.push(async () => { if (child.exitCode === null) { child.stdin.end(); child.kill(); await ended; } });
  return self;
}

module.exports = { PASSWORD, standInApp, realApp, aiApp };
