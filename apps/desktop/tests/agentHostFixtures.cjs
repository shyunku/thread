// Shared by the agentHost, agentService and agentEndToEnd tests (#117): the helper's half of the pipe, a
// throwaway folder for the helper file, and a stand-in for AgentVault (agentVault.js) on the synthetic
// account of agentWorld.cjs, which can be locked, held busy or made to fail at any point.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const wire = require("../public/electron/agent/pipeProtocol");
const { agent, World, connection } = require("./agentWorld.cjs");

const NOW = new Date(2026, 11, 28, 14, 30).getTime();
const ID = "A".repeat(22), OTHER = "b".repeat(22);
const EXE = path.join(__dirname, "../public/resources/native/thread-mcp.exe");
const row = (more = {}) => ({ id: ID, name: "Claude Code", app: "claude", read: true, write: true, delete: true, grants: [], ask: true, createdAt: NOW, lastUsedAt: null, client: null, ...more });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
async function until(what, says = "it did not happen in time", ms = 5000) {
  for (const end = Date.now() + ms; ; await wait(5)) {
    const value = await what();
    if (value) return value;
    assert.ok(Date.now() < end, says);
  }
}

/* What main may touch: <temp>/thread-agent-xxxxxx/agent, and the app's own copy of the helper. closing:
   what has to end before the folder can go, a helper that runs in it (aiApp). */
function folderFor(t, { exe = null } = {}) {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "thread-agent-")), source = exe ?? path.join(outer, "own", "thread-mcp.exe");
  if (!exe) { fs.mkdirSync(path.dirname(source)); fs.writeFileSync(source, "helper of this version"); }
  const closing = [];
  t.after(async () => { for (const end of closing) await end(); fs.rmSync(outer, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  return { outer, folder: path.join(outer, "agent"), source, closing };
}
// The real protocol without starting the helper to close the folder: the test's own file is no program.
const plainWire = { ...wire, closeFolder: async (_helper, folder) => { fs.mkdirSync(folder, { recursive: true }); for (const name of fs.readdirSync(folder)) if (name !== "thread-mcp.exe") fs.rmSync(path.join(folder, name), { force: true }); } };

/* The helper: opens the pipe of endpoint.json, says hello and sends what a test tells it to. */
let calls = 0;
const callId = () => (++calls).toString(16).padStart(32, "0");
async function helper(folder, { id = ID, client = { name: "claude-code", version: "2.1.0" } } = {}) {
  const { pipe, secret } = JSON.parse(fs.readFileSync(path.join(folder, wire.ENDPOINT_FILE), "utf8"));
  const socket = net.connect(pipe), reader = wire.createFrameReader(), got = [], waiting = new Set();
  const gone = new Promise((resolve) => socket.on("close", resolve));
  const look = () => { for (const one of [...waiting]) one(); };
  let ended = false;
  socket.on("error", () => {});
  socket.on("data", (chunk) => { reader.push(chunk); for (let message; (message = reader.next());) got.push(message); look(); });
  void gone.then(() => { ended = true; look(); });
  // The next message that fits, taken out of the list; null when the pipe ended without one.
  const next = (fits = () => true) => new Promise((resolve) => {
    const one = () => {
      const at = got.findIndex(fits);
      if (at < 0 && !ended) return;
      waiting.delete(one);
      resolve(at < 0 ? null : got.splice(at, 1)[0]);
    };
    waiting.add(one);
    one();
  });
  const send = (message) => socket.write(wire.encodeFrame(message));
  const nonce = "a1".repeat(32);
  send({ t: "hello", min: 1, max: 1, nonce });
  const welcome = await next();
  if (welcome?.t !== "welcome") return { welcome, gone };
  send({ t: "open", mac: wire.proof(secret, "thread-agent/helper", { min: 1, max: 1, v: welcome.v, helperNonce: nonce, appNonce: welcome.nonce }), connection: id, client, helper: "1.0.0" });
  const self = {
    socket, gone, got, next, send,
    // more: chat and asked, as from an AI app that can show a question.
    start(tool, args = {}, call = callId(), more = {}) { send({ t: "call", id: call, tool, args, ...more }); return call; },
    answer: (call) => next((message) => message.t === "result" && message.id === call),
    call: async (tool, args, more) => self.answer(self.start(tool, args, undefined, more)),
    checked: async (call) => { send({ t: "check", id: call }); return next((message) => message.t === "checked" && message.id === call); },
    cancel: (call) => send({ t: "cancel", id: call }),
    // Main has read everything sent so far: it answers in order, and a check of a new number at once.
    heard: async () => { const probe = callId(); send({ t: "check", id: probe }); await next((message) => message.id === probe); },
    end: () => { socket.destroy(); return gone; },
  };
  return self;
}

/* AgentVault as the contract (.local/issues/280/agent/wiring.md) has it, in memory. */
class StandInVault {
  constructor({ now = () => NOW } = {}) {
    this.world = new World({ now: now() });
    this.rows = new Map(); // connection id -> row
    this.locked = false;
    this.readOnly = false;
    this.busy = null; // a promise: what every change waits for, as for a running sync
    this.fails = {}; // method -> function that throws
    this.log = []; // [method, connection id, tool]
    this.waiting = new Set();
    this.grants = [];
    this.fullOnes = new Set();
  }
  put(...rows) { for (const one of rows) this.rows.set(one.id, one); return this; }
  lock() { this.locked = true; for (const stop of [...this.waiting]) stop(Error("VAULT_LOCKED")); }
  open(method) { if (this.locked) throw Error("VAULT_LOCKED"); this.fails[method]?.(); }
  connections() { this.open("connections"); return [...this.rows.values()].sort((a, b) => b.createdAt - a.createdAt); }
  connection(id) { this.open("connection"); return this.rows.get(id) ?? null; }
  putConnection(value) {
    this.open("putConnection");
    const { limited, full, ...kept } = value;
    this.rows.set(kept.id, kept);
    return kept;
  }
  removeConnection(id) { this.open("removeConnection"); return this.rows.delete(id); }
  touch(id, { now, client } = {}) {
    this.open("touch");
    const old = this.rows.get(id);
    if (!old) return null;
    const next = client ?? old.client;
    if (JSON.stringify(next) === JSON.stringify(old.client) && old.lastUsedAt !== null && now - old.lastUsedAt < 60000) return old;
    const fresh = { ...old, client: next, lastUsedAt: now };
    this.rows.set(id, fresh);
    return fresh;
  }
  keepGrants() {
    this.open("keepGrants");
    let fell = false;
    for (const one of this.rows.values()) {
      const grants = agent.keepGrants(one.grants, this.world.rows);
      if (grants.length !== one.grants.length) { fell = true; this.rows.set(one.id, { ...one, grants }); }
    }
    return fell;
  }
  mine(id) { const found = this.rows.get(id); if (!found) throw Error("AGENT_NOT_FOUND"); return found; }
  passed(id, pass) { return { ...this.mine(id), ...Object.fromEntries((pass ?? []).map((right) => [right, true])) }; }
  read(id, tool, input, now, { pass } = {}) {
    this.open("read");
    this.log.push(["read", id, tool]);
    this.world.now = now;
    return { reply: agent.read(tool, input, this.world.ctx(this.passed(id, pass))).reply };
  }
  preview(id, tool, input, pass, now) {
    this.open("preview");
    this.world.now = now;
    const ctx = this.world.ctx(this.passed(id, pass));
    if (!agent.reads(tool) && !pass.includes("read")) agent.change(tool, input, ctx);
    return agent.outline(tool, input, ctx);
  }
  async change(id, tool, input, { request, now, signal, pass } = {}) {
    this.open("change");
    this.log.push(["change", id, tool]);
    if (this.busy) await new Promise((resolve, reject) => {
      const stop = (error) => { this.waiting.delete(stop); reject(error); };
      this.waiting.add(stop);
      signal?.addEventListener("abort", () => stop(Error("AGENT_CANCELLED")));
      void this.busy.then(() => { this.waiting.delete(stop); resolve(); }, stop);
    });
    if (signal?.aborted) throw Error("AGENT_CANCELLED");
    this.open("begin");
    if (this.readOnly) throw Error("AGENT_READONLY");
    this.world.now = now;
    const done = agent.change(tool, input, { ...this.world.ctx(this.passed(id, pass)), request });
    this.world.save(done);
    this.fails.stored?.();
    return { reply: done.reply, change: done.record?.id ?? null };
  }
  applied(id, request) {
    this.open("applied");
    return this.world.history.find((change) => change.by.id === id && change.request === request)?.id ?? null;
  }
  async undo(ids, options) { this.open("undo"); this.log.push(["undo", ids, options]); return { changes: ids.map((id) => ({ kind: "change", id })), skipped: [] }; }
  activity(options) { this.open("activity"); this.log.push(["activity", options]); return { items: [], more: 0, ...(options.ids ? {} : { undoable: this.world.history.length }) }; }
  addGrant(id, categories, now) { this.open("addGrant"); this.grants.push([id, categories, now]); }
  clear() { this.open("clear"); this.world.history = []; }
  used() { return 0; }
  full(id) { this.open("full"); return this.fullOnes.has(id); }
  expire(now) { this.open("expire"); this.log.push(["expire", now]); }
  titles() { return [...this.world.rows.values()].filter((one) => one.entityType === "task").map((one) => one.fields.title); }
}

module.exports = { NOW, ID, OTHER, EXE, row, wait, deferred, until, folderFor, plainWire, callId, helper, StandInVault, World, connection, agent, wire };
