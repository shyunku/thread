// The pipe between AI apps and Thread as main keeps it (#117, electron/agent/agentHost.js), over real
// pipes in a throwaway folder and with a stand-in for the vault. The last tests run the real helper
// (public/resources/native/thread-mcp.exe, scripts/build-agent-helper.ps1) as an AI app does.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { AgentHost, HELPER, MAX_WAITING, MAX_SAID, REMEMBERED } = require("../public/electron/agent/agentHost");
const { NOW, ID, OTHER, EXE, row, wait, deferred, until, folderFor, plainWire, callId, helper, StandInVault, agent, wire } = require("./agentHostFixtures.cjs");
const { aiApp } = require("./agentAppFixtures.cjs");

const built = { skip: !fs.existsSync(EXE) && "the helper is not built" };

// A host on a folder of its own. host() makes another one there, as the next start of the app does.
function world(t, { exe, wire: own = plainWire, ...more } = {}) {
  const w = { ...folderFor(t, { exe }), now: NOW, why: "locked", events: [] };
  w.vault = new StandInVault({ now: () => w.now }).put(row(), row({ id: OTHER, name: "Codex", app: "codex" }));
  w.make = (options = {}) => {
    const note = (name) => (...args) => w.events.push([name, ...args]);
    const host = new AgentHost({
      folder: w.folder, source: w.source, vault: w.vault, whyClosed: async () => w.why, wire: own, now: () => w.now,
      events: { used: note("used"), changed: note("changed"), limited: note("limited"), full: note("full") }, ...more, ...options,
    });
    t.after(() => host.stop());
    return host;
  };
  w.host = w.make();
  w.files = () => (fs.existsSync(w.folder) ? fs.readdirSync(w.folder).sort() : null);
  w.endpoint = () => { try { return JSON.parse(fs.readFileSync(path.join(w.folder, "endpoint.json"), "utf8")); } catch { return null; } };
  w.on = async () => { await w.host.start(); assert.equal(w.host.problem, null); };
  w.join = (options) => helper(w.folder, options);
  return w;
}
const create = (...titles) => ["create_tasks", { tasks: titles.map((title) => ({ title })) }];
const refused = (answer, code) => { assert.equal(answer?.error, true, JSON.stringify(answer)); assert.equal(answer.data.error, code, JSON.stringify(answer)); assert.ok(answer.data.message.length > 10); return answer.data.message; };
const fine = (answer) => { assert.equal(answer?.error, undefined, JSON.stringify(answer)); return answer.data; };

/* ------------------------------ On and off ------------------------------ */

test("switched on: the helper and the endpoint are there; twice on is once; off takes the endpoint away and keeps the helper", async (t) => {
  const w = world(t);
  await Promise.all([w.host.start(), w.host.start()]);
  await w.host.start();
  assert.deepEqual(w.files(), ["endpoint.json", HELPER]);
  assert.equal(fs.readFileSync(path.join(w.folder, HELPER), "utf8"), "helper of this version");
  const first = w.endpoint(), h = await w.join();
  assert.deepEqual(fine(await h.call("list_tasks")).tasks, []);
  await w.host.stop();
  assert.deepEqual(w.files(), [HELPER]);
  assert.deepEqual(await h.next(), { t: "bye", code: "closing" });
  await h.gone;
  await w.host.stop();
  await w.on();
  assert.notEqual(w.endpoint().pipe, first.pipe, "every start has a name and a secret of its own");
  assert.notEqual(w.endpoint().secret, first.secret);
  fine(await (await w.join()).call("list_tasks"));
});

test("off and on again quickly ends as pressed last, and nothing is left of what came before", async (t) => {
  const w = world(t);
  // Off at every stage of a start: before it began, while the folder closes, while the pipe opens.
  for (const pause of [0, 1, 3, 8]) {
    const starting = w.host.start();
    if (pause) await wait(pause);
    const stopping = w.host.stop();
    await starting;
    await stopping;
    assert.equal(w.host.run, null);
    assert.equal(w.host.problem, null);
    assert.equal(w.endpoint(), null, "after " + pause + " ms");
  }
  for (let i = 0; i < 4; i++) { void w.host.start(); void w.host.stop(); }
  await w.host.start();
  assert.equal(w.host.problem, null);
  fine(await (await w.join()).call("list_tasks"));
  void w.host.start();
  void w.host.stop();
  void w.host.start();
  await w.host.stop();
  await w.host.turn;
  assert.equal(w.endpoint(), null);
  assert.equal(w.host.run, null);
});

test("what goes wrong while switching on is named, leaves no way in, and the next try works", async (t) => {
  const broken = {}, w = world(t, { wire: new Proxy(plainWire, { get: (own, name) => broken[name] ?? own[name] }) });
  const fails = async (code, how) => {
    Object.assign(broken, how);
    await w.host.start();
    assert.equal(w.host.problem, code);
    assert.equal(w.host.run, null);
    assert.equal(w.endpoint(), null);
    for (const name of Object.keys(how)) delete broken[name];
  };
  await fails("AGENT_FOLDER_OPEN", { closeFolder: async () => { throw Error("AGENT_FOLDER_OPEN"); } });
  assert.equal(w.files(), null, "nothing is put into a folder that others may change");
  let server;
  await fails("AGENT_PIPE_FAILED", { createPipeServer: () => ({ listen: async () => { throw Error("EACCES"); }, close: async () => {} }) });
  await fails("AGENT_PIPE_FAILED", { createPipeServer: (options) => (server = wire.createPipeServer(options)), writeEndpoint: async () => { throw Error("ENOSPC"); } });
  await assert.rejects(new Promise((resolve, reject) => require("node:net").connect(w.host.run?.endpoint.pipe ?? wire.createEndpoint().pipe).on("connect", resolve).on("error", reject)));
  assert.equal(server.size, 0);
  fs.renameSync(w.source, w.source + ".away");
  await fails("AGENT_HELPER_MISSING", {});
  fs.renameSync(w.source + ".away", w.source);
  await w.on();
  fine(await (await w.join()).call("list_tasks"));
  await w.host.stop();
  // Off while it failed: no problem to show for something that is off.
  Object.assign(broken, { closeFolder: async () => { await wait(20); throw Error("AGENT_FOLDER_OPEN"); } });
  const starting = w.host.start();
  void w.host.stop();
  await starting;
  assert.equal(w.host.problem, null);
});

test("after a crash the next start replaces the endpoint; the one that quits late leaves the new one alone", async (t) => {
  const w = world(t);
  await w.on();
  const old = w.endpoint(), crashed = w.host;
  // No stop(): the file stays, as after a crash.
  w.host = w.make();
  await w.on();
  assert.notEqual(w.endpoint().pipe, old.pipe);
  const now = w.endpoint();
  crashed.quit();
  assert.deepEqual(w.endpoint(), now);
  w.host.quit();
  assert.equal(w.endpoint(), null, "gone when quit() returns: nothing runs after it");
});

/* ------------------------------ The helper file ------------------------------ */

test("the helper is put there again when its bytes are not the app's own", async (t) => {
  const w = world(t), file = path.join(w.folder, HELPER), own = "helper of this version";
  fs.mkdirSync(w.folder, { recursive: true });
  fs.writeFileSync(file, "something else of the same length"); // changed by somebody, or an older version
  fs.writeFileSync(path.join(w.folder, HELPER + ".1a2b3c4d.old"), "an earlier one");
  await w.on();
  assert.equal(fs.readFileSync(file, "utf8"), own);
  assert.deepEqual(w.files(), ["endpoint.json", HELPER]);
  await w.host.stop();
  const before = fs.statSync(file).mtimeMs;
  await wait(20);
  await w.on();
  assert.equal(fs.statSync(file).mtimeMs, before, "the same bytes are not written again");
});

test("a helper that can neither be replaced nor renamed stays, and the feature says so", async (t) => {
  const w = world(t), file = path.join(w.folder, HELPER);
  // A folder with something in it stands in for a file that cannot be replaced; its name cannot change
  // because a program works in it.
  fs.mkdirSync(path.join(file, "inside"), { recursive: true });
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000); console.log(1)"], { cwd: path.join(file, "inside"), windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((resolve) => child.stdout.once("data", resolve));
  try {
    await w.host.start();
    assert.equal(w.host.problem, "AGENT_HELPER_MISSING");
    assert.deepEqual(w.files(), [HELPER], "no half copy is left");
    assert.equal(w.host.run, null);
  } finally {
    child.kill();
    await new Promise((resolve) => (child.exitCode === null && child.signalCode === null ? child.once("exit", resolve) : resolve()));
  }
});

/* ------------------------------ What an AI app is told ------------------------------ */

test("the state decides after the input: the same words for a wrong input whatever the state is", async (t) => {
  const w = world(t);
  await w.on();
  const h = await w.join(), stranger = await w.join({ id: "Z".repeat(22) });
  const bad = async () => [refused(await h.call("list_tasks", { nonsense: 1 }), "invalid_input"), refused(await h.call("no_such_tool"), "unknown_tool")];
  const open = await bad();
  // The new command only works once the registration of the cut one is gone from the AI app.
  assert.match(refused(await stranger.call("list_tasks"), "unknown_connection"), /MCP.*old registration/);
  w.vault.lock();
  assert.deepEqual(await bad(), open);
  assert.match(refused(await h.call("list_tasks"), "locked"), /unlock Thread/);
  assert.match(refused(await h.call(...create("A")), "locked"), /Nothing was changed/);
  assert.equal(refused(await stranger.call("list_tasks"), "locked"), refused(await h.call("list_tasks"), "locked"), "a locked Thread does not tell which connections it has");
  w.why = "signed_out";
  refused(await h.call("list_tasks"), "signed_out");
  w.vault.locked = false;
  fine(await h.call("list_tasks"));
  w.vault.rows.delete(ID);
  refused(await h.call("list_tasks"), "unknown_connection");
  refused(await h.call(...create("A")), "unknown_connection");
  assert.deepEqual(w.vault.titles(), []);
  assert.equal(w.host.lanes.has("Z".repeat(22)), false, "a made-up connection leaves nothing behind");
});

test("a connection in use is noted with the name its AI app gives itself, once and not for every call", async (t) => {
  const w = world(t);
  await w.on();
  const h = await w.join();
  await until(() => w.events.length === 1);
  assert.deepEqual(w.vault.rows.get(ID).client, { name: "claude-code", version: "2.1.0" });
  assert.equal(w.vault.rows.get(ID).lastUsedAt, NOW);
  fine(await h.call("list_tasks"));
  fine(await h.call("list_categories"));
  assert.deepEqual(w.events, [["used"]]);
  w.now += 61000;
  fine(await h.call("list_tasks"));
  assert.deepEqual(w.events, [["used"], ["used"]]);
  // A helper without a name keeps the one that is known.
  await w.join({ client: {} });
  await wait(30);
  assert.equal(w.vault.rows.get(ID).client.name, "claude-code");
});

test("a device that may only read, a right that is missing, and an error nobody expected", async (t) => {
  const w = world(t), said = t.mock.method(console, "error", () => {});
  await w.on();
  const h = await w.join();
  w.vault.readOnly = true;
  refused(await h.call(...create("A")), "read_only_device");
  w.vault.readOnly = false;
  w.vault.put(row({ write: false, delete: false }));
  refused(await h.call(...create("A")), "not_allowed");
  w.vault.put(row({ read: false, delete: false }));
  refused(await h.call("list_tasks"), "not_allowed");
  w.vault.put(row());
  assert.equal(said.mock.callCount(), 0);
  w.vault.fails.read = () => { throw Error("SECRET diary is broken"); };
  assert.equal(refused(await h.call("list_tasks"), "failed"), agent.refusal(Error("x")).message);
  w.vault.fails.begin = () => { throw Error("SECRET diary is broken"); };
  refused(await h.call(...create("A")), "failed");
  assert.deepEqual(said.mock.calls.map((call) => call.arguments), [["AGENT_CALL_FAILED"], ["AGENT_CALL_FAILED"]], "the log says that, and nothing of what");
  // No room for the record: the rules' own words, and the window hears of it.
  w.vault.fails.begin = () => { throw agent.fail("history_full", "Nothing was changed, there is no room."); };
  refused(await h.call(...create("A")), "history_full");
  assert.deepEqual(w.events.filter(([name]) => name === "full"), [["full"]]);
  assert.equal(said.mock.callCount(), 2);
  w.vault.fails = {};
  fine(await h.call("list_tasks"));
  assert.deepEqual(w.vault.titles(), []);
});

test("an answer that does not fit is replaced by a short one; a change says that it was made", async (t) => {
  const w = world(t);
  await w.on();
  const h = await w.join(), long = "가".repeat(9000);
  const made = fine(await h.call("create_tasks", { tasks: Array.from({ length: 6 }, (_, i) => ({ title: "t" + i, memo: long })) }));
  // The real answers stay under 256 KB by their own limits, so a vault that says far more stands in.
  const read = w.vault.read.bind(w.vault), change = w.vault.change.bind(w.vault), pad = "x".repeat(wire.MAX_FRAME);
  w.vault.read = (...args) => ({ reply: { ...read(...args).reply, pad } });
  w.vault.change = async (...args) => { const done = await change(...args); return { ...done, reply: { ...done.reply, pad } }; };
  refused(await h.call("get_task", { task_id: made.tasks[0].task_id }), "too_long");
  const call = h.start(...create("A")), answer = await h.answer(call);
  assert.equal(answer.error, undefined);
  assert.match(answer.text, new RegExp(`change_id ${w.vault.applied(ID, call)}\\).*too long to send.*Do not repeat`));
  assert.ok(w.vault.titles().includes("A"));
  w.vault.read = read;
  fine(await h.call("list_tasks"));
});

/* ------------------------------ Waiting ------------------------------ */

test("a connection that floods Thread waits behind itself: others are served in between", async (t) => {
  const w = world(t), order = [];
  await w.on();
  const loud = await w.join(), quiet = await w.join({ id: OTHER }), read = w.vault.read.bind(w.vault);
  w.vault.read = (id, ...rest) => { order.push(id === ID ? "loud" : "quiet"); for (const end = performance.now() + 15; performance.now() < end;); return read(id, ...rest); };
  const calls = Array.from({ length: 40 }, () => loud.start("list_tasks"));
  await loud.heard();
  const at = performance.now();
  fine(await quiet.call("list_tasks"));
  const took = performance.now() - at;
  assert.ok(order.indexOf("quiet") <= order.filter((who) => who === "loud").length && order.indexOf("quiet") < 5, "served at " + order.indexOf("quiet"));
  assert.ok(took < 400, "waited " + took + " ms");
  const answers = await Promise.all(calls.map((call) => loud.answer(call))), done = answers.filter((answer) => !answer.error);
  // One or two more than fit, because the first ones were answered while the rest came in.
  assert.ok(done.length >= MAX_WAITING && done.length <= MAX_WAITING + 3, done.length + " answered");
  for (const answer of answers) if (answer.error) refused(answer, "busy");
  assert.equal(order.length, done.length + 1);
  fine(await loud.call("list_tasks"));
});

test("a pipe that says far more than anybody asks for is cut; the other ones stay", async (t) => {
  const w = world(t);
  await w.on();
  const loud = await w.join(), quiet = await w.join({ id: OTHER });
  const frame = wire.encodeFrame({ t: "cancel", id: callId() });
  loud.socket.write(Buffer.concat(Array(MAX_SAID).fill(frame)));
  await wait(100);
  assert.equal(loud.socket.destroyed, false);
  loud.socket.write(frame);
  await loud.gone;
  fine(await quiet.call("list_tasks"));
  fine(await (await w.join()).call("list_tasks"));
});

test("changes of one connection run one after another, in their order; those of two do not wait for each other here", async (t) => {
  const w = world(t), first = deferred();
  await w.on();
  const a = await w.join(), again = await w.join(), b = await w.join({ id: OTHER });
  w.vault.busy = first.promise;
  const calls = [a.start(...create("1")), a.start(...create("2"))];
  await a.heard();
  const third = again.start(...create("3")), other = b.start(...create("x"));
  await again.heard();
  await b.heard();
  assert.deepEqual(w.vault.log.filter(([kind]) => kind === "change").map(([, id]) => id), [ID, OTHER]);
  // Reading goes on meanwhile, also for the connection whose change waits.
  assert.equal(fine(await a.call("list_tasks")).total, 0);
  w.vault.busy = null;
  first.resolve();
  for (const [h, call] of [[a, calls[0]], [a, calls[1]], [again, third], [b, other]]) fine(await h.answer(call));
  assert.deepEqual(w.vault.titles().filter((title) => title !== "x"), ["1", "2", "3"]);
  assert.equal(w.events.filter(([name]) => name === "changed").length, 4);
});

test("locked, switched off, quit or cut while changes wait: none of them happens, and each AI app hears why", async (t) => {
  const cases = [
    ["locked", (w) => { w.vault.lock(); w.host.refuseWaiting("locked"); }],
    // Signing out locks as well; the state is asked from main's record by the time a call hears it.
    ["turned_off", (w) => { void w.host.stop(); }],
    ["unknown_connection", (w) => { w.vault.rows.delete(ID); w.host.forget(ID); }],
  ];
  for (const [code, happens] of cases) {
    const w = world(t), held = deferred();
    await w.on();
    const h = await w.join();
    w.vault.busy = held.promise;
    const calls = [h.start(...create("in the vault")), h.start(...create("behind it")), h.start(...create("last"))];
    await h.heard();
    happens(w);
    for (const call of calls) refused(await h.answer(call), code);
    held.resolve();
    await wait(30);
    assert.deepEqual(w.vault.titles(), [], code);
    assert.equal(w.events.some(([name]) => name === "changed"), false);
  }
  // Quitting is one go: what waits here hears it, the pipe is closed, nothing is changed.
  const w = world(t), held = deferred();
  await w.on();
  const h = await w.join();
  w.vault.busy = held.promise;
  h.start(...create("in the vault"));
  const behind = h.start(...create("behind it"));
  await h.heard();
  w.host.quit();
  assert.equal(w.endpoint(), null);
  refused(await h.answer(behind), "closing");
  assert.equal((await h.next((message) => message.t === "bye")).code, "closing");
  await h.gone;
  held.resolve();
  await wait(30);
  assert.deepEqual(w.vault.titles(), []);
});

test("a change already begun when the switch goes off is made and answered", async (t) => {
  const w = world(t), change = StandInVault.prototype.change;
  await w.on();
  const h = await w.join(), ends = deferred();
  w.vault.change = async function (...args) { const done = await change.apply(this, args); await ends.promise; return done; };
  const call = h.start(...create("A"));
  await until(() => w.vault.titles().length);
  const stopping = w.host.stop();
  setTimeout(ends.resolve, 50);
  assert.equal(fine(await h.answer(call)).tasks[0].title, "A");
  await stopping;
  await h.gone;
});

test("cancel: what has not started does not start; a late one changes nothing", async (t) => {
  const w = world(t), held = deferred();
  await w.on();
  const h = await w.join();
  w.vault.busy = held.promise;
  const [running, waiting, kept] = [h.start(...create("1")), h.start(...create("2")), h.start(...create("3"))];
  h.cancel(waiting);
  refused(await h.answer(waiting), "cancelled");
  h.cancel(running);
  refused(await h.answer(running), "cancelled");
  await h.heard();
  w.vault.busy = null;
  held.resolve();
  fine(await h.answer(kept));
  assert.deepEqual(w.vault.titles(), ["3"]);
  h.cancel(kept);
  h.cancel(callId());
  await h.heard();
  assert.deepEqual(h.got, []);
  assert.equal((await h.checked(kept)).state, "applied");
  // One that has begun ends with its result.
  const ends = deferred(), change = w.vault.change.bind(w.vault);
  w.vault.change = async (...args) => { const done = await change(...args); await ends.promise; return done; };
  const begun = h.start(...create("4"));
  await until(() => w.vault.titles().includes("4"));
  h.cancel(begun);
  await h.heard();
  ends.resolve();
  fine(await h.answer(begun));
});

test("a change that stood behind others for too long is told to try again", async (t) => {
  const w = world(t, { wait: 80 }), held = deferred();
  await w.on();
  const h = await w.join();
  w.vault.busy = held.promise;
  const calls = [h.start(...create("1")), h.start(...create("2"))];
  await h.heard();
  await wait(120);
  w.vault.busy = null;
  held.resolve();
  fine(await h.answer(calls[0]));
  refused(await h.answer(calls[1]), "busy");
  // The vault's own wait ends the same way.
  w.vault.fails.begin = () => { throw Error("VAULT_BUSY"); };
  refused(await h.call(...create("3")), "busy");
  assert.deepEqual(w.vault.titles(), ["1"]);
});

test("calls of a helper that is gone are dropped after a while, unless it asks for them again", async (t) => {
  const w = world(t, { gone: 150 });
  for (const comesBack of [false, true]) {
    const held = deferred(), before = w.vault.titles().length;
    await w.on();
    const h = await w.join();
    w.vault.busy = held.promise;
    const calls = [h.start(...create("1")), h.start(...create("2"))];
    await h.heard();
    await h.end();
    let checks = [];
    if (comesBack) { const again = await w.join(); checks = calls.map((call) => again.checked(call)); await again.heard(); }
    await wait(250);
    w.vault.busy = null;
    held.resolve();
    for (const check of checks) { const answer = await check; assert.equal(answer.state, "applied"); assert.ok(answer.data.change_id); }
    await wait(30);
    assert.equal(w.vault.titles().length - before, comesBack ? 2 : 0);
    assert.equal([...w.host.lanes.values()].reduce((sum, lane) => sum + lane.jobs.size, 0), 0);
    await w.host.stop();
  }
});

/* ------------------------------ Limits ------------------------------ */

test("after 200 changes in ten minutes a connection hears from when it works again; others go on", async (t) => {
  const w = world(t);
  await w.on();
  w.now = NOW + 30000;
  const h = await w.join(), other = await w.join({ id: OTHER });
  const twenty = (n) => ["create_tasks", { tasks: Array.from({ length: 20 }, (_, i) => ({ title: `${n}-${i}` })) }];
  for (let i = 0; i < 9; i++) fine(await h.call(...twenty(i)));
  // What changed nothing does not count.
  const id = fine(await h.call("list_tasks")).tasks[0].task_id, title = fine(await h.call("get_task", { task_id: id })).title;
  for (let i = 0; i < 30; i++) assert.equal(fine(await h.call("update_tasks", { tasks: [{ task_id: id, title }] })).change_id, null);
  w.now += 60000;
  fine(await h.call(...twenty(9)));
  assert.equal(w.host.limitedUntil(ID), null);
  const until = NOW + 630000, says = refused(await h.call(...create("one more")), "rate_limited");
  assert.match(says, /works again from 14:41 \(local time\)/, "the first nine calls were at 14:30:30");
  refused(await h.call(...create("one more")), "rate_limited");
  assert.deepEqual(w.events.filter(([name]) => name === "limited"), [["limited", until]], "told once");
  assert.equal(w.host.limitedUntil(ID), until);
  assert.equal(w.host.limitedUntil(OTHER), null);
  fine(await h.call("list_tasks"));
  // Deleting has a limit of its own.
  fine(await h.call("delete_tasks", { task_ids: [id] }));
  fine(await other.call(...create("mine")));
  w.now = until + 1000;
  assert.equal(w.host.limitedUntil(ID), null);
  fine(await h.call(...create("one more")));
});

/* ------------------------------ After a lost answer ------------------------------ */

test("check: applied, not applied and unknown, also after Thread started again", async (t) => {
  const w = world(t);
  await w.on();
  const h = await w.join(), made = h.start(...create("A"));
  const change = fine(await h.answer(made)).change_id;
  const applied = await h.checked(made);
  assert.deepEqual([applied.state, Object.keys(applied).sort()], ["applied", ["id", "state", "t", "text"]]);
  assert.match(applied.text, new RegExp(`change_id ${change}\\).*Do not repeat`));
  // Refused, or never heard of: main promises that it did not and will not happen.
  const bad = h.start("complete_tasks", { tasks: [{ task_id: "nobody" }] }), never = callId();
  refused(await h.answer(bad), "not_found");
  for (const call of [bad, never]) assert.deepEqual(await h.checked(call), { t: "checked", id: call, state: "not_applied" });
  refused(await h.answer(h.start(...create("late"), never)), "repeated_call");
  refused(await h.answer(h.start(...create("twice"), made)), "repeated_call");
  assert.deepEqual(w.vault.titles(), ["A"]);
  // Another connection learns nothing about it.
  assert.equal((await (await w.join({ id: OTHER })).checked(made)).state, "not_applied");
  // The user cleared the records a moment later: still applied, in this run.
  const records = w.vault.world.history;
  w.vault.clear();
  assert.equal((await h.checked(made)).state, "applied");
  w.vault.world.history = records;
  // While locked nobody can say.
  w.vault.locked = true;
  assert.equal((await h.checked(made)).state, "unknown");
  w.vault.locked = false;
  w.vault.rows.delete(ID);
  assert.equal((await h.checked(bad)).state, "unknown", "cut, or of another account");
  w.vault.put(row());
  w.host.quit();
  w.host = w.make();
  await w.on();
  const later = await w.join();
  assert.equal((await later.checked(made)).state, "applied");
  assert.equal((await later.checked(callId())).state, "not_applied");
});

test("check on a call that still runs is answered when it ends, with its result", async (t) => {
  const w = world(t);
  await w.on();
  for (const [call, code] of [[create("A"), null], [["complete_tasks", { tasks: [{ task_id: "nobody" }] }], "not_found"]]) {
    const held = deferred(), h = await w.join();
    w.vault.busy = held.promise;
    const id = h.start(...call);
    await h.heard();
    await h.end(); // the pipe breaks with the answer on its way
    const again = await w.join(), checked = again.checked(id);
    await again.heard();
    w.vault.busy = null;
    held.resolve();
    const answer = await checked;
    if (code) assert.deepEqual(answer, { t: "checked", id, state: "not_applied" });
    else { assert.equal(answer.state, "applied"); assert.equal(answer.data.tasks[0].title, "A"); }
    refused(await again.answer(again.start(...call, id)), "repeated_call");
  }
  assert.deepEqual(w.vault.titles(), ["A"]);
});

test("something fails after a change was stored: it is reported as made", async (t) => {
  const w = world(t);
  await w.on();
  const h = await w.join();
  w.vault.fails.stored = () => { throw Error("SOMETHING"); };
  const call = h.start(...create("A")), data = fine(await h.answer(call));
  assert.equal(data.change_id, w.vault.applied(ID, call));
  assert.match(data.message, /was applied.*Do not repeat/);
  assert.equal(w.events.filter(([name]) => name === "changed").length, 1);
});

test("what is remembered of a connection has an end", async (t) => {
  const w = world(t);
  await w.on();
  const h = await w.join(), first = callId();
  assert.equal((await h.checked(first)).state, "not_applied");
  const lane = w.host.lanes.get(ID);
  for (let i = 0; i < REMEMBERED + 5; i++) w.host.settle(lane, "made" + i, null);
  assert.equal(lane.settled.size, REMEMBERED);
  assert.equal(lane.settled.has(first), false);
});

test("nobody can be asked: a missing right is told, and a request for the secret categories has its usual answer", async (t) => {
  const w = world(t);
  await w.on();
  const h = await w.join(), first = fine(await h.call("request_secret_access", { reason: "to\nplan your week" }));
  assert.deepEqual(fine(await h.call("request_secret_access")), first);
  w.vault.put(row({ read: false, delete: false }));
  refused(await h.call("request_secret_access"), "not_allowed");
  refused(await h.call("delete_tasks", { task_ids: ["a"] }), "not_allowed");
});

// What is asked is in agentAsk.test.cjs; here only what the host does with it.
test("a call that has to be asked waits beside the others, is looked at first and counts from the answer", async (t) => {
  const asked = [], said = [], asks = { right: (one) => { asked.push(one); return new Promise((resolve) => said.push(resolve)); }, secret: async () => {}, saidNo: ({ asked: { action } }) => (action === "decline" ? "refused_by_user" : null) };
  const w = world(t, { asks, wait: 60 });
  await w.on();
  w.vault.put(row({ delete: false }));
  const h = await w.join(), ids = fine(await h.call(...create("A", "B"))).tasks.map((task) => task.task_id), remove = (...task_ids) => ["delete_tasks", { task_ids }];
  const call = h.start(...remove(ids[0]), undefined, { chat: true, asked: { token: "f".repeat(32), action: "accept" } });
  await until(() => asked.length);
  assert.deepEqual([asked[0].tool, asked[0].lacks, asked[0].what, asked[0].chat, asked[0].asked], ["delete_tasks", ["delete"], { count: 1, items: [{ title: "A", due: null }] }, true, { token: "f".repeat(32), action: "accept" }]);
  fine(await h.call(...create("C"))); // goes on meanwhile
  refused(await h.call(...remove("nobody")), "not_found");
  assert.equal(asked.length, 1);
  await wait(80); // longer than a change may stand in its queue
  let spent = 0;
  said[0]({ pass: () => ["delete"], spent: () => { spent++; } });
  fine(await h.answer(call));
  assert.deepEqual([w.vault.titles().sort(), spent], [["B", "C"], 1]);
  // The question for the chat goes out as it is, and the call has not happened.
  const other = h.start(...remove(ids[1]), undefined, { chat: true });
  await until(() => asked.length === 2);
  said[1]({ ask: { token: "e".repeat(32), message: "?" } });
  assert.deepEqual(await h.answer(other), { t: "result", id: other, ask: { token: "e".repeat(32), message: "?" } });
  assert.equal((await h.checked(other)).state, "not_applied");
  // Taken back while it is asked: the asker is told, and an answer that still comes does nothing.
  const gone = h.start(...remove(ids[1]));
  await until(() => asked.length === 3);
  h.cancel(gone);
  refused(await h.answer(gone), "cancelled");
  assert.equal(asked[2].signal.aborted, true);
  said[2]({ pass: () => ["delete"], spent: () => {} });
  await wait(20);
  assert.deepEqual(w.vault.titles().sort(), ["B", "C"]);
});

test("a limit that is reached is told before anybody is asked", async (t) => {
  let asked = 0;
  const w = world(t, { asks: { right: async () => { asked++; return { pass: () => ["delete"], spent: () => {} }; }, secret: async () => {} } });
  await w.on();
  const h = await w.join(), { CHANGES } = agent.limits;
  for (let left = CHANGES; left > 0; left -= 20) fine(await h.call(...create(...Array.from({ length: 20 }, (_, i) => "t" + i))));
  w.vault.put(row({ write: false }));
  refused(await h.call(...create("one more")), "rate_limited");
  assert.equal(asked, 0);
});

/* ------------------------------ The helper in the installer ------------------------------ */

test("packing builds both helpers and puts them where the app looks; one that does not build stops it", { skip: process.platform !== "win32" }, async (t) => {
  const { outer } = folderFor(t), at = (...names) => path.join(outer, "project", ...names), pack = require("../public/electron/modules/buildAuthHelper");
  const trust = ["public", "build"].map((name) => at(name, "resources/update-trust/root.json"));
  for (const file of trust) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.copyFileSync(path.join(__dirname, "../public/resources/update-trust/root.json"), file); }
  fs.mkdirSync(at("scripts"));
  const script = (name, exe, more = "") => fs.writeFileSync(at("scripts", name), `$ErrorActionPreference = 'Stop'\n$out = Join-Path (Split-Path -Parent $PSScriptRoot) 'public/resources/native'\nNew-Item -ItemType Directory -Path $out -Force | Out-Null\n${more}\nSet-Content -LiteralPath (Join-Path $out '${exe}') -Value 'fresh ${exe}'\n`);
  script("build-auth-helper.ps1", "thread-auth.exe");
  script("build-agent-helper.ps1", HELPER);
  fs.mkdirSync(at("build/resources/native"), { recursive: true });
  fs.writeFileSync(at("build/resources/native", HELPER), "the one of the last build");
  const context = { electronPlatformName: "win32", packager: { projectDir: at() } };
  await pack(context);
  for (const exe of ["thread-auth.exe", HELPER]) assert.match(fs.readFileSync(at("build/resources/native", exe), "utf8"), new RegExp("fresh " + exe));
  script("build-agent-helper.ps1", HELPER, "throw 'MCP helper compilation failed.'");
  await assert.rejects(pack(context), /MCP helper compilation failed/);
  await pack({ ...context, electronPlatformName: "darwin" });
  assert.match(require("../package.json").scripts["build:agent-helper"], /-File scripts\/build-agent-helper\.ps1$/);
});

test("the installer carries each helper once: in the resources, where the app looks, not in app.asar as well", () => {
  // The packager's own rules for the "files" and "extraResources" of package.json.
  const { getFileMatchers, getMainFileMatchers } = require("app-builder-lib/out/fileMatcher");
  const root = path.join(__dirname, ".."), out = path.join(root, "dist"), config = require("../package.json").build, same = (text) => text;
  const info = { projectDir: root, buildResourcesDir: "build", isPrepackedAppAsar: false, config, debugLogger: { isEnabled: false } };
  const taken = (matchers, name) => matchers.some((matcher) => !path.relative(matcher.from, path.join(root, name)).startsWith("..") && matcher.createFilter()(path.join(root, name), { isDirectory: () => false }));
  const asar = getMainFileMatchers(root, "app", same, config.win, { info }, out, false);
  const resources = getFileMatchers(config, "extraResources", "resources", { macroExpander: same, customBuildOptions: config.win, globalOutDir: out, defaultSrc: root });
  for (const exe of ["thread-auth.exe", HELPER]) assert.deepEqual([taken(asar, "build/resources/native/" + exe), taken(resources, "build/resources/native/" + exe)], [false, true], exe);
  for (const name of ["package.json", "build/index.html", "build/electron/core/main.js", "build/resources/update-trust/root.json", "build/tray/icon.png"]) assert.ok(taken(asar, name), name);
});

/* ------------------------------ The real helper ------------------------------ */

test("the real helper: an AI app reads and changes through it, and hears about locked, off, on again and quit", { ...built, timeout: 60000 }, async (t) => {
  const w = world(t, { exe: EXE, wire });
  await w.on();
  const file = path.join(w.folder, HELPER);
  assert.ok(fs.readFileSync(file).equals(fs.readFileSync(EXE)));
  const ai = await aiApp(w.closing, file, ID).begin();
  await until(() => w.vault.rows.get(ID).client);
  assert.deepEqual(w.vault.rows.get(ID).client, { name: "synthetic-ai", version: "9.9" }, "known before any call");
  assert.equal((await ai.tools()).length, 15);
  const made = await ai.call("create_tasks", { tasks: [{ title: "장보기 🛒", due_date: "2026-12-31" }] });
  assert.equal(made.failed, false, made.text);
  assert.equal(made.data.tasks[0].title, "장보기 🛒");
  assert.equal((await ai.call("list_tasks")).data.total, 1);
  const wrong = await ai.call("get_task", { task_id: "nobody" });
  assert.deepEqual([wrong.failed, /not_found/.test(wrong.text)], [true, true]);
  // The helper names what stays open while Thread is locked, off, on again and closed.
  w.vault.locked = true;
  const locked = await ai.call("list_tasks");
  assert.deepEqual([locked.failed, /Thread is locked/.test(locked.text)], [true, true]);
  w.vault.locked = false;
  await w.host.stop();
  await wait(100); // the pipe is really gone then; a call in between is lost and looked for again for 3 s
  const off = await ai.call("list_tasks");
  assert.deepEqual([off.failed, /not open on this PC, or MCP is turned off/.test(off.text)], [true, true]);
  await w.on();
  assert.equal((await ai.call("list_tasks")).data.total, 1, "the same helper finds the new pipe");
  w.host.quit();
  await wait(100);
  assert.match((await ai.call(...create("B"))).text, /not open on this PC/);
  assert.deepEqual(w.vault.titles(), ["장보기 🛒"]);
  await ai.end();
});

test("the real helper: a pipe that breaks after a change does not make it twice", { ...built, timeout: 60000 }, async (t) => {
  const broken = { next: false }, cut = { ...wire, createPipeServer: ({ handlers, ...rest }) => wire.createPipeServer({ ...rest, handlers: { ...handlers, call: async (session, call) => {
    if (!broken.next) return handlers.call(session, call);
    broken.next = false;
    // The change is made, and its answer gets lost.
    await handlers.call({ ...session, send: () => {} }, call);
    throw Error("LOST");
  } } }) };
  const w = world(t, { exe: EXE, wire: cut });
  await w.on();
  const ai = await aiApp(w.closing, path.join(w.folder, HELPER), ID).begin();
  broken.next = true;
  const made = await ai.call(...create("A"));
  assert.equal(made.failed, false, made.text);
  assert.match(made.text, /was applied \(change_id/);
  assert.deepEqual(w.vault.titles(), ["A"]);
  // The same with a call that was refused: the helper tries it once more and passes the refusal on.
  broken.next = true;
  const refusal = await ai.call("complete_tasks", { tasks: [{ task_id: "nobody" }] });
  assert.deepEqual([refusal.failed, /not_found/.test(refusal.text)], [true, true]);
  await ai.end();
});

test("the real helper: one in use is replaced by the new version and goes at a later start", { ...built, timeout: 60000 }, async (t) => {
  const w = world(t, { exe: EXE, wire }), file = path.join(w.folder, HELPER), own = fs.readFileSync(EXE);
  await w.on();
  await w.host.stop();
  // Another version: the same program with a few bytes behind it.
  fs.writeFileSync(file, Buffer.concat([own, Buffer.from("older version")]));
  const ai = await aiApp(w.closing, file, ID).begin();
  await w.on();
  assert.ok(fs.readFileSync(file).equals(own));
  const old = w.files().filter((name) => name.endsWith(".old"));
  assert.equal(old.length, 1, "it cannot be deleted while the AI app runs it");
  assert.deepEqual(w.files().filter((name) => /\.(new|tmp)$/.test(name)), []);
  assert.equal((await ai.call("list_tasks")).failed, false, "the running one works on");
  // Another start while it still runs, then one after it ended.
  await w.host.stop();
  await w.on();
  assert.equal(w.files().filter((name) => name.endsWith(".old")).length, 1);
  assert.equal((await ai.call("list_tasks")).failed, false);
  await ai.end();
  await w.host.stop();
  await w.on();
  assert.deepEqual(w.files(), ["endpoint.json", HELPER]);
});
