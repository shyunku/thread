// AI apps and Thread as one piece (#117): an MCP client over stdio, the real thread-mcp.exe, its pipe,
// AgentHost, AgentService, AgentVault and the real workspace service with an encrypted store, for
// synthetic accounts and an in-memory server (agentAppFixtures.cjs). The parts have tests of their own.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { HELPER } = require("../public/electron/agent/agentHost");
const { EXE, wait, until, agent, wire } = require("./agentHostFixtures.cjs");
const { PASSWORD, realApp, aiApp } = require("./agentAppFixtures.cjs");
const { rng } = require("./agentWorld.cjs");

const real = { skip: !fs.existsSync(EXE) && "the helper is not built", timeout: 120000 };
const TOOLS = Object.keys(agent.TOOLS);
const WHERE = /Thread 설정 > MCP/;
const create = (...titles) => ["create_tasks", { tasks: titles.map((title) => ({ title })) }];

// The app with the real helper, an account "first", and what an AI app of a connection does. Every
// call is a second later than the one before.
async function app(t, options) {
  const w = await realApp(t, { exe: EXE, ...options });
  await w.signUp("first");
  w.ai = async (id, client) => {
    const ai = await aiApp(w.closing, path.join(w.folder, HELPER), id, client).begin(), { call } = ai;
    ai.call = (...args) => { w.now += 1000; return call(...args); };
    ai.ok = async (...args) => { const answer = await ai.call(...args); assert.equal(answer.failed, false, args[0] + " " + answer.text); return answer.data; };
    // A refusal of main: its code, and one short text for the model. Returns the text.
    ai.no = async (code, ...args) => {
      const answer = await ai.call(...args);
      assert.deepEqual([answer.failed, answer.data?.error], [true, code], args[0] + " " + answer.text);
      assert.deepEqual(JSON.parse(answer.text), answer.data);
      return answer.data.message;
    };
    // Of the helper itself, which had nobody to ask.
    ai.alone = async (pattern, ...args) => { const answer = await ai.call(...args); assert.equal(answer.failed, true, answer.text); assert.equal(answer.data, undefined); assert.match(answer.text, pattern); };
    return ai;
  };
  w.row = (id) => w.lists().tasks.find((task) => task.tid === id);
  w.ticket = async (purpose, connection) => (await w.ok("verify", { purpose, connection, method: "os" })).ticket;
  // The call waits for the user, who answers in Thread's window.
  w.answered = async (answer, call) => { const pending = call(), { id } = await until(() => w.ok("ask"), "nothing is asked"); await w.ok("ask-answer", { id, answer }); return pending; };
  // Lets the queue behind a hanging sync take in what was sent.
  w.waiting = (count) => until(() => (w.s.mutationQueue?.length ?? 0) >= count, "nothing waits");
  return w;
}

test("from the switch to the last of the 16 tools: each change is in the window, in the outbox and synced, and can be taken back", real, async (t) => {
  const w = await app(t, { on: false });
  assert.equal(fs.existsSync(w.folder), false, "nothing is there before the user wants it");
  // The switch and the first connection share one check of the user.
  await w.no("AGENT_OFF", "verify", { purpose: "connect", method: "os" });
  await w.no("AGENT_CHECK_NEEDED", "switch", { on: true });
  const { ticket, newId } = await w.ok("verify", { purpose: "on", method: "password", password: PASSWORD });
  await w.no("AGENT_OFF", "connect", { ticket, app: "claude", read: true, write: true, delete: false });
  let view = await w.ok("switch", { on: true, ticket });
  assert.deepEqual([view.on, view.problem, view.helper, view.connections], [true, null, path.join(w.folder, HELPER), []]);
  await w.no("AGENT_CHECK_NEEDED", "connect", { ticket: "0".repeat(32), app: "claude", read: true, write: true, delete: false });
  view = await w.ok("connect", { ticket, app: "claude", read: true, write: true, delete: false });
  assert.deepEqual(view.connections.map((one) => [one.id, one.name, one.client, one.lastUsedAt]), [[newId, "Claude Code", null, null]]);

  // What the user pastes into the AI app starts just this.
  const ai = await w.ai(newId, { name: "claude-code", version: "2.1.0" });
  assert.match(ai.server.instructions, /to-do app/);
  assert.deepEqual((await ai.tools()).map((tool) => tool.name).sort(), [...TOOLS].sort());
  await until(() => w.told("agent/state").at(-1)?.connections[0]?.client, "the window hears who came in, before any call");
  assert.deepEqual((await w.ok("state")).connections[0].client, { name: "claude-code", version: "2.1.0" });
  await w.ok("connect", { ticket, app: "codex", read: true, write: true, delete: true });
  assert.deepEqual((await w.ok("state")).connections.map((one) => [one.name, one.delete]), [["Claude Code", false]], "the dialog's ticket is used up");

  const used = new Set(), order = [], server = w.servers.get("first");
  const read = async (tool, args) => { used.add(tool); return ai.ok(tool, args); };
  // One change on its whole way. take: what changes, an AI app's call or the undo button.
  const follow = async (take, told) => {
    const before = [server.accepted.length, w.told("agent/changes").length], release = w.hold(), data = await take();
    assert.ok(w.pending() > 0, "in the outbox");
    assert.deepEqual(w.shown().tasks, w.lists().tasks, "in the window's lists");
    assert.deepEqual(w.shown().categories, w.lists().categories);
    assert.deepEqual(w.told("agent/changes").slice(before[1]), told(data));
    release();
    await w.settle();
    assert.equal(w.pending(), 0);
    assert.ok(server.accepted.length > before[0], "sent to the server");
    return data;
  };
  const change = async (tool, args) => {
    const undo = tool === "undo_change", data = await follow(() => read(tool, args), ({ change_id: id }) => [undo ? { added: [], updated: [id] } : { added: [id], updated: [] }]);
    if (!undo) order.unshift(data.change_id);
    return data;
  };
  const undone = (ids) => follow(() => w.ok("undo", { ids }), () => []);

  assert.deepEqual((await read("list_categories")).categories, []);
  const named = await change("create_category", { name: "집안일", color: "#44C98B" }), cid = named.category.category_id;
  const renamed = await change("update_category", { category_id: cid, name: "집" });
  assert.deepEqual(w.shown().categories.map((one) => [one.title, one.color]), [["집", "#44c98b"]]);
  const { category: spare } = await change("create_category", { name: "나중에" });
  await change("reorder_categories", { category_ids: [spare.category_id, cid] });
  assert.deepEqual(w.shown().categories.map((one) => one.title), ["나중에", "집"], "in the side bar's order");
  await change("undo_change", { change_id: order[0] });
  await change("undo_change", { change_id: order[1] });
  assert.deepEqual(w.shown().categories.map((one) => one.title), ["집"]);
  const { tasks } = await change("create_tasks", { tasks: [
    { title: "장보기 🛒", memo: "우유\n달걀", due_date: "2026-12-30", due_time: "18:30", category_ids: [cid], subtasks: ["우유", "달걀"], important: true },
    { title: "화분에 물 주기", due_date: "2026-12-28", repeat: "week" }, { title: "버릴 것" },
  ] });
  const [shop, water, waste] = tasks.map((task) => task.task_id);
  const listed = await read("list_tasks", { view: "next_7_days" });
  assert.deepEqual(listed.tasks.map((task) => [task.title, task.due_date, task.due_time, task.memo]), [["화분에 물 주기", "2026-12-28", undefined, undefined], ["장보기 🛒", "2026-12-30", "18:30", true]]);
  assert.deepEqual([listed.today, listed.categories], ["2026-12-28", { [cid]: "집" }]);
  const task = await read("get_task", { task_id: shop });
  assert.deepEqual([task.memo, task.subtasks.map((one) => one.title)], ["우유\n달걀", ["우유", "달걀"]]);
  await change("update_tasks", { tasks: [{ task_id: shop, title: "마트", append_memo: "빵" }, { task_id: waste, due_date: "2027-01-02" }] });
  assert.equal(w.row(shop).memo, "우유\n달걀\n빵");
  const round = await change("complete_tasks", { tasks: [{ task_id: water, expected_due_date: "2026-12-28" }] });
  assert.deepEqual([round.tasks[0].due_date, round.tasks[0].round_done], ["2027-01-04", true]);
  assert.equal(w.shown().tasks.filter((one) => one.title === "화분에 물 주기").length, 2, "the finished round is a task of its own");
  const [milk, eggs] = task.subtasks.map((one) => one.subtask_id);
  const { subtasks } = await change("update_subtasks", { task_id: shop, add: ["치즈"], change: [{ subtask_id: milk, done: true }] });
  assert.deepEqual(subtasks.map((one) => [one.title, one.done]), [["우유", true], ["달걀", undefined], ["치즈", undefined]]);
  w.s.agentService().options.askMs = 50;
  assert.match((await read("request_secret_access", { reason: "" })).message, /Thread asked the user, unless/);
  await w.ok("ask-answer", { id: (await w.ok("ask")).id, answer: "deny" });
  w.s.agentService().options.askMs = 10000;

  // Deleting is a right of its own, and works in the running AI app as soon as the user gives it.
  await w.answered("deny", () => ai.no("refused_by_user", "delete_tasks", { task_ids: [waste] }));
  await w.no("AGENT_CHECK_NEEDED", "update", { id: newId, patch: { read: true, write: true, delete: true } });
  await w.ok("update", { id: newId, patch: { read: true, write: true, delete: true }, ticket: await w.ticket("rights", newId) });
  await change("delete_subtasks", { task_id: shop, subtask_ids: [eggs] });
  const gone = await change("delete_tasks", { task_ids: [waste] });
  const off = await change("delete_category", { category_id: cid });
  assert.deepEqual([w.shown().categories, w.row(waste), off.tasks_that_had_it], [[], undefined, 1]);

  // Its own undo and the user's, in turns, through what the other left.
  const back = await change("undo_change", { change_id: off.change_id });
  assert.deepEqual(back.items.map((item) => item.result), ["back", "back"]);
  assert.deepEqual(w.shown().categories.map((one) => one.title), ["집"]);
  const both = await undone([gone.change_id, round.change_id]);
  assert.deepEqual([both.changes.map((one) => [one.id, one.state, one.undone.by]), both.skipped], [[[gone.change_id, "undone", null], [round.change_id, "undone", null]], []]);
  assert.deepEqual(w.titles(), ["마트", "버릴 것", "화분에 물 주기"]);
  assert.equal((await ai.call("undo_change", { change_id: gone.change_id })).data.error, "nothing_left");
  // With its deletion taken back the older renaming is free; the category's making is not, a task made
  // later stands on it.
  const old = await undone([renamed.change_id, named.change_id]);
  assert.deepEqual([old.changes.map((one) => one.id), old.skipped.map((one) => [one.id, one.code])], [[renamed.change_id], [[named.change_id, "CHANGE_LOCKED"]]]);
  assert.deepEqual(w.shown().categories.map((one) => one.title), ["집안일"]);
  const { items } = await w.ok("activity", { limit: 100 });
  assert.deepEqual(items.filter((item) => item.kind === "change").map((item) => item.id), order, "newest first");
  // The AI app finds the same ones again in a new conversation, which knows none of their numbers.
  await ai.end();
  const later = await w.ai(newId), own = await later.ok("list_changes", { limit: 50 });
  used.add("list_changes");
  assert.deepEqual([own.total, own.changes.map((one) => one.change_id)], [order.length, order]);
  const kept = own.changes.find((one) => one.undo === "ok");
  assert.equal((await later.ok("undo_change", { change_id: kept.change_id })).undone, true);
  assert.equal((await later.ok("list_changes", { limit: 50 })).changes.find((one) => one.change_id === kept.change_id).undo, "nothing_left");
  assert.ok(items.every((item) => item.by.name === "Claude Code"));
  assert.deepEqual([...used].sort(), [...TOOLS].sort(), "each tool at least once");
  await later.end();
});

test("rights and the connection itself count at the moment a change is made, not when it was asked for", real, async (t) => {
  const w = await app(t), id = await w.connect(), ai = await w.ai(id), update = (patch, ticket) => w.ok("update", { id, patch, ticket });
  const made = await ai.ok(...create("A")), [{ task_id: a }] = made.tasks;
  // Between two calls of the same running AI app; less needs no check.
  await update({ read: true, write: false, delete: false });
  await w.answered("deny", () => ai.no("refused_by_user", ...create("B")));
  await w.answered("later", () => ai.no("closed_by_user", "undo_change", { change_id: made.change_id }));
  assert.equal((await ai.ok("list_tasks")).total, 1);
  await update({ read: false, write: true, delete: false }, await w.ticket("rights", id));
  await w.answered("deny", () => ai.no("refused_by_user", "list_tasks"));
  assert.match(await ai.no("refused_often", "update_tasks", { tasks: [{ task_id: a, title: "B" }] }), WHERE);
  const [{ task_id: b }] = (await ai.ok(...create("B"))).tasks;
  await update({ read: true, write: true, delete: true }, await w.ticket("rights", id));
  await w.settle();
  // While the call waits behind a sync.
  let release = w.hold();
  await w.edit("task/updateTaskTitle", a, "A mine");
  const late = ai.call("delete_tasks", { task_ids: [b] });
  await w.waiting(1);
  await update({ read: true, write: true, delete: false });
  release();
  assert.equal((await late).data.error, "not_allowed");
  await w.settle();
  release = w.hold();
  await w.edit("task/updateTaskTitle", a, "A");
  const cut = [ai.call(...create("C")), ai.call(...create("D"))];
  await w.waiting(1);
  assert.deepEqual((await w.ok("cut", id)).connections, []);
  for (const call of cut) assert.equal((await call).data.error, "unknown_connection", "at once, not after the sync");
  release();
  await w.settle();
  assert.deepEqual(w.titles(), ["A", "B"]);
  assert.match(await ai.no("unknown_connection", "list_tasks"), WHERE);
  await ai.no("unknown_connection", ...create("E"));
  // What it did is still there for the user, under its name, and can be taken back.
  const { items } = await w.ok("activity", { limit: 100 });
  assert.deepEqual(items.filter((item) => item.kind === "change").map((item) => [item.by.name, item.items[0].title, item.state]), [["Claude Code", "B", "open"], ["Claude Code", "A", "open"]]);
  assert.equal((await w.ok("undo", { ids: [items.find((item) => item.kind === "change").id] })).changes.length, 1);
  assert.deepEqual(w.titles(), ["A"]);
  // The old id stays out when a new connection is made.
  const again = await w.connect();
  await ai.no("unknown_connection", "list_tasks");
  assert.equal((await (await w.ai(again)).ok("list_tasks")).total, 1);
});

test("a call without the right: asked in the AI app's chat, or in Thread's window when that cannot be believed", real, async (t) => {
  const w = await app(t), id = await w.connect("desktop", { read: true, write: true, delete: false }), asked = [];
  let press = async () => { await wait(1100); return "accept"; };
  const ai = await w.ai(id, { says: (message) => { asked.push(message); return press(message); } }), silent = await w.ai(id);
  await w.edit("category/createCategory", { cid: "S", title: "SECRET diary", secret: true, locked: true });
  await w.edit("task/addTask", { tid: "hidden", title: "SECRET task", categories: ["S"] });
  for (const tid of ["a", "b", "c", "d", "e"]) await w.edit("task/addTask", { tid, title: "Task " + tid });
  // A person said yes: this call happens and the next one is asked again.
  await ai.ok("delete_tasks", { task_ids: ["a"] });
  assert.deepEqual([w.titles(), w.asked()], [["SECRET task", "Task b", "Task c", "Task d", "Task e"], undefined]);
  assert.match(asked[0], /^Thread가 물어봐요: 할 일 1개를 지울까요\?\n• Task a\n이 연결은 삭제가 꺼져 있어요\./);
  press = async () => { await wait(1100); return "decline"; };
  await ai.no("refused_by_user", "delete_tasks", { task_ids: ["b"] });
  // What the AI app cannot see is not in a question, nor is it asked about.
  await ai.no("not_found", "delete_tasks", { task_ids: ["b", "hidden"] });
  assert.equal(asked.length, 2);
  // Approved by a program: Thread asks by itself.
  press = async () => "accept";
  await w.answered("once", () => ai.ok("delete_tasks", { task_ids: ["b"] }));
  // An AI app that cannot ask, and more than once: 계속 허용 turns the right on for both.
  await w.answered("always", () => silent.ok("delete_tasks", { task_ids: ["c"] }));
  await ai.ok("delete_tasks", { task_ids: ["d"] });
  assert.deepEqual([w.titles(), asked.length, (await w.ok("state")).connections[0].delete], [["SECRET task", "Task e"], 3, true]);
  for (const line of [...ai.heard, ...asked]) assert.doesNotMatch(line, /SECRET/);
});

test("a secret category: not there until the user allows it on request, then for this connection only, and gone at once when taken away", real, async (t) => {
  const w = await app(t), id = await w.connect(), ai = await w.ai(id), other = await w.ai(await w.connect("codex"));
  await w.edit("category/createCategory", { cid: "S", title: "SECRET diary", secret: true, locked: true });
  await w.edit("category/createCategory", { cid: "S2", title: "SECRET other", secret: true, locked: true });
  await w.edit("task/addTask", { tid: "hidden", title: "SECRET task", memo: "SECRET memo", categories: ["S"] });
  await w.edit("task/addTask", { tid: "both", title: "SECRET both", categories: ["S", "S2"] });
  await w.edit("task/addTask", { tid: "plain", title: "Plain" });
  const nothing = async (one) => {
    assert.deepEqual((await one.ok("list_tasks", { status: "any", query: "" })).tasks.map((task) => task.title), ["Plain"]);
    assert.equal((await one.ok("list_tasks", { query: "SECRET" })).total, 0);
    assert.deepEqual((await one.ok("list_categories")).categories, []);
    for (const [tool, args] of [["get_task", { task_id: "hidden" }], ["list_tasks", { category_id: "S" }], ["update_tasks", { tasks: [{ task_id: "hidden", title: "x" }] }], ["update_tasks", { tasks: [{ task_id: "plain", add_category_ids: ["S"] }] }], ["delete_tasks", { task_ids: ["hidden"] }], ["delete_category", { category_id: "S" }]]) await one.no("not_found", tool, args);
  };
  await nothing(ai);
  // It asks: Thread's window comes up, without a word of what there is, and the call waits for the user.
  const asked = ai.ok("request_secret_access", { reason: "오늘 일기를\n정리하려고요" }), view = await until(() => w.ok("ask"));
  assert.deepEqual([view.title, view.reason, (await until(() => w.asked())).role], ["Claude Code가 비밀 카테고리를 보게 해 달라고 요청했어요", "오늘 일기를 정리하려고요", "ask"]);
  assert.doesNotMatch(JSON.stringify(view), /SECRET|diary/);
  await nothing(ai);
  // The user looks at it, after the check, and allows one of the two.
  await w.no("INVALID_AGENT_INPUT", "ask-answer", { id: view.id, answer: "allow", categories: ["S"] });
  assert.deepEqual((await w.ok("ask-answer", { id: view.id, answer: "check" })).categories.map((one) => [one.id, one.title, one.had]), [["S", "SECRET diary", false], ["S2", "SECRET other", false]]);
  assert.deepEqual(await w.ok("ask-answer", { id: view.id, answer: "allow", categories: ["S"] }), { done: true });
  const answer = await asked;
  assert.doesNotMatch(JSON.stringify(answer), /SECRET|diary/);
  assert.deepEqual([w.asked(), (await w.ok("state")).connections.find((one) => one.id === id).grants], [undefined, ["S"]]);
  assert.deepEqual((await ai.ok("list_categories")).categories, [{ category_id: "S", name: "SECRET diary", secret: true, open_tasks: 1 }], "a task that is in the other one too is not counted");
  assert.equal((await ai.ok("get_task", { task_id: "hidden" })).memo, "SECRET memo");
  await ai.no("not_found", "get_task", { task_id: "both" });
  const edited = await ai.ok("update_tasks", { tasks: [{ task_id: "hidden", title: "SECRET edited" }] });
  await ai.no("user_only", "update_tasks", { tasks: [{ task_id: "hidden", remove_category_ids: ["S"] }] });
  await ai.no("user_only", "delete_category", { category_id: "S" });
  await nothing(other);
  // The window gets the names only while its own lock is open, which main knows by itself.
  const entries = async () => JSON.stringify(await w.ok("activity", { limit: 100 }));
  assert.doesNotMatch(await entries(), /SECRET/);
  await w.s.verifyUser({ method: "os" });
  w.s.photoService().secretSession(w.s.active, true);
  assert.match(await entries(), /SECRET edited.*SECRET diary/);
  // Taken away: the next call sees nothing, not even its own change of a moment ago.
  await w.ok("update", { id, patch: { grants: [] } });
  await nothing(ai);
  await ai.no("nothing_left", "undo_change", { change_id: edited.change_id });
  assert.equal((await w.ok("undo", { ids: [edited.change_id] })).changes.length, 1);
  assert.equal(w.row("hidden").title, "SECRET task");
  // The user says no: the same answer, and nothing more to see for an hour.
  const again = ai.ok("request_secret_access");
  await w.ok("ask-answer", { id: (await until(() => w.ok("ask"))).id, answer: "deny" });
  assert.deepEqual(await again, answer);
  w.s.agentService().options.askMs = 150;
  assert.deepEqual(await ai.ok("request_secret_access"), answer);
  assert.equal(w.asked(), undefined);
  for (const line of other.heard) assert.doesNotMatch(line, /SECRET/);
});

test("lock, unlock, sign out, another account and back: one running AI app hears each of them and works again", real, async (t) => {
  const w = await app(t), id = await w.connect(), ai = await w.ai(id);
  await ai.ok(...create("A"));
  await w.settle();
  // A change waits behind a sync while Windows locks.
  let release = w.hold();
  await w.edit("task/addTask", { title: "mine" });
  const waiting = ai.call(...create("theirs"));
  await w.waiting(1);
  w.power.emit("lock-screen");
  const locked = await waiting;
  assert.deepEqual([locked.data.error, locked.data.message], ["locked", await ai.no("locked", "list_tasks")]);
  assert.match(locked.text, /unlock Thread/);
  assert.deepEqual(await w.ok("state"), { ...(await w.ok("state")), locked: true, connections: [] });
  release();
  await w.settle();
  await w.come("first");
  assert.deepEqual((await ai.ok("list_tasks")).tasks.map((task) => task.title).sort(), ["A", "mine"]);
  // Signed out: nothing of the account is left to talk to.
  w.tokens.delete("first");
  w.s.leaveAccount();
  assert.match(await ai.no("signed_out", ...create("B")), /sign in/);
  await w.signUp("second");
  await w.edit("task/addTask", { title: "of the second" });
  for (const call of [["list_tasks"], create("C"), ["request_secret_access"]]) await ai.no("unknown_connection", ...call);
  const theirs = await w.ai(await w.connect("codex"));
  assert.deepEqual((await theirs.ok("list_tasks")).tasks.map((task) => task.title), ["of the second"]);
  w.s.leaveAccount();
  w.tokens.add("first");
  await w.come("first");
  await theirs.no("unknown_connection", "list_tasks");
  await ai.ok(...create("D"));
  await w.settle();
  assert.deepEqual(w.titles(), ["A", "D", "mine"]);
});

test("a change waits behind a long sync and behind the user's own change, one at a time; too long is told", real, async (t) => {
  const w = await app(t), ai = await w.ai(await w.connect()), other = await w.ai(await w.connect("codex"));
  let release = w.hold();
  await w.edit("task/addTask", { title: "sent now" });
  const done = [], note = (name, call) => call.then((answer) => { done.push(name); return answer; });
  const calls = [note("theirs", ai.call(...create("theirs")))];
  await w.waiting(1);
  calls.push(note("others", other.call(...create("others"))));
  await w.waiting(2);
  // The user comes last and goes first.
  calls.push(note("mine", w.edit("task/addTask", { title: "mine" })));
  assert.equal((await other.ok("list_tasks")).total, 1, "reading does not wait");
  assert.deepEqual([done, w.titles()], [[], ["sent now"]]);
  const before = w.sent.length;
  release();
  const [theirs, others] = await Promise.all(calls);
  assert.deepEqual([theirs.failed, others.failed], [false, false], theirs.text + others.text);
  // The lists the window got: one more task each time.
  const came = [];
  for (const [topic, , , data] of w.sent.slice(before)) if (topic === "sync-v2/state") for (const { title } of data.tasks) if (title !== "sent now" && !came.includes(title)) came.push(title);
  assert.deepEqual([came, done], [["mine", "theirs", "others"], ["mine", "theirs", "others"]]);
  await w.settle();
  assert.deepEqual([w.pending(), w.titles()], [0, ["mine", "others", "sent now", "theirs"]]);
  // The network hangs for longer than anybody waits.
  w.s.agentWait = 200;
  release = w.hold();
  await w.edit("task/addTask", { title: "stuck" });
  assert.match(await ai.no("busy", ...create("too late")), /Nothing was changed/);
  release();
  await w.settle();
  await ai.ok(...create("in time"));
  await w.settle();
  assert.deepEqual([w.pending(), w.titles()], [0, ["in time", "mine", "others", "sent now", "stuck", "theirs"]]);
});

// Breaks the pipe at the next call: "unseen", before main has looked at it; "waiting", while it waits
// for the vault; "made", when it is done and before the answer goes out.
function breaker() {
  const cut = { when: null, wire: { ...wire, createPipeServer: ({ handlers, ...rest }) => wire.createPipeServer({ ...rest, handlers: { ...handlers, call: async (session, call) => {
    const { when } = cut;
    cut.when = null;
    if (!when) return handlers.call(session, call);
    if (when === "made") { await handlers.call({ ...session, send: () => {} }, call); cut.made?.(); }
    if (when === "waiting") void handlers.call(session, call);
    throw Error("PIPE_CUT");
  } } }) } };
  return cut;
}

test("the pipe is cut after a change was sent: the helper asks what became of it, and nothing happens twice", real, async (t) => {
  const cut = breaker(), w = await app(t, { wire: cut.wire }), id = await w.connect(), ai = await w.ai(id), count = async () => (await w.ok("activity")).undoable;
  cut.when = "made";
  assert.match((await ai.ok(...create("A")), ai.heard.at(-1)), /was applied \(change_id/);
  assert.deepEqual([w.titles(), await count()], [["A"], 1]);
  cut.when = "unseen";
  assert.equal((await ai.ok(...create("B"))).tasks[0].title, "B", "it never arrived, so it is sent again");
  assert.deepEqual([w.titles(), await count()], [["A", "B"], 2]);
  await w.settle();
  const release = w.hold();
  await w.edit("task/addTask", { title: "mine" });
  cut.when = "waiting";
  const waiting = ai.call(...create("C"));
  await w.waiting(1);
  await until(() => [...w.s.agentService().pipe.lanes.get(id).jobs.values()].some((job) => job.watchers.size), "the helper asks on a new pipe");
  release();
  const late = await waiting;
  assert.deepEqual([late.failed, late.data?.tasks[0].title], [false, "C"], "with its whole answer");
  await w.settle();
  assert.deepEqual([w.titles(), await count(), w.pending()], [["A", "B", "C", "mine"], 3, 0]);
  // A deletion, a refusal and a read.
  const [{ task_id: c }] = late.data.tasks;
  cut.when = "made";
  assert.equal((await ai.call("delete_tasks", { task_ids: [c] })).failed, false);
  cut.when = "made";
  await ai.no("not_found", "delete_tasks", { task_ids: [c] });
  cut.when = "made";
  assert.equal((await ai.ok("list_tasks")).total, 3);
  // Thread ends with the answer still unsent and starts again, locked: it cannot say, and says that.
  let started;
  cut.made = () => { cut.made = null; w.quit(); started = w.start(); };
  cut.when = "made";
  await ai.alone(/cannot tell right now whether this was applied/, ...create("D"));
  await started;
  await w.come("first");
  assert.deepEqual([w.titles(), await count()], [["A", "B", "D", "mine"], 5]);
  await ai.ok(...create("E"));
  await w.settle();
  assert.deepEqual([w.titles(), w.pending()], [["A", "B", "D", "E", "mine"], 0]);
});

test("the switch off and on, and Thread closed and opened: the same registration and the same running AI app go on", real, async (t) => {
  const w = await app(t), id = await w.connect(), ai = await w.ai(id), closed = /not open on this PC, or MCP is turned off/, endpoint = path.join(w.folder, "endpoint.json");
  const made = await ai.ok(...create("A"));
  await w.settle();
  // Off while a change waits.
  const release = w.hold();
  await w.edit("task/addTask", { title: "mine" });
  const waiting = ai.call(...create("B"));
  await w.waiting(1);
  const off = await w.ok("switch", { on: false });
  assert.deepEqual([off.on, off.problem, off.connections.map((one) => one.id), fs.existsSync(endpoint)], [false, null, [id], false]);
  assert.match((await waiting).text, /turned MCP off/);
  release();
  await w.settle();
  await ai.alone(closed, "list_tasks");
  await ai.alone(closed, ...create("C"));
  await w.no("AGENT_CHECK_NEEDED", "switch", { on: true });
  assert.equal((await w.ok("switch", { on: true, ticket: await w.ticket("on") })).problem, null);
  assert.equal((await ai.ok("list_tasks")).total, 2);
  // Closed; an update may bring another helper meanwhile. Opened again it is locked first.
  const before = fs.readFileSync(endpoint, "utf8");
  w.quit();
  assert.equal(fs.existsSync(endpoint), false);
  await ai.alone(closed, "list_tasks");
  await w.start();
  assert.notEqual(fs.readFileSync(endpoint, "utf8"), before);
  await ai.no("locked", "list_tasks");
  await w.come("first");
  const [one] = (await w.ok("state")).connections;
  assert.deepEqual([one.id, one.name, one.client.name, one.delete], [id, "Claude Code", "synthetic-ai", true]);
  assert.equal((await ai.ok("undo_change", { change_id: made.change_id })).undone, true, "it still knows its change of before");
  assert.deepEqual(w.titles(), ["mine"]);
  await ai.end();
  // Started with the switch off: nobody is let in, and the registration is still good for later.
  await w.settle();
  await w.ok("switch", { on: false });
  w.quit();
  await w.start();
  await w.come("first");
  const next = await w.ai(id);
  await next.alone(closed, "list_tasks");
  await w.ok("switch", { on: true, ticket: await w.ticket("on") });
  assert.equal((await next.ok("list_tasks")).total, 1);
});

/* ------------------------------ Nothing tells of what is secret ------------------------------ */

const dueOn = (days) => new Date(2026, 11, 28 + days, 23, 59, 59).getTime();
const day = (days) => { const d = new Date(dueOn(days)); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-"); };
const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g;

// An account and an AI app that was allowed nothing in it; returns every call and the line its helper
// wrote for it. With `secret` the account also has secret categories and tasks, which the user and
// another connection go on changing. Without it those steps are left out, and what turns secret in the
// one account is deleted in the other. Both throw the same dice; the hidden steps have their own.
async function play(t, seed, secret, turns) {
  const w = await app(t, { askMs: 20 }), start = w.now, said = [], dice = rng(seed), apart = rng(seed + 1000), own = new Set();
  const ai = await w.ai(await w.connect()), codex = await w.connect("codex"), their = await w.ai(codex, { name: "codex" });
  const pick = (roll, list) => list[roll(list.length)], some = (n, make) => [...new Set(Array.from({ length: 1 + dice(n) }, make))];
  const call = async (tool, args = {}) => {
    const answer = await ai.call(tool, args);
    said.push({ tool, args, code: answer.data?.error, line: ai.heard.at(-1) });
    for (const task of answer.data?.tasks ?? []) if (tool === "create_tasks") own.add(task.task_id);
    return answer.data;
  };
  let minutes = 0, hidden = 0, theirs = null;
  const tick = () => { w.now = start + ++minutes * 60000; };
  const hide = async (work) => { const { now } = w; if (secret) await work(); w.now = now; };
  // Out of sight of the AI app from now on.
  const turn = (id) => (secret ? w.edit("task/addTaskCategory", id, "S1") : w.edit("task/deleteTask", id));
  const category = (cid, title, more) => w.edit("category/createCategory", { cid, title, created_at: w.now, ...more });
  const secretTask = async () => {
    const n = ++hidden, there = w.lists().categories.map((one) => one.cid), categories = [pick(apart, ["S1", "S2"]), ...["W", "V"].filter((cid) => there.includes(cid) && apart(2))];
    await w.edit("task/addTask", { tid: "H" + n, title: "SECRET " + n, memo: "find SECRET", created_at: w.now, due_date: apart(4) ? dueOn(apart(9) - 4) : 0, done: !apart(4), important: !apart(2), categories });
    await w.edit("task/createSubtask", { sid: "hs" + n, title: "find" }, "H" + n);
  };

  await hide(() => category("S1", "SECRET one", { secret: true, locked: true, color: "#6294ff" }));
  tick();
  await category("W", "Work", { color: "#4fc3d9" });
  await hide(() => category("S2", "SECRET two", { secret: true, locked: true, color: "#44c98b" }));
  tick();
  await category("V", "Home");
  for (let i = 0; i < 6; i++) {
    tick();
    await hide(secretTask);
    const due = i % 3 ? dueOn(i - 3) : 0;
    await w.edit("task/addTask", { tid: "v" + i, title: "Task " + i, memo: i % 2 ? "find" : "", created_at: w.now, due_date: due, repeat_period: i === 4 ? "week" : "", important: i === 2, categories: i % 2 ? ["W"] : i ? ["V"] : [] });
    await w.edit("task/createSubtask", { sid: "vs" + i, title: "Part " + i, created_at: w.now }, "v" + i);
  }
  await hide(async () => w.ok("update", { id: codex, patch: { grants: ["S1", "S2"] }, ticket: await w.ticket("secret", codex) }));

  // Each tool with success, around what is hidden.
  const made = [], changed = (data) => { if (data.change_id) made.push(data.change_id); return data; };
  await call("request_secret_access", { reason: "to plan the week" });
  changed(await call("create_category", { name: "New" })); // a colour nobody uses, as far as it knows
  changed(await call("update_category", { category_id: "V", name: "House" }));
  const first = changed(await call("create_tasks", { tasks: [{ title: "Fresh", category_ids: ["W"], subtasks: ["a", "b"], due_date: day(1) }, { title: "Fresh too" }] })).tasks;
  changed(await call("update_tasks", { tasks: [{ task_id: "v1", due_date: day(3) }, { task_id: first[1].task_id, add_category_ids: ["V"] }] }));
  changed(await call("complete_tasks", { tasks: [{ task_id: "v4", expected_due_date: day(1) }, { task_id: "v2" }] }));
  changed(await call("update_subtasks", { task_id: "v3", add: ["c"], change: [{ subtask_id: "vs3", done: true }] }));
  changed(await call("delete_subtasks", { task_id: "v5", subtask_ids: ["vs5"] }));
  changed(await call("delete_tasks", { task_ids: ["v0"] }));
  const { change_id: off } = await call("delete_category", { category_id: "V" });
  // Taken back, a second time, one that a later change stands on, and a round with the wrong date.
  for (const change_id of [off, off, made[2]]) await call("undo_change", { change_id });
  await call("complete_tasks", { tasks: [{ task_id: "v4", expected_due_date: day(50) }] });

  // A task put back between a hidden one and a newer one: neither its place nor its rank may show.
  tick();
  const last = changed(await call("create_tasks", { tasks: [{ title: "Last" }] })).tasks[0].task_id;
  await hide(secretTask);
  const { change_id: away } = await call("delete_tasks", { task_ids: [last] });
  changed(await call("create_tasks", { tasks: [{ title: "After it" }] }));
  await call("undo_change", { change_id: away });
  await call("list_tasks", { limit: 100 });
  // Changes of tasks that went out of sight since. One was changed there by another connection, which
  // must not lock anything here; the other was deleted there and put back, and its new id is not told.
  const [stays, wrote, moved] = changed(await call("create_tasks", { tasks: [{ title: "Stays" }, { title: "Wrote" }, { title: "Moved" }] })).tasks.map((task) => task.task_id);
  const both = async (id) => (await call("update_tasks", { tasks: [{ task_id: stays, append_memo: "more" }, { task_id: id, memo: "mine" }] })).change_id;
  const [older, newer] = [await both(moved), await both(wrote)];
  await turn(wrote);
  await turn(moved);
  await hide(async () => {
    assert.equal((await their.call("update_tasks", { tasks: [{ task_id: wrote, memo: "SECRET theirs" }] })).failed, false);
    const { data } = await their.call("delete_tasks", { task_ids: [moved] });
    assert.equal((await their.call("undo_change", { change_id: data.change_id })).failed, false);
  });
  for (const change_id of [newer, older]) assert.equal((await call("undo_change", { change_id })).undone, true);

  // Then whatever the dice say: right and wrong ids, hidden ones, ones that never were, old changes.
  for (let i = 0; i < turns; i++) {
    tick();
    await hide(async () => {
      const there = w.lists(), ids = there.tasks.map((task) => task.tid).filter((tid) => /^H/.test(tid)), id = pick(apart, ids), at = apart(6);
      if (at === 0 || !id) await secretTask();
      if (at === 1) { await w.edit("task/updateTaskTitle", id, "SECRET again"); await w.edit("task/updateTaskDone", id, !apart(2)); }
      if (at === 2) await their.call("update_tasks", { tasks: [{ task_id: id, memo: "SECRET find", due_date: day(apart(5)) }] });
      if (at === 3) theirs = (await their.call("delete_tasks", { task_ids: [id] })).data.change_id ?? theirs;
      if (at === 4 && theirs) if (apart(2)) await their.call("undo_change", { change_id: theirs }); else await w.ok("undo", { ids: [theirs], reveal: false });
    });
    const { tasks } = await call("list_tasks", { status: "any", limit: 100 }), { categories } = await call("list_categories");
    const visible = tasks.map((task) => task.task_id), cats = categories.map((one) => one.category_id), task = pick(dice, visible), what = dice(9);
    // The user and another connection, in both accounts.
    if (tasks.length < 5) await w.edit("task/addTask", { tid: "u" + i, title: "Another " + i, created_at: w.now });
    if (!task) continue;
    if (what === 0) await w.edit("task/updateTaskTitle", task, "Mine " + i);
    if (what === 1) await w.edit("task/updateTaskOrder", task, pick(dice, visible), true);
    if (what === 2) await w.edit("task/deleteTask", task);
    if (what === 3) await their.call("update_tasks", { tasks: [{ task_id: task, title: "Theirs " + i }] });
    if (what === 4) await turn(task);
    // A category goes with its tasks, or turns secret with them; one was deleted a moment before.
    const inW = tasks.find((one) => one.category_ids?.includes("W"));
    if (i === 5 && inW) {
      const { change_id: gone } = await call("delete_tasks", { task_ids: [inW.task_id] });
      if (secret) await w.edit("category/updateCategorySecret", "W", true); else await w.edit("category/deleteCategoryWithTasks", "W");
      await call("undo_change", { change_id: gone });
    }
    // The AI app goes by what it read before that.
    const odd = () => pick(dice, ["H1", "H2", "S1", "S2", "W", "v0", "none"]), one = () => (dice(8) ? pick(dice, visible) : odd()), cat = () => (dice(6) ? pick(dice, cats) : odd());
    const dueOf = (id) => tasks.find((task) => task.task_id === id)?.due_date, tool = pick(dice, [...TOOLS, "list_tasks", "update_tasks", "undo_change", "undo_change"]);
    const sub = async (id) => (dice(6) ? (await call("get_task", { task_id: id })).subtasks?.[0]?.subtask_id : null) ?? "hs1";
    const args = {
      list_tasks: () => ({ view: pick(dice, ["all", "all", "today", "overdue", "next_7_days", "important", "no_date"]), status: pick(dice, ["open", "done", "any"]), limit: 1 + dice(4), ...(dice(3) ? {} : { category_id: pick(dice, ["W", "V", "S1", "none"]) }), ...(dice(3) ? {} : { query: pick(dice, ["find", "SECRET", "task", "part"]) }) }),
      get_task: () => ({ task_id: one() }), list_categories: () => ({}), request_secret_access: () => ({}), list_changes: () => ({ limit: 1 + dice(6) }),
      create_tasks: () => ({ tasks: some(3, () => dice(99)).map((n) => ({ title: "New " + n, ...(dice(2) ? { due_date: day(dice(9) - 3) } : {}), ...(dice(2) ? { category_ids: [cat()] } : {}) })) }),
      update_tasks: () => ({ tasks: some(3, one).map((task_id) => ({ task_id, ...pick(dice, [{ title: "Edited " + i }, { memo: "find " + i }, { append_memo: "more" }, { due_date: day(dice(9)) }, { due_date: null }, { add_category_ids: [cat()] }, { remove_category_ids: [cat()] }]) })) }),
      complete_tasks: () => ({ tasks: some(3, one).map((task_id) => ({ task_id, ...(dueOf(task_id) && dice(6) ? { expected_due_date: dice(6) ? dueOf(task_id) : day(50) } : {}) })) }),
      update_subtasks: async () => { const task_id = one(); return { task_id, add: ["more"], change: [{ subtask_id: await sub(task_id), done: !!dice(2) }] }; },
      create_category: () => ({ name: "Category " + i }), update_category: () => ({ category_id: cat(), name: "Name " + i }),
      reorder_categories: async () => { const ids = (await call("list_categories", {})).categories.map((row) => [dice(99), row.category_id]); return { category_ids: ids.length && dice(6) ? ids.sort((a, b) => a[0] - b[0]).map(([, id]) => id) : [cat()] }; },
      undo_change: () => ({ change_id: dice(6) ? pick(dice, made.slice(-5)) : pick(dice, ["none", ...made]) }),
      delete_tasks: () => ({ task_ids: some(2, one) }), delete_subtasks: async () => { const task_id = one(); return { task_id, subtask_ids: [await sub(task_id)] }; }, delete_category: () => ({ category_id: cat() }),
    };
    let data = await call(tool, await args[tool]());
    if (tool !== "undo_change") changed(data);
    // The next page, and a task put back to open. Not a finished round: it is as old as its task, and then only their random ids say which comes first.
    if (data.next_cursor) data = await call(tool, { ...said.at(-1).args, cursor: data.next_cursor });
    if (tool === "complete_tasks" && !data.error && own.has(data.tasks[0].task_id)) changed(await call(tool, { tasks: [{ task_id: data.tasks[0].task_id }], done: false }));
  }
  await w.settle();
  assert.equal(w.pending(), 0);
  await ai.end();
  return { said, heard: ai.heard };
}

// The lines with each random id by the place it first came up at. Which of the undone things comes
// first in an answer depends on random ids too.
function comparable({ said }) {
  const names = new Map();
  const named = (text, note = true) => text.replace(UUID, (id) => { if (!names.has(id)) { if (!note) return "?"; names.set(id, "id" + names.size); } return names.get(id); });
  return said.map(({ tool, args, line }) => {
    const { result, ...rest } = JSON.parse(line);
    assert.deepEqual([result.content.length, JSON.parse(result.content[0].text)], [1, result.structuredContent]);
    for (const one of [result.structuredContent, ...(result.structuredContent.changes ?? [])])
      if (one.items) one.items = one.items.map((item) => [named(JSON.stringify(item), false), item]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, item]) => item);
    return { call: named(tool + " " + JSON.stringify(args)), answer: named(JSON.stringify({ ...rest, ...result, content: null })), bytes: Buffer.byteLength(line) };
  });
}

test("what an AI app reads from its helper is the same, byte for byte but for random ids, whether the account has secret tasks or not", { ...real, timeout: 600000 }, async (t) => {
  const answered = new Set(), codes = new Set();
  for (let seed = 1; seed <= (Number(process.env.AGENT_SEEDS) || 3); seed++) {
    const [a, b] = [await play(t, seed, true, 40), await play(t, seed, false, 40)], [x, y] = [a, b].map(comparable);
    for (let i = 0; i < Math.max(x.length, y.length); i++) assert.deepEqual(x[i], y[i], `seed ${seed}, call ${i}`);
    assert.equal(a.heard.length, b.heard.length);
    for (const line of a.heard) assert.doesNotMatch(line, /SECRET|\bH\d|\bhs\d|\bS[12]\b/);
    for (const { tool, code } of a.said) if (code) codes.add(code); else answered.add(tool);
  }
  assert.deepEqual([...answered].sort(), [...TOOLS].sort(), "each tool answered");
  for (const code of ["not_found", "locked", "nothing_left", "changed_since", "user_only"]) assert.ok(codes.has(code), code + " never came up");
});
