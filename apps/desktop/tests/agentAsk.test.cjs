// What the user is asked for an AI app (#117.6, electron/agent/agentAsk.js and agentAskWindow.js): over real
// pipes and on the stand-in for the vault. The helper's half of a question in the chat is played here; the
// real one is in native/mcp/ask_test.go and agentEndToEnd.test.cjs.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { KEEP_MS, QUICK_MS, MAX_ASKS, MAX_REFUSED, SECRET_REFUSED_MS, CHECKED_MS } = require("../public/electron/agent/agentAsk");
const { WIDTH, MARGIN } = require("../public/electron/agent/agentAskWindow");
const { ID, OTHER, row, wait, until, helper } = require("./agentHostFixtures.cjs");
const { standInApp } = require("./agentAppFixtures.cjs");

const refused = (answer, code) => { assert.equal(answer?.error, true, JSON.stringify(answer)); assert.equal(answer.data.error, code); assert.match(answer.data.message, /Nothing was changed/); return answer.data.message; };
const fine = (answer) => { assert.equal(answer?.error, undefined, JSON.stringify(answer)); assert.equal(answer.ask, undefined); return answer.data; };
const chat = { chat: true };

// A connection that may read and edit but not delete, with four tasks.
async function setup(t, options) {
  const w = standInApp(t, options);
  await w.turnOn();
  w.vault.put(row({ delete: false }));
  w.vault.world.user(...["A", "B", "C", "D"].map((tid) => ["task/addTask", [{ tid, title: "Task " + tid, ...(tid === "A" ? { due_date: w.now + 86400000 } : {}) }]]));
  w.h = await helper(w.folder);
  w.checks.length = 0;
  w.shown = async () => (await w.ok("ask"));
  // The next question of the window, once it is another one than the last.
  let last = null;
  w.question = async () => { const view = await until(async () => { const now = await w.shown(); return now && now.id !== last && now; }, "nothing is asked"); last = view.id; return view; };
  w.press = async (view, answer, more = {}) => w.ok("ask-answer", { id: view.id, answer, ...more });
  w.pane = () => until(() => w.asked(), "no window");
  w.rights = async (patch) => { const { ticket } = await w.ticket("rights", ID); await w.ok("update", { id: ID, ticket, patch: { read: true, write: true, delete: false, ...patch } }); };
  w.quiet = async () => { await w.h.heard(); await wait(20); assert.equal(await w.shown(), null); assert.equal(w.asked(), undefined); };
  w.remove = (...ids) => ["delete_tasks", { task_ids: ids }];
  w.gone = () => ["A", "B", "C", "D"].filter((tid) => !w.vault.world.row("task", tid));
  return w;
}

/* ------------------------------ In the AI app's chat ------------------------------ */

test("the chat: Thread asks there first, 허용 is this one call, and only a slow answer is a person's", async (t) => {
  const w = await setup(t);
  const { ask } = await w.h.call(...w.remove("A", "B"), chat);
  assert.equal(ask.message, "Thread가 물어봐요: 할 일 2개를 지울까요?\n• Task A\n• Task B\n이 연결은 삭제가 꺼져 있어요. 허용하면 이번 한 번만 해요. 지운 것은 14일 동안 되돌릴 수 있어요.");
  assert.equal(w.asked(), undefined, "no window as well");
  assert.deepEqual(w.gone(), []);
  await wait(QUICK_MS);
  fine(await w.h.call(...w.remove("B", "A"), { ...chat, asked: { token: ask.token, action: "accept" } })); // the ids in another order are the same call
  assert.deepEqual(w.gone(), ["A", "B"]);
  // That was it: the next call is asked again, and the old answer opens nothing.
  const again = await w.h.call(...w.remove("C"), { ...chat, asked: { token: ask.token, action: "accept" } });
  assert.ok(again.ask && again.ask.token !== ask.token);
  // An answer to one question is not one to another call.
  await wait(QUICK_MS);
  const other = await w.h.call(...w.remove("D"), { ...chat, asked: { token: again.ask.token, action: "accept" } });
  assert.match(other.ask.message, /Task D/);
  assert.deepEqual(w.gone(), ["A", "B"]);
  assert.equal(w.vault.connection(ID).delete, false);
  assert.deepEqual(w.checks, [], "the user is not checked for one call");
});

test("the chat: no, and closed without an answer", async (t) => {
  const w = await setup(t);
  for (const [action, code] of [["decline", "refused_by_user"], ["cancel", "closed_by_user"]]) {
    const { ask } = await w.h.call(...w.remove("A"), chat);
    await wait(QUICK_MS);
    refused(await w.h.call(...w.remove("A"), { ...chat, asked: { token: ask.token, action } }), code);
  }
  assert.deepEqual(w.gone(), []);
  assert.equal(w.asked(), undefined);
});

test("the chat: answered faster than anybody reads, or not shown at all: Thread's window asks", async (t) => {
  const w = await setup(t);
  for (const action of ["accept", "decline", "failed"]) {
    const { ask } = await w.h.call(...w.remove("A"), chat);
    const call = w.h.start(...w.remove("A"), undefined, { ...chat, asked: { token: ask.token, action } });
    const view = await w.question();
    assert.equal(view.title, "Claude Code가 할 일 1개를 지우려고 해요", action);
    await w.press(view, "deny");
    refused(await w.h.answer(call), "refused_by_user");
    w.now += KEEP_MS;
  }
  // An answer that is old counts as none.
  const { ask } = await w.h.call(...w.remove("A"), chat);
  w.now += KEEP_MS;
  await wait(QUICK_MS);
  assert.ok((await w.h.call(...w.remove("A"), { ...chat, asked: { token: ask.token, action: "accept" } })).ask);
  assert.deepEqual(w.gone(), []);
});

test("the chat never decides about reading: what was read cannot be taken back", async (t) => {
  const w = await setup(t);
  w.vault.put(row({ read: false, write: true, delete: false }));
  const call = w.h.start("list_tasks", {}, undefined, chat), view = await w.question();
  assert.deepEqual([view.title, view.note, view.items], ["Claude Code가 할 일을 읽으려고 해요", "이 연결은 읽기가 꺼져 있어요. 읽은 내용은 AI 앱을 만든 회사로 전송돼요.", []]);
  await w.press(view, "once");
  assert.equal(fine(await w.h.answer(call)).tasks.length, 4);
  // Used up. What needs no reading is not asked at all.
  const next = w.h.start("get_task", { task_id: "A" }, undefined, chat);
  await w.press(await w.question(), "deny");
  refused(await w.h.answer(next), "refused_by_user");
  fine(await w.h.call("create_tasks", { tasks: [{ title: "N" }] }, chat));
});

test("ten names at most in the chat, long ones cut; what cannot work is told and not asked", async (t) => {
  const w = await setup(t);
  w.vault.world.user(...Array.from({ length: 12 }, (_, i) => ["task/addTask", [{ tid: "T" + i, title: i ? "Task " + i : "x".repeat(200) }]]));
  const { ask } = await w.h.call(...w.remove(...Array.from({ length: 12 }, (_, i) => "T" + i)), chat), lines = ask.message.split("\n");
  assert.equal(lines.length, 13);
  assert.ok(lines[1].length <= 83, lines[1]);
  assert.equal(lines[11], "외 2개");
  refused(await w.h.call(...w.remove("nobody"), chat), "not_found");
  refused(await w.h.call(...w.remove("nobody")), "not_found");
  await w.quiet();
});

/* ------------------------------ In Thread's window ------------------------------ */

test("the window: at the bottom right, shown once it is drawn and without taking the keyboard; once, and the next is asked again", async (t) => {
  const w = await setup(t), call = w.h.start(...w.remove("A", "B")), view = await w.question();
  assert.deepEqual(view, {
    id: view.id, kind: "right", late: false, icon: "delete", title: "Claude Code가 할 일 2개를 지우려고 해요", note: "이 연결은 삭제가 꺼져 있어요. 지운 것은 14일 동안 되돌릴 수 있어요.",
    items: [{ title: "Task A", due: w.vault.world.row("task", "A").due_date }, { title: "Task B", due: null }], more: 0, always: "이 연결의 삭제 권한을 켜요. 설정에서 끌 수 있어요",
  });
  const window = await w.pane();
  assert.deepEqual([window.route, window.role, window.options.show, window.options.alwaysOnTop, window.options.skipTaskbar, window.shown], ["/agent-ask", "ask", false, true, true, 0]);
  await w.ok("ask-size", 230.4);
  assert.deepEqual([window.shown, window.bounds], [1, { width: WIDTH + 2 * MARGIN, height: 231 + 2 * MARGIN, x: 100 + 1920 - WIDTH - 2 * MARGIN, y: 1040 - 231 - 2 * MARGIN }]);
  await w.ok("ask-size", 300);
  await w.ok("ask-size", NaN);
  await w.ok("ask-size", 5000);
  assert.deepEqual([window.shown, window.bounds.y >= 0, window.bounds.y + window.bounds.height], [1, true, 1040]);
  assert.deepEqual(await w.press(view, "once"), { done: true });
  fine(await w.h.answer(call));
  assert.deepEqual(w.gone(), ["A", "B"]);
  await w.quiet();
  const next = w.h.start(...w.remove("C"));
  await w.press(await w.question(), "deny");
  refused(await w.h.answer(next), "refused_by_user");
  assert.deepEqual([w.gone(), w.vault.connection(ID).delete, w.checks], [["A", "B"], false, []]);
  assert.deepEqual(await w.press(view, "once"), { done: true }, "pressed twice");
  await w.quiet();
});

test("계속 허용: the user is checked in that window, the right is on, and all that waited for it goes on", async (t) => {
  const w = await setup(t), first = w.h.start(...w.remove("A")), view = await w.question(), second = w.h.start(...w.remove("B")), window = await w.pane();
  await w.h.heard();
  const about = { window, reason: "Claude Code의 권한을 늘리려면 확인이 필요해요." };
  for (const [verdict, answer] of [[{ code: "OS_AUTH_CANCELLED" }, { cancelled: true }], [{ code: "OS_AUTH_BUSY" }, { busy: true }], [{ code: "OS_AUTH_UNAVAILABLE", passwordAvailable: true }, { password: true }], [{ code: "OS_AUTH_FAILED" }, { failed: true }]]) {
    w.verdict = verdict;
    assert.deepEqual(await w.press(view, "always"), answer);
  }
  assert.deepEqual(w.checks.at(-1), { method: "os", ...about });
  assert.deepEqual(await w.press(view, "always", { password: "wrong one" }), { wrong: true });
  assert.deepEqual(w.checks.at(-1), { method: "password", password: "wrong one", ...about });
  assert.deepEqual([w.gone(), w.vault.connection(ID).delete], [[], false]);
  w.verdict = { verified: true };
  assert.deepEqual(await w.press(view, "always", { password: "right one" }), { done: true });
  fine(await w.h.answer(first));
  fine(await w.h.answer(second));
  assert.deepEqual([w.gone(), w.vault.connection(ID).delete, w.vault.connection(ID).write], [["A", "B"], true, true]);
  fine(await w.h.call(...w.remove("C")));
  await w.quiet();
});

test("turned on in the settings while it is asked: the call goes on; turned on for something else: it does not", async (t) => {
  const w = await setup(t), call = w.h.start(...w.remove("A"));
  await w.question();
  const { ticket } = await w.ticket("rights", ID);
  await w.ok("update", { id: ID, ticket, patch: { read: true, write: true, delete: true } });
  fine(await w.h.answer(call));
  await w.quiet();
});

test("nobody answers: the AI app hears so, the window stays, and what is allowed then is good for the same call", async (t) => {
  const w = await setup(t, { askMs: 120 }), say = refused(await w.h.call(...w.remove("A")), "not_allowed_yet");
  assert.match(say, /send the same call again/);
  const view = await w.question();
  assert.equal(view.late, true);
  await w.press(view, "once");
  assert.deepEqual(w.gone(), [], "nothing happens on its own");
  // Another call is another question; the allowed one goes through once.
  refused(await w.h.call(...w.remove("B")), "not_allowed_yet");
  fine(await w.h.call(...w.remove("A")));
  assert.deepEqual(w.gone(), ["A"]);
  // Asked again while the window is still there: the same question, not late any more.
  const late = await w.question(), again = w.h.start(...w.remove("B"));
  await until(async () => (await w.shown()).late === false);
  assert.equal((await w.shown()).id, late.id);
  await w.press(late, "once");
  fine(await w.h.answer(again));
  // What was allowed and never used is no use later.
  refused(await w.h.call(...w.remove("C")), "not_allowed_yet");
  await w.press(await w.question(), "once");
  w.now += KEEP_MS;
  refused(await w.h.call(...w.remove("C")), "not_allowed_yet");
});

test("several at once: one after another, the shown one stays, and only so many", async (t) => {
  const w = await setup(t);
  w.vault.world.user(...Array.from({ length: MAX_ASKS }, (_, i) => ["task/addTask", [{ tid: "T" + i, title: "T" + i }]]));
  const calls = Array.from({ length: MAX_ASKS }, (_, i) => w.h.start(...w.remove("T" + i)));
  refused(await w.h.call(...w.remove("A")), "asking_already");
  const same = w.h.start(...w.remove("T1"));
  await w.h.heard();
  await w.pane();
  for (let i = 0; i < MAX_ASKS; i++) {
    const view = await w.question();
    assert.equal(view.items[0].title, "T" + i);
    await w.press(view, i % 2 ? "once" : "deny");
    if (i % 2) fine(await w.h.answer(calls[i])); else refused(await w.h.answer(calls[i]), "refused_by_user");
    if (i === 1) assert.equal((await w.h.answer(same)).error, true, "the pass was for one of the two");
  }
  await w.quiet();
  assert.equal(w.opened.length, 1, "one window for all of them");
});

test("said no several times: not asked for a while, neither here nor in the chat", async (t) => {
  const w = await setup(t);
  for (let i = 0; i < MAX_REFUSED; i++) {
    const call = w.h.start(...w.remove("A")), view = await w.question();
    await w.press(view, i % 2 ? "later" : "deny");
    refused(await w.h.answer(call), i % 2 ? "closed_by_user" : "refused_by_user");
  }
  refused(await w.h.call(...w.remove("A")), "refused_often");
  refused(await w.h.call(...w.remove("B"), chat), "refused_often");
  await w.quiet();
  fine(await w.h.call("list_tasks"));
  w.now += KEEP_MS;
  assert.ok((await w.h.call(...w.remove("B"), chat)).ask);
});

test("a lock, a cut, the switch, a call taken back and an AI app that is gone take the question away", async (t) => {
  const w = await setup(t);
  let call = w.h.start(...w.remove("A"));
  await w.question();
  w.lock();
  refused(await w.h.answer(call), "locked");
  assert.equal(w.asked(), undefined);
  assert.deepEqual(await w.ok("ask"), null);
  await w.no("VAULT_LOCKED", "ask-answer", { id: "x", answer: "once" });
  w.unlock();
  call = w.h.start(...w.remove("A"));
  await w.question();
  w.h.cancel(call);
  await until(() => !w.asked());
  assert.deepEqual(await w.h.answer(call).then((answer) => answer.data.error), "cancelled");
  call = w.h.start(...w.remove("A"));
  await w.question();
  await w.ok("cut", ID);
  refused(await w.h.answer(call), "unknown_connection");
  await w.quiet();
  w.vault.put(row({ delete: false }));
  call = w.h.start(...w.remove("A"));
  await w.question();
  await w.ok("switch", { on: false });
  refused(await w.h.answer(call), "turned_off");
  await until(() => !w.asked());
  assert.deepEqual(w.gone(), []);
});

test("an answer in the chat does not outlive a lock", async (t) => {
  const w = await setup(t), { ask } = await w.h.call(...w.remove("A"), chat);
  await wait(QUICK_MS);
  w.lock();
  w.unlock();
  assert.ok((await w.h.call(...w.remove("A"), { ...chat, asked: { token: ask.token, action: "accept" } })).ask);
  assert.deepEqual(w.gone(), []);
});

test("closed with Alt+F4: as with its X, and the next question gets a window again", async (t) => {
  const w = await setup(t), call = w.h.start(...w.remove("A"));
  await w.question();
  const window = await w.pane();
  window.destroy();
  refused(await w.h.answer(call), "closed_by_user");
  void w.h.start(...w.remove("B"));
  await w.question();
  assert.notEqual(await w.pane(), window);
});

test("an answer that is none of the window's changes nothing", async (t) => {
  const w = await setup(t);
  void w.h.start(...w.remove("A"));
  const view = await w.question();
  for (const answer of ["check", "allow", "done", "yes", undefined]) await w.no("INVALID_AGENT_INPUT", "ask-answer", { id: view.id, answer });
  await w.no("INVALID_AGENT_INPUT", "ask-answer");
  assert.deepEqual([w.gone(), (await w.shown()).id], [[], view.id]);
});

test("a title from a secret category is not shown while Thread's own lock is on", async (t) => {
  const w = await setup(t);
  w.category("S", true);
  w.vault.world.user(["task/addTask", [{ tid: "hidden", title: "SECRET task", categories: ["S"] }]]);
  refused(await w.h.call(...w.remove("hidden"), chat), "not_found");
  w.vault.put(row({ delete: false, grants: ["S"] }));
  void w.h.start(...w.remove("hidden", "B"));
  assert.deepEqual((await w.question()).items, [{ title: null }, { title: "Task B", due: null }], "nor its date");
  w.secretOpen = true;
  assert.deepEqual((await w.shown()).items.map((item) => item.title), ["SECRET task", "Task B"]);
});

/* ------------------------------ What changes while it is asked ------------------------------ */

test("a no in the chat is one whatever happened meanwhile: the right turned on, the question forgotten, allowed in the window", async (t) => {
  const w = await setup(t), no = (ask, tid, action) => w.h.call(...w.remove(tid), { ...chat, asked: { token: ask.token, action } });
  for (const [action, code] of [["decline", "refused_by_user"], ["cancel", "closed_by_user"]]) {
    const { ask } = await w.h.call(...w.remove("A"), chat);
    await w.rights({ delete: true });
    refused(await no(ask, "A", action), code); // also right away: nothing is left to ask
    await w.rights({ delete: false });
  }
  w.now += KEEP_MS;
  const { ask } = await w.h.call(...w.remove("A"), chat);
  w.now += KEEP_MS;
  await wait(QUICK_MS);
  refused(await no(ask, "A", "decline"), "refused_by_user");
  const other = (await w.h.call(...w.remove("B"), chat)).ask, late = w.h.start(...w.remove("B")), view = await w.question();
  await wait(QUICK_MS);
  await w.press(view, "once");
  fine(await w.h.answer(late));
  refused(await no(other, "B", "decline"), "refused_by_user");
  assert.deepEqual(w.gone(), ["B"]);
});

test("a yes is good only for what was asked: a right turned off since then is asked in the window", async (t) => {
  const w = await setup(t), { ask } = await w.h.call(...w.remove("A"), chat);
  await wait(QUICK_MS);
  await w.rights({ read: false });
  const call = w.h.start(...w.remove("A"), undefined, { ...chat, asked: { token: ask.token, action: "accept" } });
  assert.match((await w.question()).note, /^이 연결은 읽기, 삭제가 꺼져 있어요/);
  assert.deepEqual(w.gone(), []);
  // And while the window asks: it says what is missing now, and allowing it is enough.
  await w.rights({});
  assert.match((await w.shown()).note, /^이 연결은 삭제가 꺼져 있어요/);
  await w.rights({ read: false });
  const view = await w.shown();
  assert.match(view.note, /^이 연결은 읽기, 삭제가 꺼져 있어요/);
  await w.press(view, "always");
  fine(await w.h.answer(call));
  assert.deepEqual([w.gone(), w.vault.connection(ID).read, w.vault.connection(ID).delete], [["A"], true, true]);
});

test("계속 허용 for reading says that secret categories come back", async (t) => {
  const w = await setup(t);
  w.category("S", true);
  w.vault.put(row({ read: false, write: true, delete: false, grants: ["S"] }));
  void w.h.start("list_tasks");
  assert.equal((await w.question()).always, "이 연결의 읽기 권한을 켜요. 전에 허용한 비밀 카테고리 1개도 다시 보여요. 설정에서 끌 수 있어요");
});

test("the window shows what is so now: a category made secret, a task that is gone", async (t) => {
  const w = await setup(t);
  w.category("S", false);
  w.vault.world.user(["task/addTask", [{ tid: "T", title: "Doctor", due_date: w.now, categories: ["S"] }]]);
  w.vault.put(row({ delete: false }));
  const call = w.h.start(...w.remove("T")), other = w.h.start(...w.remove("A")), view = await w.question(), window = await w.pane();
  assert.equal(view.items[0].title, "Doctor");
  // Made secret: this connection may not know of it any more.
  for (const [key, one] of w.vault.world.rows) if (one.entityType === "category" && one.entityId === "S") w.vault.world.rows.set(key, { ...one, fields: { ...one.fields, secret: true } });
  const told = window.told;
  w.service.rowsChanged(w.entry);
  refused(await w.h.answer(call), "not_found");
  assert.ok(window.told > told);
  assert.equal((await w.question()).items[0].title, "Task A");
  w.vault.world.user(["task/deleteTask", ["A"]]);
  w.service.rowsChanged(w.entry);
  refused(await w.h.answer(other), "not_found");
  await w.quiet();
});

test("allowed once is used up by a call that the rules refuse", async (t) => {
  const w = await setup(t);
  w.vault.world.user(["task/addTask", [{ tid: "R", title: "Rent", due_date: w.now + 86400000, repeat_period: "month" }]]);
  w.vault.put(row({ read: false, write: true, delete: false }));
  const wrong = ["complete_tasks", { tasks: [{ task_id: "R", expected_due_date: "2020-01-01" }] }], call = w.h.start(...wrong);
  await w.press(await w.question(), "once");
  assert.equal((await w.h.answer(call)).error, true);
  void w.h.start(...wrong);
  await w.question();
});

test("the window's page crashed or was never drawn: another one asks, but not for ever; a moved window stays there", async (t) => {
  const w = await setup(t);
  void w.h.start(...w.remove("A"));
  const view = await w.question(), first = await w.pane();
  await w.ok("ask-size", 200);
  first.webContents.emit("render-process-gone");
  assert.equal(first.destroyed, true);
  const second = await w.pane();
  assert.equal((await w.shown()).id, view.id, "nobody said no");
  await w.ok("ask-size", 200);
  second.bounds = { ...second.bounds, x: 300, y: 400 };
  await w.ok("ask-size", 260);
  assert.deepEqual([second.bounds.x, second.bounds.y, second.bounds.height], [300, 340, 260 + 2 * MARGIN]);
  await w.ok("ask-size", 1000);
  assert.equal(second.bounds.y, 0, "not over the upper edge of the screen");
  await w.ok("ask-size", 0);
  const third = await w.pane();
  assert.notEqual(third, second);
  third.webContents.emit("did-fail-load");
  await wait(1100);
  assert.equal(w.asked(), undefined);
  assert.equal(w.opened.length, 3);
});

test("calls taken back at once open no windows", async (t) => {
  const w = await setup(t);
  for (let i = 0; i < 30; i++) { const call = w.h.start(...w.remove("A")); w.h.cancel(call); await w.h.answer(call); }
  await wait(80);
  assert.ok(w.opened.length <= 1, String(w.opened.length));
});

test("a no in the window ends what was allowed before for the same call and not used", async (t) => {
  for (const answer of ["deny", "later"]) await t.test(answer, async (t) => {
    const w = await setup(t), { ask } = await w.h.call(...w.remove("A"), chat);
    await wait(QUICK_MS);
    await w.rights({ read: false });
    const call = w.h.start(...w.remove("A"), undefined, { ...chat, asked: { token: ask.token, action: "accept" } });
    await w.press(await w.question(), answer);
    refused(await w.h.answer(call), answer === "deny" ? "refused_by_user" : "closed_by_user");
    await w.rights({});
    assert.ok((await w.h.call(...w.remove("A"), chat)).ask, "asked again");
    assert.deepEqual(w.gone(), []);
  });
});

test("the window asks already: the same call is not asked in the chat as well, and one allowed there takes the window away", async (t) => {
  const w = await setup(t, { askMs: 120 });
  w.vault.put(row({ write: false, delete: false }));
  const add = ["create_tasks", { tasks: [{ title: "NEW" }] }], first = (await w.h.call(...add, chat)).ask, second = (await w.h.call(...add, chat)).ask;
  refused(await w.h.call(...add, { ...chat, asked: { token: first.token, action: "accept" } }), "not_allowed_yet"); // too quick
  const view = await w.question();
  refused(await w.h.call(...add, chat), "not_allowed_yet");
  assert.equal((await w.shown()).id, view.id);
  await wait(QUICK_MS);
  fine(await w.h.call(...add, { ...chat, asked: { token: second.token, action: "accept" } }));
  await w.quiet();
});

test("the window does not go while the user is at the password: the call taken back, the task gone", async (t) => {
  const w = await setup(t);
  w.verdict = { code: "OS_AUTH_UNAVAILABLE", passwordAvailable: true };
  let call = w.h.start(...w.remove("A")), view = await w.question();
  const window = await w.pane();
  assert.deepEqual(await w.press(view, "always"), { password: true });
  w.h.cancel(call);
  assert.equal((await w.h.answer(call)).data.error, "cancelled");
  assert.deepEqual([w.asked(), (await w.shown()).id, (await w.shown()).late], [window, view.id, true]);
  await w.press(view, "deny");
  call = w.h.start(...w.remove("B"));
  view = await w.question();
  await w.press(view, "always");
  w.vault.world.user(["task/deleteTask", ["B"]]);
  w.service.rowsChanged(w.entry);
  refused(await w.h.answer(call), "not_found");
  const now = await w.shown();
  assert.deepEqual([now.id, now.late, now.items], [view.id, true, []]);
  w.verdict = { verified: true };
  assert.deepEqual(await w.press(view, "always", { password: "right one" }), { done: true });
  assert.equal(w.vault.connection(ID).delete, true);
  await w.quiet();
});

test("a new task for an allowed secret category: its title is not shown while Thread's own lock is on", async (t) => {
  const w = await setup(t);
  w.category("S", true);
  w.vault.put(row({ write: false, delete: false, grants: ["S"] }));
  void w.h.start("create_tasks", { tasks: [{ title: "SECRET new", category_ids: ["S"] }, { title: "Plain" }] });
  assert.deepEqual((await w.question()).items, [{ title: null }, { title: "Plain" }]);
  w.secretOpen = true;
  assert.equal((await w.shown()).items[0].title, "SECRET new");
});

test("a new order of the categories: asked with their names in that order, a secret one without its name while locked", async (t) => {
  const w = await setup(t);
  for (const [cid, closed] of [["S", true], ["A", false], ["B", false]]) w.category(cid, closed);
  w.vault.put(row({ write: false, delete: false, grants: ["S"] }));
  void w.h.start("reorder_categories", { category_ids: ["B", "S", "A"] });
  const view = await w.question();
  assert.match(view.title, /카테고리 순서를 바꾸려고 해요$/);
  assert.deepEqual([view.items.map((item) => item.title !== null), view.items[1], view.more], [[true, false, true], { title: null, category: true }, 0]);
  await w.press(view, "deny");
  assert.deepEqual(w.vault.world.history, []);
});

test("the pipe breaks while the user is asked: the helper hears what they said, and does not send the call again", async (t) => {
  const w = await setup(t);
  for (const [answer, code] of [["deny", "refused_by_user"], ["later", "closed_by_user"]]) {
    const call = w.h.start(...w.remove("A")), view = await w.question(), next = await helper(w.folder), verdict = next.checked(call);
    await next.heard();
    await w.press(view, answer);
    const { state, error, data } = await verdict;
    assert.deepEqual([state, error, data.error], ["not_applied", true, code]);
  }
});

/* ------------------------------ The secret categories ------------------------------ */

const secret = "request_secret_access";
async function withSecrets(t, options) {
  const w = await setup(t, options);
  w.category("S", true);
  w.category("S2", true);
  w.category("N", false);
  return w;
}

test("a secret request: always in Thread's window, the categories only after a check, and an answer that is always the same", async (t) => {
  const w = await withSecrets(t), call = w.h.start(secret, { reason: "to plan\nyour week" }, undefined, chat), view = await w.question();
  assert.deepEqual(view, { id: view.id, kind: "secret", late: false, checked: false, name: "Claude Code", title: "Claude Code가 비밀 카테고리를 보게 해 달라고 요청했어요", reason: "to plan your week" });
  assert.doesNotMatch(JSON.stringify(view), /SECRET/);
  await w.no("INVALID_AGENT_INPUT", "ask-answer", { id: view.id, answer: "allow", categories: ["S"] });
  w.verdict = { code: "OS_AUTH_CANCELLED" };
  assert.deepEqual(await w.press(view, "check"), { cancelled: true });
  w.verdict = { verified: true };
  const offer = [{ id: "S", title: "SECRET S", color: w.vault.world.row("category", "S").color ?? null, had: false }, { id: "S2", title: "SECRET S2", color: w.vault.world.row("category", "S2").color ?? null, had: false }];
  assert.deepEqual(await w.press(view, "check"), { categories: offer });
  assert.equal(w.checks.at(-1).reason, "비밀 카테고리 요청을 보려면 확인이 필요해요.");
  await w.no("INVALID_AGENT_INPUT", "ask-answer", { id: view.id, answer: "allow", categories: ["N"] });
  assert.deepEqual(await w.press(view, "allow", { categories: ["S", "N"] }), { done: true });
  const always = fine(await w.h.answer(call));
  assert.doesNotMatch(JSON.stringify(always), /SECRET/);
  assert.deepEqual([w.vault.connection(ID).grants, w.vault.grants], [["S"], [[ID, ["S"], w.now]]]);
  // Asked again: the allowed one is there already, and stays when another comes.
  const again = w.h.start(secret), next = await w.question();
  assert.deepEqual((await w.press(next, "check")).categories.map((one) => [one.id, one.had]), [["S", true], ["S2", false]]);
  await w.press(next, "allow", { categories: ["S2"] });
  assert.deepEqual(fine(await w.h.answer(again)), always);
  assert.deepEqual(w.vault.connection(ID).grants.slice().sort(), ["S", "S2"]);
  // Refused: quiet for an hour, with the same words after the same time as from a user who does not answer.
  const no = w.h.start(secret);
  await w.press(await w.question(), "deny");
  assert.deepEqual(fine(await w.h.answer(no)), always);
});

test("a request the user does not see waits as long as one they leave alone", async (t) => {
  const askMs = 150, w = await withSecrets(t, { askMs }), timed = async () => { const begun = performance.now(), data = fine(await w.h.call(secret)); return [data, performance.now() - begun]; };
  const [always, alone] = await timed(), view = await w.question();
  assert.ok(alone >= askMs - 5, String(alone));
  assert.equal(view.late, true);
  await w.press(view, "deny");
  const unseen = async (why) => { const [data, took] = await timed(); assert.deepEqual(data, always, why); assert.ok(took >= askMs - 5 && took < askMs + 400, `${why}: ${took}`); assert.equal(await w.shown(), null, why); assert.equal(w.asked(), undefined, why); };
  await unseen("refused");
  w.lock();
  w.unlock();
  await unseen("refused before a lock");
  w.now += SECRET_REFUSED_MS;
  assert.deepEqual((await timed())[0], always);
  const next = await w.question();
  await w.ok("update", { id: ID, patch: { ask: false } });
  assert.equal(w.asked(), undefined, "turned off while one waits");
  assert.deepEqual(await w.press(next, "check"), { done: true });
  await unseen("turned off");
  await w.ok("update", { id: ID, patch: { ask: true } });
  await timed();
  await w.press(await w.question(), "later");
  await unseen("closed");
  w.now += KEEP_MS;
  await timed();
  await w.question();
});

test("nothing to show: quiet for an hour, or until there is a new secret category", async (t) => {
  const askMs = 100, w = await setup(t, { askMs });
  const always = fine(await w.h.call(secret)), view = await w.question();
  assert.deepEqual(await w.press(view, "check"), { categories: [] });
  await w.press(view, "done");
  assert.deepEqual(fine(await w.h.call(secret)), always);
  assert.equal(w.asked(), undefined);
  w.category("S", true);
  // One timer like the quiet answer: a second one, however short, would tell by its time that there is a new one.
  const waits = [], wait = w.service.questions.wait;
  w.service.questions.wait = function (...args) { waits.push(args[0]?.kind); return wait.apply(this, args); };
  assert.deepEqual(fine(await w.h.call(secret)), always);
  assert.deepEqual(waits, ["secret"]);
  await w.question();
});

test("a secret request of a connection that may not read is not asked at all, and a lock ends one", async (t) => {
  const w = await withSecrets(t);
  w.vault.put(row({ read: false }), row({ id: OTHER, name: "Codex", app: "codex" }));
  refused(await w.h.call(secret, {}, chat), "not_allowed");
  await w.quiet();
  const other = await helper(w.folder, { id: OTHER }), asked = other.start(secret);
  assert.equal((await w.question()).title, "Codex가 비밀 카테고리를 보게 해 달라고 요청했어요");
  w.lock();
  refused(await other.answer(asked), "locked");
  assert.equal(w.asked(), undefined);
});

test("the names of the secret categories stay for a few minutes after the check, however often the AI app asks", async (t) => {
  const w = await withSecrets(t);
  void w.h.start(secret);
  const view = await w.question();
  await w.press(view, "check");
  assert.equal((await w.shown()).checked, true);
  w.now += CHECKED_MS - 1000;
  void w.h.start(secret);
  await w.h.heard();
  assert.deepEqual([(await w.shown()).id, (await w.shown()).checked], [view.id, true]);
  w.now += 1000;
  assert.equal((await w.shown()).checked, false);
  assert.deepEqual(await w.press(view, "allow", { categories: ["S"] }), { again: true });
  assert.deepEqual(w.vault.connection(ID).grants, []);
  assert.equal((await w.press(view, "check")).categories.length, 2);
  assert.deepEqual(await w.press(view, "allow", { categories: ["S"] }), { done: true });
});

test("what became of a secret request does not show in the answers about rights", async (t) => {
  const w = await withSecrets(t);
  w.vault.world.user(...Array.from({ length: MAX_ASKS }, (_, i) => ["task/addTask", [{ tid: "T" + i, title: "T" + i }]]));
  void w.h.start(secret);
  await w.press(await w.question(), "later");
  for (let i = 1; i < MAX_REFUSED; i++) { const call = w.h.start(...w.remove("A")); await w.press(await w.question(), "deny"); refused(await w.h.answer(call), "refused_by_user"); }
  w.now += KEEP_MS;
  void w.h.start(secret);
  await w.question();
  for (let i = 0; i < MAX_ASKS; i++) void w.h.start(...w.remove("T" + i));
  await w.h.heard();
  refused(await w.h.call(...w.remove("A")), "asking_already");
  assert.equal(w.service.questions.asks.length, MAX_ASKS + 1);
});

test("a new secret category after there was nothing to show: a refusal does not come early, a yes does", async (t) => {
  const askMs = 400, w = await setup(t, { askMs }), asked = async (press) => { const begun = performance.now(), call = w.h.start(secret); await press(await w.question()); fine(await w.h.answer(call)); return performance.now() - begun; };
  await asked(async (view) => { await w.press(view, "check"); await w.press(view, "done"); });
  w.category("S", true);
  const no = await asked((view) => w.press(view, "deny"));
  assert.ok(no >= askMs - 5, String(no));
  w.now += SECRET_REFUSED_MS;
  w.vault.put(row({ delete: false, grants: ["S"] }));
  await asked(async (view) => { await w.press(view, "check"); await w.press(view, "done"); });
  w.category("S2", true);
  const yes = await asked(async (view) => { await w.press(view, "check"); await w.press(view, "allow", { categories: ["S2"] }); });
  assert.ok(yes < askMs - 50, String(yes));
});

test("the categories to pick from are those of now", async (t) => {
  const w = await withSecrets(t);
  void w.h.start(secret);
  const view = await w.question();
  assert.equal("categories" in view, false);
  await w.press(view, "check");
  assert.deepEqual((await w.shown()).categories.map((one) => one.id), ["S", "S2"]);
  for (const [key, one] of w.vault.world.rows) if (one.entityType === "category" && one.entityId === "S") w.vault.world.rows.set(key, { ...one, fields: { ...one.fields, secret: false } });
  w.service.rowsChanged(w.entry);
  assert.deepEqual((await w.shown()).categories.map((one) => one.id), ["S2"]);
});
