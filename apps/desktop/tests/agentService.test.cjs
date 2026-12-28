// 설정 > 앱 연결 in main (#117, electron/agent/agentService.js): the switch, the user checks, the
// connections, requests for the secret categories and what the window hears. First on a stand-in for
// the vault, then on the real workspace service with the real AgentVault, synthetic accounts and an
// in-memory server. No Electron, no network, no real folder of Thread.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { AgentService, ACTIONS, CODES, subject } = require("../public/electron/agent/agentService");
const { HELPER } = require("../public/electron/agent/agentHost");
const { REQUEST_TOPICS, EVENT_TOPICS } = require("../public/electron/modules/preload");
const settingsStore = require("../public/electron/modules/appSettings");
const { NOW, ID, OTHER, row, wait, deferred, until, folderFor, plainWire, helper, StandInVault, agent } = require("./agentHostFixtures.cjs");
const { PASSWORD, windowOf, notifications, realApp } = require("./agentAppFixtures.cjs");

const RIGHTS = { read: true, write: true, delete: false };
const create = (...titles) => ["create_tasks", { tasks: titles.map((title) => ({ title })) }];
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

function setup(t, { on = false, wire = plainWire } = {}) {
  const sent = [], w = { ...folderFor(t), now: NOW, sent, saved: { agentAccess: on }, checks: [], verdict: { verified: true, method: "os" }, account: "fixture", tokens: true, secretOpen: false, ...notifications() };
  w.window = windowOf(sent);
  w.vault = new StandInVault({ now: () => w.now });
  w.entry = { uid: "fixture", unlocked: true, applicationActive: true };
  w.workspace = {
    active: w.entry, leftAccount: null,
    runtime: () => ({ getAccount: () => w.account, getWindow: () => w.window, signedIn: async (uid) => { w.askedFor = uid; return w.tokens; } }),
    verifyUser: async (input) => { w.checks.push({ ...input }); await w.asking?.promise; return w.verdict; },
    photoService: () => ({
      secretUnlocked: () => w.secretOpen,
      lists: () => ({ categories: [...w.vault.world.rows.values()].filter((one) => one.entityType === "category").map((one) => ({ cid: one.entityId, secret: one.fields.secret === true })) }),
    }),
  };
  w.service = new AgentService(w.workspace, {
    places: { folder: w.folder, source: w.source, server: "thread-dev", home: "C:\\Users\\synthetic" }, vault: w.vault, electron: w.electron, now: () => w.now,
    settings: () => w.saved, saveAccess: (value) => { w.saved = { agentAccess: value }; }, host: { wire },
  });
  t.after(async () => { clearTimeout(w.service.timer); await w.service.pipe?.stop(); });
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

/* ------------------------------ The contract around it ------------------------------ */

test("preload, main and the service name the same actions; the events are let through", () => {
  const listed = JSON.parse(read("public/electron/configures/ipc.config.js").match(/for\(const action of (\[[^\]]+\])\)s\.register\("agent\/"/)[1]);
  assert.deepEqual(listed, ACTIONS);
  assert.deepEqual(REQUEST_TOPICS.filter((topic) => topic.startsWith("agent/")), ACTIONS.map((action) => "agent/" + action));
  assert.deepEqual(EVENT_TOPICS.filter((topic) => topic.startsWith("agent/")).sort(), ["agent/changes", "agent/open", "agent/state"]);
});

// The real handlers with nothing behind them but what a test puts there.
function handlers(services) {
  const load = Module._load, own = {};
  Module._load = function (request, ...rest) { return request === "electron" ? { app: { getPath: () => os.tmpdir() }, BrowserWindow: class {}, powerMonitor: null, shell: {} } : load.call(this, request, ...rest); };
  try { require("../public/electron/configures/ipc.config")({ register: (topic, handler) => { own[topic] = handler; }, sender: () => {}, ...services }); } finally { Module._load = load; }
  return own;
}

test("only the main window is answered, and a window that is gone is not", async (t) => {
  const w = setup(t), main = { send: (...args) => w.sent.push(args), isDestroyed: () => w.gone === true };
  const own = handlers({ windowService: { mainWindow: { webContents: main } }, vaultWorkspaceService: { agentService: () => w.service } });
  const answers = [], other = { send: (...args) => answers.push(args), isDestroyed: () => false };
  for (const action of ACTIONS) await own["agent/" + action]({ sender: other }, "r1", {});
  assert.deepEqual(answers, ACTIONS.map((action) => ["agent/" + action, "r1", { success: false, data: { code: "IPC_FORBIDDEN" } }]));
  assert.deepEqual(w.sent, []);
  await own["agent/state"]({ sender: main }, "r2");
  assert.deepEqual(w.sent.map(([topic, id, reply]) => [topic, id, reply.success, reply.data.on]), [["agent/state", "r2", true, false]]);
  w.gone = true;
  await own["agent/state"]({ sender: main }, "r3");
  assert.equal(w.sent.length, 1);
});

test("the switch is a setting of this PC that only agent/switch changes: off by default, settings/set refuses it", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thread-agent-settings-")), app = { getPath: () => dir };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stored = () => settingsStore.loadSettings(app).agentAccess;
  assert.equal(settingsStore.DEFAULTS.agentAccess, false);
  assert.throws(() => settingsStore.validatePatch({ agentAccess: true }), /INVALID_SETTINGS/);
  assert.throws(() => settingsStore.validatePatch({ agentAccess: false }), /INVALID_SETTINGS/);
  settingsStore.initSettings(app);
  assert.equal(settingsStore.getSettings().agentAccess, false);
  assert.throws(() => settingsStore.updateSettings({ aiConfirm: false, agentAccess: true }), /INVALID_SETTINGS/);
  const own = handlers({ windowService: {}, vaultWorkspaceService: {} }), answers = [];
  await Promise.resolve(own["settings/set"]({ sender: { send: (...args) => answers.push(args) } }, "r1", { agentAccess: true })).catch(() => {});
  assert.equal(settingsStore.getSettings().agentAccess, false);
  // The service's own way, with nothing else changed.
  settingsStore.updateSettings({ aiConfirm: false });
  const service = new AgentService({});
  service.saveAccess(true);
  assert.deepEqual([stored(), service.on(), settingsStore.getSettings().aiConfirm], [true, true, false]);
  settingsStore.updateSettings({ aiConfirm: true });
  assert.equal(stored(), true, "another setting leaves it alone");
  service.saveAccess(false);
  assert.equal(stored(), false);
  const file = fs.readdirSync(dir).find((name) => name.endsWith(".json"));
  fs.writeFileSync(path.join(dir, file), JSON.stringify({ ...settingsStore.getSettings(), agentAccess: "yes" }));
  assert.equal(stored(), false, "anything but true in the file is off");
});

test("installer: the helper's folder goes on a real uninstall only", () => {
  const macro = read("installer.nsh").match(/!macro customUnInstall\r?\n([\s\S]*?)!macroend/)[1].split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  assert.equal(macro[0], "${ifNot} ${isUpdated}");
  assert.equal(macro.at(-1), "${endIf}");
  const removes = macro.filter((line) => /^(RMDir|Delete)/.test(line));
  assert.deepEqual([...new Set(removes)], ['RMDir /r "$LOCALAPPDATA\\Thread\\agent"', 'RMDir "$LOCALAPPDATA\\Thread"'], "nothing else, and the folder above only when it is empty");
  assert.match(read("installer.nsh"), /!macro customInstallMode\r?\n\s+StrCpy \$isForceCurrentInstall "1"\r?\n!macroend/);
  // What it relies on in the installed electron-builder. When this fails after an update of it: look
  // again how an old uninstaller is told that it runs for an update.
  const nsis = path.join(path.dirname(require.resolve("app-builder-lib/package.json")), "templates/nsis");
  const install = fs.readFileSync(path.join(nsis, "include/installUtil.nsh"), "utf8"), uninstall = fs.readFileSync(path.join(nsis, "uninstaller.nsh"), "utf8");
  assert.match(install, /\$\{if\} \$\{isDeleteAppData\}\s+StrCpy \$0 "\$0 --delete-app-data"\s+\$\{else\}[^$]*\n\s+StrCpy \$0 "\$0 --updated"/);
  assert.match(install, /ExecWait '"\$uninstallerFileNameTemp" \/S \/KEEP_APP_DATA \$0 _\?=\$installationDir'/);
  assert.match(uninstall, /!ifmacrodef customUnInstall\s+!insertmacro customUnInstall\s+!endif/);
  assert.match(uninstall, /\$\{if\} \$\{isUpdated\}/);
});

/* ------------------------------ The view ------------------------------ */

test("the view has exactly the fields of the contract, and only the frame of it while locked", async (t) => {
  const w = setup(t), frame = { on: false, problem: null, visible: true, server: "thread-dev", helper: path.join(w.folder, HELPER), home: "C:\\Users\\synthetic" };
  assert.deepEqual(await w.ok("state"), { ...frame, locked: false, connections: [], requests: [] });
  w.vault.put(row(), row({ id: OTHER, createdAt: NOW + 1 }));
  w.vault.fullOnes.add(OTHER);
  const view = await w.ok("state");
  assert.deepEqual(view.connections, [{ ...row({ id: OTHER, createdAt: NOW + 1 }), limited: null, full: true }, { ...row(), limited: null, full: false }]);
  const locked = { ...frame, locked: true, connections: [], requests: [] };
  w.lock();
  assert.deepEqual(await w.ok("state"), locked);
  w.unlock();
  // Another account signed in, or nobody: this vault's connections are not theirs to see.
  for (const account of ["other", null]) { w.account = account; assert.deepEqual(await w.ok("state"), locked); }
  w.account = "fixture";
  w.window.hide();
  assert.equal((await w.ok("state")).visible, false);
});

test("whatever goes wrong inside is one code, and the rest of the codes are the contract's", async (t) => {
  const w = setup(t);
  assert.deepEqual([...CODES].sort(), ["AGENT_CHECK_NEEDED", "AGENT_FOLDER_OPEN", "AGENT_HELPER_MISSING", "AGENT_NOT_FOUND", "AGENT_OFF", "AGENT_PIPE_FAILED", "AGENT_READONLY", "AGENT_TOO_MANY", "CHANGE_REVEALS", "INVALID_AGENT_INPUT", "VAULT_BUSY", "VAULT_LOCKED"]);
  w.vault.fails.activity = () => { throw Error("SECRET diary is broken"); };
  assert.deepEqual(await w.ask("activity"), { success: false, data: { code: "AGENT_FAILED" } });
  w.vault.fails.activity = () => { throw Error("VAULT_SESSION_CHANGED"); };
  await w.no("VAULT_LOCKED", "activity");
  await w.no("INVALID_AGENT_INPUT", "nothing");
  for (const [action, input] of [["verify", {}], ["verify", { purpose: "toString", method: "os" }], ["verify", { purpose: "on", method: "sms" }], ["switch", {}], ["switch", { on: 1 }], ["connect", { app: "cursor", ...RIGHTS }],
    ["connect", { app: "claude", read: true }], ["update", { id: ID }], ["cut", undefined], ["cut", "../x"], ["activity", { limit: 0 }], ["activity", { limit: 501 }], ["activity", { ids: "x" }], ["activity", []], ["undo", { ids: [] }], ["undo", {}], ["answer", { id: ID, answer: "later" }]])
    await w.no("INVALID_AGENT_INPUT", action, input);
  w.lock();
  for (const [action, input] of [["verify", { purpose: "on", method: "os" }], ["switch", { on: true, ticket: "x" }], ["connect", { app: "claude", ...RIGHTS, ticket: "x" }], ["update", { id: ID, patch: { name: "x" } }], ["cut", ID], ["activity", undefined], ["undo", { ids: ["a"] }], ["clear", undefined], ["answer", { id: ID, answer: "deny" }]])
    await w.no("VAULT_LOCKED", action, input);
});

/* ------------------------------ The switch and the tickets ------------------------------ */

test("on needs the user, off does not; both twice; off works while locked", async (t) => {
  const w = setup(t);
  await w.no("AGENT_CHECK_NEEDED", "switch", { on: true });
  await w.no("AGENT_CHECK_NEEDED", "switch", { on: true, ticket: "0".repeat(32) });
  assert.equal(w.saved.agentAccess, false);
  assert.equal(fs.existsSync(w.folder), false, "nothing is on the disk before it is on");
  const { ticket } = await w.ticket("on");
  assert.deepEqual(await Promise.all([w.ok("switch", { on: true, ticket }), w.ok("switch", { on: true, ticket })]).then((views) => views.map((view) => [view.on, view.problem])), [[true, null], [true, null]]);
  assert.deepEqual(fs.readdirSync(w.folder).sort(), ["endpoint.json", HELPER]);
  w.lock();
  assert.deepEqual([(await w.ok("switch", { on: false })).on, w.saved.agentAccess], [false, false]);
  assert.deepEqual(fs.readdirSync(w.folder), [HELPER]);
  assert.equal((await w.ok("switch", { on: false })).on, false);
  w.unlock();
  await w.no("AGENT_CHECK_NEEDED", "switch", { on: true, ticket });
});

test("a start that fails says why in the view, stays on, and the same press again tries again", async (t) => {
  let open = true;
  const w = setup(t, { wire: { ...plainWire, closeFolder: async (...args) => { if (open) throw Error("AGENT_FOLDER_OPEN"); return plainWire.closeFolder(...args); } } });
  const { ticket } = await w.ticket("on");
  const view = await w.ok("switch", { on: true, ticket });
  assert.deepEqual([view.on, view.problem, w.saved.agentAccess], [true, "AGENT_FOLDER_OPEN", true]);
  await w.no("AGENT_FOLDER_OPEN", "connect", { ticket, app: "claude", ...RIGHTS });
  await w.no("AGENT_FOLDER_OPEN", "verify", { purpose: "connect", method: "os" });
  assert.equal(w.checks.length, 1, "the user is not asked for something that cannot be done");
  open = false;
  assert.equal((await w.ok("switch", { on: true, ticket })).problem, null);
  assert.equal((await w.ok("connect", { ticket, app: "claude", ...RIGHTS })).connections.length, 1);
  open = true;
  assert.deepEqual([(await w.ok("switch", { on: false })).problem], [null]);
});

test("a check that failed gives no ticket and passes on what verifyUser says; the password is not kept", async (t) => {
  const w = setup(t), refusal = { verified: false, method: "password", code: "WRONG_PASSWORD", osAvailable: false, passwordAvailable: true };
  w.verdict = refusal;
  const input = { purpose: "on", method: "password", password: "synthetic password" };
  assert.deepEqual(await w.ok("verify", input), refusal);
  assert.deepEqual(w.checks, [{ method: "password", password: "synthetic password" }]);
  assert.equal(input.password, undefined);
  assert.equal(w.service.tickets.size, 0);
  // Locked while Windows asked: the answer is worth nothing any more, also when it is open again.
  w.verdict = { verified: true, method: "os" };
  w.asking = deferred();
  const asked = w.ask("verify", { purpose: "on", method: "os" });
  await until(() => w.checks.length === 2);
  w.lock();
  w.unlock();
  w.asking.resolve();
  assert.deepEqual(await asked, { success: false, data: { code: "VAULT_LOCKED" } });
  assert.equal(w.service.tickets.size, 0);
});

test("a ticket is for one purpose, one connection, one opening of the vault and ten minutes from its last use", async (t) => {
  const w = setup(t);
  await w.turnOn();
  w.category("S", true);
  w.category("T", true);
  w.vault.put(row({ write: false, delete: false }), row({ id: OTHER, write: false, delete: false }));
  const more = (ticket, id = ID) => ({ id, ticket, patch: { read: true, write: true, delete: false } }), less = { id: ID, patch: { read: true, write: false, delete: false } };
  const rights = (await w.ticket("rights", ID)).ticket, secret = (await w.ticket("secret", ID)).ticket, connect = (await w.ticket("connect")).ticket;
  await w.no("AGENT_CHECK_NEEDED", "update", more(undefined));
  await w.no("AGENT_CHECK_NEEDED", "update", more(secret));
  await w.no("AGENT_CHECK_NEEDED", "update", more(connect));
  await w.no("AGENT_CHECK_NEEDED", "update", more(rights, OTHER));
  await w.no("AGENT_CHECK_NEEDED", "update", { id: ID, ticket: rights, patch: { grants: ["S"] } });
  await w.no("AGENT_CHECK_NEEDED", "switch", { on: true, ticket: rights });
  await w.no("AGENT_CHECK_NEEDED", "connect", { ticket: rights, app: "claude", ...RIGHTS });
  assert.equal((await w.ok("update", more(rights))).connections.find((one) => one.id === ID).write, true);
  // Again in the same dialog, nine minutes later each time.
  for (let i = 0; i < 3; i++) { await w.ok("update", less); w.now += 9 * 60000; await w.ok("update", more(rights)); }
  await w.ok("update", less);
  w.now += 10 * 60000;
  await w.no("AGENT_CHECK_NEEDED", "update", more(rights));
  assert.equal(w.service.tickets.has(rights), false);
  // The clock set back does not make one last longer.
  const late = (await w.ticket("rights", ID)).ticket;
  w.now -= 60 * 60000;
  await w.no("AGENT_CHECK_NEEDED", "update", more(late));
  // Closing the dialog ends it, and so does a lock.
  const closed = (await w.ticket("rights", ID)).ticket, before = (await w.ticket("rights", ID)).ticket;
  assert.equal(await w.ok("release", closed), true);
  assert.equal(await w.ok("release", "nonsense"), true);
  await w.no("AGENT_CHECK_NEEDED", "update", more(closed));
  w.lock();
  w.unlock();
  await w.no("AGENT_CHECK_NEEDED", "update", more(before));
  // Dialogs that never let go of theirs: the oldest makes room.
  const all = [];
  for (let i = 0; i < 25; i++) all.push((await w.ticket("rights", ID)).ticket);
  assert.equal(w.service.tickets.size, 20);
  await w.no("AGENT_CHECK_NEEDED", "update", more(all[0]));
  await w.ok("update", more(all[24]));
});

/* ------------------------------ The connections ------------------------------ */

test("connecting: the first copy makes it, another copy changes it until the AI app comes in", async (t) => {
  const w = setup(t);
  await w.no("AGENT_OFF", "verify", { purpose: "connect", method: "os" });
  const { ticket, newId } = await w.turnOn();
  assert.match(newId, /^[A-Za-z0-9][A-Za-z0-9_-]{21}$/);
  assert.equal((await w.ok("state")).connections.length, 0, "a check alone makes none");
  let [made, ...none] = (await w.ok("connect", { ticket, app: "claude", ...RIGHTS })).connections;
  assert.deepEqual([made, none], [{ ...row({ id: newId, delete: false }), limited: null, full: false }, []]);
  await w.no("INVALID_AGENT_INPUT", "connect", { ticket, app: "codex", read: false, write: true, delete: true });
  [made] = (await w.ok("connect", { ticket, app: "codex", read: false, write: true, delete: false })).connections;
  assert.deepEqual([made.id, made.name, made.app, made.read], [newId, "Codex", "codex", false]);
  await w.ok("connect", { ticket, app: "claude", ...RIGHTS });
  // The AI app starts its helper: from now on this dialog changes nothing any more.
  const h = await helper(w.folder, { id: newId });
  await until(() => w.vault.rows.get(newId).client);
  assert.deepEqual((await w.ok("connect", { ticket, app: "other", read: true, write: false, delete: false })).connections.map((one) => [one.name, one.write]), [["Claude Code", true]]);
  // The next dialog makes the next one; names that are taken get a number.
  const second = await w.ticket("connect");
  assert.notEqual(second.newId, newId);
  assert.equal((await w.ok("connect", { ticket: second.ticket, app: "claude", ...RIGHTS })).connections.find((one) => one.id === second.newId).name, "Claude Code 2");
  assert.equal((await w.ok("connect", { ticket: second.ticket, app: "claude", ...RIGHTS })).connections.length, 2, "its own name does not count as taken");
  for (const [app, name] of [["desktop", "Claude Desktop"], ["other", "새 연결"], ["claude", "Claude Code 3"]]) {
    const third = await w.ticket("connect");
    assert.equal((await w.ok("connect", { ticket: third.ticket, app, ...RIGHTS })).connections.find((one) => one.id === third.newId).name, name);
  }
  // Cut meanwhile in another part of the window: the open dialog cannot bring it back.
  await w.ok("cut", second.newId);
  await w.no("AGENT_NOT_FOUND", "connect", { ticket: second.ticket, app: "claude", ...RIGHTS });
  assert.equal((await h.call("list_tasks")).data.total, 0);
});

test("twenty connections are the most; the user is told before the check", async (t) => {
  const w = setup(t);
  await w.turnOn();
  for (let i = 0; i < 19; i++) w.vault.put(row({ id: "c" + String(i).padStart(21, "0") }));
  const last = await w.ticket("connect"), late = await w.ticket("connect"), checks = w.checks.length;
  await w.ok("connect", { ticket: last.ticket, app: "claude", ...RIGHTS });
  await w.no("AGENT_TOO_MANY", "connect", { ticket: late.ticket, app: "claude", ...RIGHTS });
  await w.no("AGENT_TOO_MANY", "verify", { purpose: "connect", method: "os" });
  assert.equal(w.checks.length, checks);
});

test("a connection's name, rights and secret categories: less is free, more needs the user", async (t) => {
  const w = setup(t);
  await w.turnOn();
  w.category("S", true);
  w.category("T", true);
  w.category("N", false);
  w.vault.put(row({ delete: false }));
  const change = async (patch, ticket) => (await w.ok("update", { id: ID, patch, ticket })).connections[0], refuse = (code, patch, ticket) => w.no(code, "update", { id: ID, patch, ticket });
  assert.equal((await change({ name: "  내\n연결 " })).name, "내 연결");
  for (const name of ["", " \u200b ", "x".repeat(41), 5]) await refuse("INVALID_AGENT_INPUT", { name });
  await refuse("INVALID_AGENT_INPUT", { name: "x", ask: true });
  await refuse("INVALID_AGENT_INPUT", { id: OTHER });
  await refuse("INVALID_AGENT_INPUT", { read: false, write: false, delete: false });
  await refuse("INVALID_AGENT_INPUT", { read: true, write: true });
  assert.equal((await change({ read: true, write: false, delete: false })).write, false);
  await refuse("AGENT_CHECK_NEEDED", { read: true, write: true, delete: false });
  await refuse("AGENT_CHECK_NEEDED", { read: false, write: true, delete: false });
  // Secret categories: what is not secret now is no grant, and says nothing of what was sent.
  await refuse("AGENT_CHECK_NEEDED", { grants: ["S"] });
  assert.deepEqual((await change({ grants: ["N", "gone"] })).grants, []);
  const { ticket } = await w.ticket("secret", ID);
  assert.deepEqual((await change({ grants: ["S", "N", "S", "gone"] }, ticket)).grants, ["S"]);
  assert.deepEqual(w.vault.grants, [[ID, ["S"], w.now]]);
  assert.deepEqual((await change({ grants: ["S", "T"] }, ticket)).grants, ["S", "T"]);
  assert.deepEqual(w.vault.grants.at(-1), [ID, ["T"], w.now], "the list of what the AI apps did names only what is new");
  assert.deepEqual((await change({ grants: ["T"] })).grants, ["T"], "taking one away needs nobody");
  assert.equal(w.vault.grants.length, 2);
  // It became a normal category in between: it has to be allowed again.
  w.vault.world.user(["category/updateCategorySecret", ["T", false]]);
  w.service.rowsChanged(w.entry);
  assert.deepEqual((await w.ok("state")).connections[0].grants, []);
  await w.no("AGENT_NOT_FOUND", "update", { id: OTHER, patch: { name: "x" } });
  await w.no("AGENT_NOT_FOUND", "verify", { purpose: "rights", connection: OTHER, method: "os" });
  await w.no("INVALID_AGENT_INPUT", "verify", { purpose: "rights", method: "os" });
});

test("cut: its AI app hears it at once, also for what still waits", async (t) => {
  const w = setup(t);
  await w.turnOn();
  w.vault.put(row());
  const h = await helper(w.folder), held = deferred();
  w.vault.busy = held.promise;
  const calls = [h.start(...create("1")), h.start(...create("2"))];
  await h.heard();
  assert.deepEqual((await w.ok("cut", ID)).connections, []);
  for (const call of calls) assert.equal((await h.answer(call)).data.error, "unknown_connection");
  held.resolve();
  assert.equal((await h.call("list_tasks")).data.error, "unknown_connection");
  assert.deepEqual(w.vault.titles(), []);
  await w.no("AGENT_NOT_FOUND", "cut", ID);
});

/* ------------------------------ What the AI apps did ------------------------------ */

test("activity, undo and clear: whether secret names may go out is main's own knowledge", async (t) => {
  const w = setup(t);
  w.vault.put(row());
  await w.ok("activity");
  await w.ok("activity", { ids: ["a", "a", "b"], limit: 500, secretOpen: true });
  w.secretOpen = true;
  await w.ok("activity", { limit: 3 });
  assert.deepEqual(w.vault.log.map(([, options]) => options), [{ limit: 20, secretOpen: false, now: NOW }, { ids: ["a", "b"], limit: 500, secretOpen: false, now: NOW }, { limit: 3, secretOpen: true, now: NOW }]);
  assert.deepEqual(await w.ok("undo", { ids: ["a"] }), { changes: [{ kind: "change", id: "a" }], skipped: [] });
  assert.deepEqual(w.vault.log.at(-1), ["undo", ["a"], { reveal: false, secretOpen: true, now: NOW }]);
  w.vault.fails.undo = () => { throw Object.assign(Error("CHANGE_REVEALS"), { count: 3 }); };
  assert.deepEqual(await w.ask("undo", { ids: ["a"] }), { success: false, data: { code: "CHANGE_REVEALS", count: 3 } });
  w.vault.fails.undo = () => { throw Error("AGENT_READONLY"); };
  await w.no("AGENT_READONLY", "undo", { ids: ["a"] });
  await w.vault.change(ID, ...(([tool, args]) => [tool, agent.check(tool, args)])(create("A")), { now: NOW });
  assert.equal((await w.ok("activity")).undoable, 1);
  assert.equal((await w.ok("clear")).locked, false);
  assert.equal((await w.ok("activity")).undoable, 0);
});

/* ------------------------------ Requests for the secret categories ------------------------------ */

test("a request: one per connection, answered by the user, and never seen in the AI app's answer", async (t) => {
  const w = setup(t);
  await w.turnOn();
  w.category("S", true);
  w.category("N", false);
  w.vault.put(row(), row({ id: OTHER, name: "Codex", createdAt: NOW + 1 }));
  const h = await helper(w.folder), other = await helper(w.folder, { id: OTHER });
  const asks = async (one = h, reason = "to plan\nyour week") => (await one.call("request_secret_access", { reason })).data;
  const always = await asks();
  assert.deepEqual((await w.heard()).requests, [{ id: ID, reason: "to plan your week", at: NOW }]);
  w.now += 1000;
  assert.deepEqual(await asks(h, "another reason"), always);
  assert.deepEqual(await asks(other), always);
  assert.deepEqual((await w.ok("state")).requests.map((one) => [one.id, one.reason]), [[ID, "to plan your week"], [OTHER, "to plan your week"]], "the first of each, oldest first");
  // Allowed: a check for just this request, and at least one category that is secret.
  await w.no("AGENT_CHECK_NEEDED", "answer", { id: ID, answer: "allow", categories: ["S"] });
  const { ticket } = await w.ticket("request", ID);
  await w.no("AGENT_CHECK_NEEDED", "answer", { id: OTHER, answer: "allow", categories: ["S"], ticket });
  await w.no("INVALID_AGENT_INPUT", "answer", { id: ID, answer: "allow", categories: ["N"], ticket });
  await w.no("INVALID_AGENT_INPUT", "answer", { id: ID, answer: "allow", ticket });
  const view = await w.ok("answer", { id: ID, answer: "allow", categories: ["S", "N"], ticket });
  assert.deepEqual([view.connections.find((one) => one.id === ID).grants, view.requests.map((one) => one.id)], [["S"], [OTHER]]);
  assert.deepEqual(w.vault.grants, [[ID, ["S"], w.now]]);
  await w.no("AGENT_NOT_FOUND", "answer", { id: ID, answer: "deny" });
  await w.no("AGENT_NOT_FOUND", "verify", { purpose: "request", connection: ID, method: "os" });
  // Refused: quiet for an hour, and the AI app cannot tell.
  await w.ok("answer", { id: OTHER, answer: "deny" });
  w.now += 59 * 60000;
  assert.deepEqual(await asks(other), always);
  assert.deepEqual((await w.ok("state")).requests, []);
  w.now += 60000;
  await asks(other);
  assert.equal((await w.ok("state")).requests.length, 1);
  // Nothing to show: no answer of the user, so the next one comes through.
  await w.ok("answer", { id: OTHER, answer: "done" });
  await asks(other);
  assert.equal((await w.ok("state")).requests.length, 1);
  // Never again, until the user turns it on again.
  assert.equal((await w.ok("answer", { id: OTHER, answer: "never" })).connections.find((one) => one.id === OTHER).ask, false);
  w.now += 2 * 60 * 60000;
  assert.deepEqual(await asks(other), always);
  assert.deepEqual((await w.ok("state")).requests, []);
  await w.ok("update", { id: OTHER, patch: { ask: true } });
  await asks(other);
  assert.equal((await w.ok("state")).requests.length, 1);
  assert.deepEqual((await w.ok("update", { id: OTHER, patch: { ask: false } })).requests, [], "turned off while one waits");
  // Without reading there is nothing to show any more; what else it may do says nothing.
  await w.ok("update", { id: OTHER, patch: { ask: true } });
  await asks(other);
  assert.equal((await w.ok("update", { id: OTHER, patch: { read: true, write: true, delete: false } })).requests.length, 1);
  assert.deepEqual((await w.ok("update", { id: OTHER, patch: { read: false, write: true, delete: false } })).requests, []);
  await w.no("AGENT_NOT_FOUND", "answer", { id: OTHER, answer: "deny" });
});

test("a request goes with a lock, a cut or the switch; a refusal outlives a lock", async (t) => {
  const w = setup(t);
  await w.turnOn();
  w.vault.put(row(), row({ id: OTHER, name: "Codex" }));
  const h = await helper(w.folder), other = await helper(w.folder, { id: OTHER }), waiting = async () => (await w.ok("state")).requests.map((one) => one.id);
  await h.call("request_secret_access");
  await other.call("request_secret_access");
  await w.ok("cut", OTHER);
  assert.deepEqual(await waiting(), [ID]);
  w.lock();
  w.unlock();
  assert.deepEqual(await waiting(), []);
  await h.call("request_secret_access");
  await w.ok("answer", { id: ID, answer: "deny" });
  w.lock();
  w.unlock();
  await h.call("request_secret_access");
  assert.deepEqual(await waiting(), []);
  w.now += 61 * 60000;
  await h.call("request_secret_access");
  assert.deepEqual(await waiting(), [ID]);
  assert.deepEqual((await w.ok("switch", { on: false })).requests, []);
});

test("the name in the notification has the particle the window gives it", async () => {
  const { subjectParticle } = await import("data:text/javascript," + encodeURIComponent(read("src/molecules/pickers/deleteConfirm.js")));
  const letters = [..."abcdefghijklmnopqrstuvwxyzAKLRTZ0136789 가각힣)"], names = ["", "Claude Code", "Codex", "Claude Desktop", "Claude Desktop 채팅", "연결 1", "Claude Code 2", "커서 (개인 프로젝트)", "GitHub Copilot", "Gemini CLI", "새 연결 🙂"];
  for (const a of letters) for (const b of letters) for (const c of letters) names.push(a + b + c, "My " + c + b + a + ".");
  for (const name of names) assert.equal(subject(name), name + subjectParticle(name));
  assert.equal(subject("Claude Desktop"), "Claude Desktop이");
});

test("Windows tells of a request only while nobody can see the window; a click opens it", async (t) => {
  const w = setup(t);
  await w.turnOn();
  w.category("S", true);
  w.vault.put(row({ name: "회사 연결" }), row({ id: OTHER, name: "Codex" }));
  const h = await helper(w.folder), other = await helper(w.folder, { id: OTHER });
  await h.call("request_secret_access", { reason: "SECRET S" });
  assert.equal(w.notes.length, 0, "the window is there and shows it");
  await w.ok("answer", { id: ID, answer: "done" });
  w.window.hide();
  await h.call("request_secret_access", { reason: "SECRET S" });
  await h.call("request_secret_access", { reason: "again" });
  assert.deepEqual(w.notes.map((note) => [note.title, note.body, note.shown]), [["회사 연결이 비밀 카테고리를 보게 해 달라고 요청했어요", "눌러서 Thread에서 확인해 주세요.", true]]);
  w.notes[0].emit("click");
  assert.deepEqual([w.window.visible, w.window.focused], [true, 1]);
  assert.deepEqual(w.events("agent/open"), [{ id: ID }]);
  // Minimised counts as well. Answered elsewhere, the notification goes.
  w.window.minimize();
  await other.call("request_secret_access");
  assert.equal(w.notes[1].title, "Codex가 비밀 카테고리를 보게 해 달라고 요청했어요");
  await w.ok("answer", { id: OTHER, answer: "deny" });
  assert.equal(w.notes[1].closed, true);
  // Pressed after a lock: the window comes, and there is nothing to open in it.
  await w.ok("answer", { id: ID, answer: "done" });
  await h.call("request_secret_access");
  w.lock();
  assert.equal(w.notes[2].closed, true);
  w.notes[2].emit("click");
  assert.equal(w.window.minimized, false);
  assert.equal(w.events("agent/open").length, 1);
});

/* ------------------------------ What the window hears ------------------------------ */

test("events: what happens in quick succession is one, the same view is not sent twice, none while locked but one", async (t) => {
  const w = setup(t);
  await w.turnOn();
  w.vault.put(row());
  await w.heard();
  w.sent.length = 0;
  const h = await helper(w.folder), at = performance.now();
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await h.call(...create("t" + i))).data.change_id);
  assert.deepEqual(w.events("agent/changes"), ids.map((id) => ({ added: [id], updated: [] })), "each change is told");
  const last = await w.heard(), views = w.events("agent/state");
  assert.deepEqual(last.connections[0].client, { name: "claude-code", version: "2.1.0" });
  assert.ok(!w.vault.log.some(([method]) => method === "activity"), "the view does not go through the records");
  assert.ok(views.length <= 1 + Math.ceil((performance.now() - at) / 200), views.length + " views");
  assert.equal(new Set(views.map((view) => JSON.stringify(view))).size, views.length);
  const undone = await h.call("undo_change", { change_id: ids[4] });
  assert.equal(undone.error, undefined);
  assert.deepEqual(w.events("agent/changes").at(-1), { added: [], updated: [ids[4]] });
  await w.heard();
  // Nothing new, nothing sent; not even after the window asked for itself.
  let count = w.sent.length;
  w.service.stateSoon();
  await w.ok("state");
  w.service.rowsChanged(w.entry);
  await w.heard();
  assert.equal(w.sent.length, count);
  // The window heard another view as an answer in between: then the old one again is news.
  w.vault.put(row({ name: "x" }));
  await w.ok("state");
  w.vault.put(row({ name: "Claude Code", client: w.vault.rows.get(ID).client }));
  w.service.stateSoon();
  await w.heard();
  assert.equal(w.sent.length, ++count);
  // Hidden or not is part of it.
  w.window.hide();
  assert.equal((await w.heard()).visible, false);
  w.window.show();
  assert.equal((await w.heard()).visible, true);
  count = w.sent.length;
  w.lock();
  w.service.locked();
  const locked = await w.heard();
  assert.deepEqual([locked.locked, locked.connections, w.sent.length], [true, [], count + 1]);
  assert.equal((await h.call("list_tasks")).data.error, "locked");
  w.window.hide();
  await w.heard();
  assert.equal(w.sent.length, count + 1, "nothing more until it is open");
  // The window is gone: nobody to tell, nothing breaks.
  w.unlock();
  w.window.destroyed = true;
  assert.equal((await h.call(...create("late"))).error, undefined);
  await wait(230);
  assert.equal(w.sent.length, count + 1);
});

test("a limit shows in the view until it is over", async (t) => {
  const w = setup(t);
  await w.turnOn();
  w.vault.put(row());
  const h = await helper(w.folder), many = ["create_tasks", { tasks: Array.from({ length: 20 }, () => ({ title: "t" })) }];
  for (let i = 0; i < 10; i++) assert.equal((await h.call(...many)).error, undefined);
  assert.equal((await h.call(...many)).data.error, "rate_limited");
  assert.equal((await w.heard()).connections[0].limited, NOW + 600000);
  w.now += 600001;
  assert.equal((await w.ok("state")).connections[0].limited, null);
});

/* ------------------------------ On the real vault and workspace ------------------------------ */

const error = (answer) => { assert.equal(answer?.error, true, JSON.stringify(answer)); return answer.data.error; };

test("one connection from the first check to undo, on the real vault", { timeout: 60000 }, async (t) => {
  const w = await realApp(t, { on: false });
  await w.signUp("first");
  assert.equal(fs.existsSync(w.folder), false);
  const { ticket, newId } = await w.ok("verify", { purpose: "on", method: "password", password: PASSWORD });
  await w.ok("switch", { on: true, ticket });
  await w.ok("connect", { ticket, app: "claude", read: true, write: true, delete: false });
  await w.edit("category/createCategory", { cid: "S", title: "SECRET diary", secret: true, locked: true });
  await w.edit("task/addTask", { tid: "hidden", title: "SECRET task", categories: ["S"] });
  await w.settle();
  const h = await helper(w.folder, { id: newId });
  assert.equal((await h.call("list_tasks")).data.total, 0);
  const made = (await h.call(...create("A", "B"))).data;
  await w.settle();
  assert.deepEqual(w.titles(), ["A", "B", "SECRET task"]);
  assert.deepEqual(w.sent.filter(([topic]) => topic === "agent/changes").map(([, , reply]) => reply.data), [{ added: [made.change_id], updated: [] }]);
  // The user sees who did it, allows the secret category and takes both back.
  const { items } = await w.ok("activity", { limit: 5 });
  assert.deepEqual(items.map((item) => [item.kind, item.by.name]), [["change", "Claude Code"]]);
  const secret = await w.ok("verify", { purpose: "secret", connection: newId, method: "os" });
  assert.deepEqual((await w.ok("update", { id: newId, ticket: secret.ticket, patch: { grants: ["S"] } })).connections[0].grants, ["S"]);
  assert.equal((await h.call("list_tasks")).data.total, 3);
  // Normal and secret again: it has to be allowed again.
  await w.edit("category/updateCategorySecret", "S", false);
  await w.edit("category/updateCategorySecret", "S", true);
  assert.deepEqual((await w.ok("state")).connections[0].grants, []);
  assert.equal((await h.call("list_tasks")).data.total, 2);
  const undone = await w.ok("undo", { ids: [made.change_id] });
  assert.deepEqual([undone.changes.map((change) => change.id), undone.skipped], [[made.change_id], []]);
  assert.deepEqual(w.titles(), ["SECRET task"]);
  assert.equal((await w.ok("activity")).undoable, 0);
  await w.ok("clear");
  assert.deepEqual(await w.ok("activity"), { items: [], more: 0, undoable: 0 });
});

test("the app starts with the switch on while the vault is locked: the AI app hears that, and works after the unlock", { timeout: 60000 }, async (t) => {
  const w = await realApp(t);
  await w.signUp("first");
  const id = await w.connect();
  // The app goes, comes back and has not loaded its window yet: nobody is the current account.
  w.s.saveBeforeExit();
  w.s.reset();
  assert.equal(fs.existsSync(path.join(w.folder, "endpoint.json")), false);
  w.account = null;
  await w.start();
  const h = await helper(w.folder, { id });
  assert.equal(error(await h.call("list_tasks")), "locked");
  w.tokens.clear();
  assert.equal(error(await h.call("list_tasks")), "signed_out");
  w.tokens.add("first");
  w.account = "first";
  await w.s.bootstrap("first");
  assert.equal(error(await h.call("list_tasks")), "locked", "the lock screen");
  await w.come("first");
  assert.equal((await h.call("list_tasks")).data.total, 0);
  assert.equal((await w.ok("state")).connections[0].client.name, "claude-code");
  // The switch off: the next start opens nothing.
  await w.ok("switch", { on: false });
  w.s.saveBeforeExit();
  w.s.reset();
  await w.start();
  assert.deepEqual(fs.readdirSync(w.folder), [HELPER]);
});

test("a lock, by hand or by Windows, refuses the change that waits; the user's own change that waits is another matter", { timeout: 60000 }, async (t) => {
  const w = await realApp(t);
  await w.signUp("first");
  const id = await w.connect(), h = await helper(w.folder, { id });
  for (const lock of [() => w.s.lock(), () => w.power.emit("lock-screen")]) {
    const release = w.hold();
    await w.edit("task/addTask", { title: "mine " + w.runs.length });
    await wait(30);
    const calls = [h.start(...create("theirs 1")), h.start(...create("theirs 2"))];
    await h.heard();
    await lock();
    for (const call of calls) assert.equal(error(await h.answer(call)), "locked");
    assert.equal(error(await h.call(...create("theirs 3"))), "locked");
    release();
    await w.settle();
    await w.come("first");
    assert.equal(w.titles().some((title) => title.startsWith("theirs")), false);
    assert.equal((await h.call("list_tasks")).data.total, w.titles().length, "the same pipe goes on");
  }
});

test("signing out with a change waiting, another account, and back again", { timeout: 60000 }, async (t) => {
  const w = await realApp(t);
  await w.signUp("first");
  const id = await w.connect(), h = await helper(w.folder, { id });
  assert.equal((await h.call(...create("A"))).error, undefined);
  await w.settle();
  const release = w.hold();
  await w.edit("task/addTask", { title: "mine" });
  await wait(30);
  const waiting = h.start(...create("theirs"));
  await h.heard();
  w.tokens.delete("first");
  w.s.leaveAccount();
  release();
  assert.equal(error(await h.answer(waiting)), "locked");
  assert.equal(error(await h.call("list_tasks")), "signed_out");
  assert.deepEqual([(await w.ok("state")).locked, (await w.ok("state")).connections], [true, []]);
  // Another account of this PC: the connection is not its own, whatever it asks.
  await w.signUp("second");
  assert.equal(error(await h.call("list_tasks")), "unknown_connection");
  assert.equal(error(await h.call(...create("into the wrong account"))), "unknown_connection");
  assert.deepEqual((await w.ok("state")).connections, []);
  const own = await w.connect("codex");
  assert.equal((await (await helper(w.folder, { id: own })).call("list_tasks")).data.total, 0);
  w.s.leaveAccount();
  w.tokens.add("first");
  await w.come("first");
  assert.deepEqual(w.titles(), ["A", "mine"]);
  assert.equal((await h.call("list_tasks")).data.total, 2);
  assert.deepEqual((await w.ok("state")).connections.map((one) => one.id), [id]);
});

test("a deleted account takes its connections with it", { timeout: 60000 }, async (t) => {
  const w = await realApp(t);
  await w.signUp("first");
  const id = await w.connect(), h = await helper(w.folder, { id });
  assert.equal((await h.call(...create("A"))).error, undefined);
  await w.settle();
  await w.s.forgetAccount("first"); // deleteAccount and accountDeletedElsewhere both end there
  assert.equal(error(await h.call("list_tasks")), "signed_out");
  // The same person signs up again: a new vault, and it knows nothing of the old connection.
  w.servers.clear();
  w.s.saveBeforeExit();
  await w.start();
  await w.signUp("first");
  const again = await helper(w.folder, { id });
  assert.equal(error(await again.call("list_tasks")), "unknown_connection");
  assert.deepEqual((await w.ok("state")).connections, []);
});

test("quitting: the change of an AI app that waits is not made, the user's own is saved, the endpoint is gone", { timeout: 60000 }, async (t) => {
  const w = await realApp(t);
  await w.signUp("first");
  const id = await w.connect(), h = await helper(w.folder, { id }), release = w.hold();
  await w.edit("task/addTask", { title: "first" });
  await wait(30);
  const mine = w.edit("task/addTask", { title: "mine" });
  h.start(...create("theirs"));
  const behind = h.start(...create("theirs too"));
  await h.heard();
  w.s.saveBeforeExit();
  assert.equal(fs.existsSync(path.join(w.folder, "endpoint.json")), false, "before saveBeforeExit returns");
  await mine;
  assert.equal(error(await h.answer(behind)), "closing");
  await h.gone;
  release();
  w.s.reset();
  await w.start();
  await w.come("first");
  assert.deepEqual(w.titles(), ["first", "mine"]);
  assert.deepEqual((await (await helper(w.folder, { id })).call("list_tasks")).data.total, 2);
});

test("nothing of it stops the app: a folder that cannot be made, no place to look for, a service that fails", async (t) => {
  const w = setup(t, { on: true, wire: { ...plainWire, closeFolder: async () => { throw Error("AGENT_FOLDER_OPEN"); } } });
  await w.service.start();
  assert.equal((await w.ok("state")).problem, "AGENT_FOLDER_OPEN");
  const broken = new AgentService(w.workspace, { settings: () => { throw Error("SETTINGS_NOT_READY"); } });
  await broken.start();
  broken.closing();
  broken.locked();
  broken.rowsChanged(w.entry);
  await wait(230);
  assert.deepEqual(await broken.request("state", []), { success: false, data: { code: "AGENT_FAILED" } });
  // What the app calls at its start and at its end.
  assert.match(read("public/electron/core/serviceGroup.js"), /void this\.vaultWorkspaceService\.agentService\(\)\.start\(\);/);
});
