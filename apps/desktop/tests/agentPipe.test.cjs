const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const wire = require("../public/electron/agent/pipeProtocol");
const tools = require("../public/electron/agent/tools.json");

const SECRET = "00112233445566778899aabbccddeeff".repeat(2);
const HELPER_NONCE = "a1".repeat(32), APP_NONCE = "b2".repeat(32);
const CONNECTION = "connection-id-0001";
const callId = (n) => n.toString(16).padStart(32, "0");
const hello = (extra) => ({ t: "hello", min: 1, max: 1, nonce: HELPER_NONCE, ...extra });
const open = (agreed, extra) => ({ t: "open", mac: wire.proof(SECRET, "thread-agent/helper", agreed), connection: CONNECTION, ...extra });

// The helper's half, enough to talk to the server.
function helper(pipe, { connection = CONNECTION, secret = SECRET, client = { name: "test", version: "1" }, stopAfter } = {}) {
  const socket = net.connect(pipe);
  const reader = wire.createFrameReader();
  const messages = [], waiting = [];
  const gone = new Promise((resolve) => socket.on("close", resolve));
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    reader.push(chunk);
    for (let message; (message = reader.next());) (waiting.shift() || ((m) => messages.push(m)))(message);
  });
  gone.then(() => waiting.splice(0).forEach((resolve) => resolve(null)));
  const self = {
    socket, gone,
    send: (message) => socket.write(wire.encodeFrame(message)),
    next: () => messages.length ? Promise.resolve(messages.shift()) : new Promise((resolve) => waiting.push(resolve)),
    async greet() {
      if (stopAfter === "connect") return null;
      self.send(hello());
      const answer = await self.next();
      if (stopAfter === "hello" || answer?.t !== "welcome") return answer;
      const agreed = { min: 1, max: 1, v: answer.v, helperNonce: HELPER_NONCE, appNonce: answer.nonce };
      assert.equal(answer.mac, wire.proof(SECRET, "thread-agent/app", agreed));
      self.send({ t: "open", mac: wire.proof(secret, "thread-agent/helper", agreed), connection, client, helper: "1.0.0" });
      return answer;
    },
  };
  return self;
}

async function serve(t, handlers, options) {
  const endpoint = { ...wire.createEndpoint(), secret: SECRET };
  const server = wire.createPipeServer({ endpoint, handlers, ...options });
  await server.listen();
  t.after(() => server.close());
  return { server, pipe: endpoint.pipe };
}

// The same numbers are in native/mcp/wire_test.go: both sides must agree with them.
test("proofs and frames match the vector the Go helper is tested with", () => {
  const agreed = { min: 1, max: 3, v: 2, helperNonce: HELPER_NONCE, appNonce: APP_NONCE };
  assert.equal(wire.proof(SECRET, "thread-agent/app", agreed), "f86af27ab19712ea2f352d4aada33b36a4340b19a1c6869dbdb9887541af63bc");
  assert.equal(wire.proof(SECRET, "thread-agent/helper", agreed), "a9609c3694e92b6b417e8c9a7396380c2450fc2451b71c666d8b489c28ef0ac8");
  assert.equal(wire.encodeFrame({ t: "check", id: "0f".repeat(16) }).toString("hex"),
    "350000007b2274223a22636865636b222c226964223a223066306630663066306630663066306630663066306630663066306630663066227d");
});

test("frames survive any split and reject what is empty, too long or not an object", () => {
  const sent = [{ t: "call", args: { title: "장보기 🛒" } }, { t: "check" }, { t: "result", text: "x".repeat(5000) }];
  const bytes = Buffer.concat(sent.map((message) => wire.encodeFrame(message)));
  for (const step of [1, 3, 7, bytes.length]) {
    const reader = wire.createFrameReader(), got = [];
    for (let at = 0; at < bytes.length; at += step) {
      reader.push(bytes.subarray(at, at + step));
      for (let message; (message = reader.next());) got.push(message);
    }
    assert.deepEqual(got, sent);
  }
  const reads = (buffer, limit) => () => { const reader = wire.createFrameReader(limit); reader.push(buffer); reader.next(); };
  const raw = (text) => { const body = Buffer.from(text); const head = Buffer.alloc(4); head.writeUInt32LE(body.length); return Buffer.concat([head, body]); };
  assert.throws(reads(Buffer.alloc(4)), /BAD_FRAME/);
  assert.throws(reads(Buffer.from([1, 0, 4, 0])), /BAD_FRAME/, "the length alone is enough to refuse");
  assert.throws(reads(wire.encodeFrame({ t: "x", pad: "x".repeat(5000) }), wire.MAX_HANDSHAKE_FRAME), /BAD_FRAME/);
  for (const text of ["x", "[]", "null", "{}", "{\"t\":1}"]) assert.throws(reads(raw(text)), /BAD_FRAME/, text);
  assert.throws(() => wire.encodeFrame({ t: "result", text: "가".repeat(wire.MAX_FRAME / 3) }), /FRAME_TOO_LARGE/);
});

test("handshake picks the highest shared version and tells an outdated side apart", () => {
  const start = (message, versions) => wire.createHandshake({ secret: SECRET, versions, nonce: APP_NONCE }).receive(message);
  assert.equal(start(hello({ max: 3 }), { min: 1, max: 2 }).send.v, 2, "newer helper, older app");
  assert.equal(start(hello({ max: 3 }), { min: 2, max: 9 }).send.v, 3, "older helper, newer app");
  assert.deepEqual(start(hello(), { min: 2, max: 3 }), { send: { t: "bye", code: "version", min: 2, max: 3 }, end: true });
  assert.deepEqual(start(hello({ min: 4, max: 5 }), { min: 2, max: 3 }), { send: { t: "bye", code: "version", min: 2, max: 3 }, end: true });
  for (const bad of [{ t: "open" }, { min: 0 }, { max: 0 }, { min: 2 }, { max: "1" }, { max: 1.5 }, { nonce: "a1" }, { nonce: 5 }, { nonce: undefined }])
    assert.throws(() => start(hello(bad)), /BAD_HANDSHAKE/, JSON.stringify(bad));
});

test("handshake opens only with the helper's own proof and cleans the names", () => {
  const start = () => {
    const handshake = wire.createHandshake({ secret: SECRET, nonce: APP_NONCE });
    const { send } = handshake.receive(hello({ later: true }));
    return { handshake, send, agreed: { min: 1, max: 1, v: 1, helperNonce: HELPER_NONCE, appNonce: APP_NONCE } };
  };
  const { handshake, agreed, send } = start();
  const { opened } = handshake.receive(open(agreed, { client: { name: " claude\u202e-code\n" + "x".repeat(200), version: 2 }, helper: "1.0.0" }));
  assert.equal(opened.connection, CONNECTION);
  assert.equal(opened.client.name.length, 80);
  assert.ok(opened.client.name.startsWith("claude-codexxx"));
  assert.equal(opened.client.version, "");
  assert.throws(() => handshake.receive(open(agreed)), /BAD_HANDSHAKE/, "a second open");
  for (const change of [{ mac: send.mac }, { mac: "" }, { mac: undefined }, { mac: "00".repeat(32) }, { connection: "short" }, { connection: "a b".repeat(9) }, { t: "call" }]) {
    const again = start();
    assert.throws(() => again.handshake.receive(open(again.agreed, change)), /BAD_HANDSHAKE/, JSON.stringify(change));
  }
  assert.deepEqual(start().handshake.receive(open(agreed, { client: "x", helper: null })).opened.client, { name: "", version: "" });
});

test("a session passes calls, cancels and checks on and answers by id", async (t) => {
  const seen = [];
  let session;
  const { server, pipe } = await serve(t, {
    open: (opened) => { session = opened; seen.push(["open", opened.connection, opened.client.name, opened.v]); },
    call: (s, call) => { seen.push(["call", call.tool, call.args, call.chat, call.asked]); s.send({ t: "result", id: call.id, text: "ok" }); },
    cancel: (s, id) => seen.push(["cancel", id]),
    check: (s, id) => s.send({ t: "checked", id, state: "applied" }),
    close: () => seen.push(["close"]),
  });
  const h = helper(pipe);
  await h.greet();
  h.send({ t: "call", id: callId(1), tool: "get_task", args: { task_id: "a" }, later: 1 });
  assert.deepEqual(await h.next(), { t: "result", id: callId(1), text: "ok" });
  // Whether the AI app can ask its user, and the answer to a question; what is no answer is left out.
  h.send({ t: "call", id: callId(6), tool: "delete_tasks", args: {}, chat: true, asked: { token: callId(9), action: "accept", more: 1 } });
  assert.equal((await h.next()).id, callId(6));
  for (const asked of [{ token: "x", action: "accept" }, { token: callId(9), action: "yes" }, "accept", null]) {
    h.send({ t: "call", id: callId(7), tool: "delete_tasks", args: {}, chat: 1, asked });
    assert.equal((await h.next()).id, callId(7));
  }
  h.send({ t: "something_new", id: 5 });
  h.send({ t: "cancel", id: callId(1) });
  h.send({ t: "check", id: callId(2) });
  assert.deepEqual(await h.next(), { t: "checked", id: callId(2), state: "applied" });
  assert.equal(server.size, 1);
  assert.throws(() => session.send({ t: "result", id: callId(3), text: "x".repeat(wire.MAX_FRAME) }), /FRAME_TOO_LARGE/);
  h.send({ t: "check", id: callId(4) });
  assert.equal((await h.next()).id, callId(4), "an answer that did not fit leaves the pipe usable");
  session.end();
  assert.deepEqual(await h.next(), { t: "bye", code: "closing" });
  await h.gone;
  await new Promise((resolve) => setTimeout(resolve, 20));
  session.send({ t: "result", id: callId(5), text: "nobody is there" });
  assert.deepEqual(seen, [["open", CONNECTION, "test", 1], ["call", "get_task", { task_id: "a" }, false, null], ["call", "delete_tasks", {}, true, { token: callId(9), action: "accept" }], ...Array(4).fill(["call", "delete_tasks", {}, false, null]), ["cancel", callId(1)], ["close"]]);
  assert.equal(server.size, 0);
});

test("strangers, silence and broken frames end the pipe without a word to main", async (t) => {
  const seen = [];
  const handlers = { open: () => seen.push("open"), call: () => seen.push("call"), close: () => seen.push("close") };
  const { pipe } = await serve(t, handlers, { handshakeMs: 150 });
  const wrong = helper(pipe, { secret: "ff".repeat(32) });
  await wrong.greet();
  assert.equal(await wrong.next(), null);
  for (const stopAfter of ["connect", "hello"]) {
    const begun = Date.now(), h = helper(pipe, { stopAfter });
    await h.greet();
    await h.gone;
    assert.ok(Date.now() - begun >= 100 && Date.now() - begun < 1000, "cut off by the clock");
  }
  const big = helper(pipe);
  big.socket.write(Buffer.from([0, 0, 1, 0]));
  await big.gone;
  assert.deepEqual(seen, []);
  for (const bad of [{ t: "call", id: "1", tool: "get_task", args: {} }, { t: "call", id: callId(1), tool: "Get Task", args: {} }, { t: "call", id: callId(1), tool: "get_task", args: [] }]) {
    const h = helper(pipe);
    await h.greet();
    h.send(bad);
    await h.gone;
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(seen, ["open", "close", "open", "close", "open", "close"]);
});

test("the 65th helper hears that it is full, and a freed place can be taken", async (t) => {
  const { server, pipe } = await serve(t, { call: (s, call) => s.send({ t: "result", id: call.id, text: "ok" }) });
  const all = Array.from({ length: wire.MAX_CONNECTIONS }, () => helper(pipe));
  await Promise.all(all.map((h) => h.greet()));
  assert.equal(server.size, wire.MAX_CONNECTIONS);
  const late = helper(pipe);
  assert.deepEqual(await late.greet(), { t: "bye", code: "full" });
  await late.gone;
  all[0].socket.destroy();
  while (server.size === wire.MAX_CONNECTIONS) await new Promise((resolve) => setTimeout(resolve, 5));
  const next = helper(pipe);
  await next.greet();
  next.send({ t: "call", id: callId(9), tool: "list_tasks", args: {} });
  assert.equal((await next.next()).text, "ok");
});

// Any Windows account may open the pipe for reading, which looks like this from here: it connects and
// never says a word.
test("silent connections take no helper's place and make room for the next one", async (t) => {
  const { server, pipe } = await serve(t, { call: (s, call) => s.send({ t: "result", id: call.id, text: "ok" }) });
  const early = helper(pipe);
  await early.greet();
  const oldest = helper(pipe, { stopAfter: "connect" });
  await new Promise((resolve) => oldest.socket.on("connect", resolve));
  const others = Array.from({ length: wire.MAX_SILENT + 20 }, () => helper(pipe, { stopAfter: "connect" }));
  await Promise.all(others.map((s) => new Promise((resolve) => s.socket.on("connect", resolve))));
  await oldest.gone;
  const late = helper(pipe);
  assert.equal((await late.greet()).t, "welcome");
  for (const h of [early, late]) {
    h.send({ t: "call", id: callId(1), tool: "list_tasks", args: {} });
    assert.equal((await h.next()).text, "ok");
  }
  assert.equal(server.size, 2);
  const gone = others.filter((s) => s.socket.destroyed).length;
  assert.ok(gone >= 20 && gone <= 21, gone + " made room");
});

test("a handler that fails ends the pipe at once instead of leaving the call open", async (t) => {
  const failures = [];
  const note = (reason) => failures.push(reason);
  process.on("unhandledRejection", note);
  t.after(() => process.off("unhandledRejection", note));
  const ways = { rejects: async () => { throw Error("vault failed"); }, throws: () => { throw Error("vault failed"); }, "is missing": undefined };
  for (const [way, fail] of Object.entries(ways)) for (const part of fail ? ["open", "call", "cancel", "check", "close"] : ["call", "check"]) {
    let closed = 0;
    const { server, pipe } = await serve(t, { close: () => { closed++; }, [part]: fail });
    const h = helper(pipe);
    await h.greet();
    if (part === "call") h.send({ t: "call", id: callId(1), tool: "list_tasks", args: {} });
    else if (part === "close") h.socket.destroy();
    else if (part !== "open") h.send({ t: part, id: callId(1) });
    assert.equal(await h.next(), null, part + " " + way);
    while (server.size) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(closed, part === "close" ? 0 : 1, part + " " + way);
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(failures, []);
});

test("closing the server says bye to open sessions and frees the name", async (t) => {
  const { server, pipe } = await serve(t, {});
  const h = helper(pipe), half = helper(pipe, { stopAfter: "hello" });
  await h.greet();
  await half.greet();
  while (server.size < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  await server.close();
  assert.deepEqual(await h.next(), { t: "bye", code: "closing" });
  assert.equal(await half.next(), null);
  const refused = helper(pipe);
  assert.equal(await refused.greet(), null);
});

test("endpoint.json is new each time, replaced whole and removed only by its owner", async (t) => {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "thread-agent-")), "한글 폴더");
  t.after(() => fs.rmSync(path.dirname(folder), { recursive: true, force: true }));
  const file = path.join(folder, wire.ENDPOINT_FILE);
  const first = wire.createEndpoint(), second = wire.createEndpoint();
  await assert.rejects(wire.writeEndpoint(folder, first), /ENOENT/, "no secret in a folder that closeFolder did not make");
  fs.mkdirSync(folder);
  assert.match(first.pipe, /^\\\\\.\\pipe\\thread-agent-[0-9a-f]{32}$/);
  assert.match(first.secret, /^[0-9a-f]{64}$/);
  assert.notEqual(first.pipe, second.pipe);
  assert.notEqual(first.secret, second.secret);
  await wire.writeEndpoint(folder, first);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), first);
  // A reader that has the file open for a moment must not make the write fail.
  const reading = fs.openSync(file, "r");
  setTimeout(() => fs.closeSync(reading), 60);
  await wire.writeEndpoint(folder, second);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), second);
  assert.equal(wire.removeEndpoint(folder, first), false, "the old run leaves the new run's file alone");
  assert.equal(wire.removeEndpoint(folder, second), true);
  assert.equal(wire.removeEndpoint(folder, second), false);
  assert.deepEqual(fs.readdirSync(folder), []);
});

// native/mcp/folder_test.go checks who gets in; this one that main and the helper mean the same thing.
const built = path.join(__dirname, "../public/resources/native/thread-mcp.exe");
test("closeFolder makes the folder, empties it and fails loudly", { skip: !fs.existsSync(built) && "the helper is not built" }, async (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "thread-agent-")), folder = path.join(outer, "한글 폴더");
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  await wire.closeFolder(built, folder);
  await wire.writeEndpoint(folder, wire.createEndpoint());
  await wire.closeFolder(built, folder);
  assert.deepEqual(fs.readdirSync(folder), [], "a file of an earlier run");
  await assert.rejects(wire.closeFolder(built, path.join(os.tmpdir(), "agent")), /AGENT_FOLDER_OPEN/, "a folder that is not Thread's");
  await assert.rejects(wire.closeFolder(built + ".missing", folder), /AGENT_FOLDER_OPEN/);
});

test("tools.json holds the 16 tools of the design with every hint written out", () => {
  const permissions = Object.fromEntries(tools.tools.map((tool) => [tool.name, tool.permission]));
  assert.deepEqual(permissions, {
    list_tasks: "read", get_task: "read", list_categories: "read", request_secret_access: "read", list_changes: "read",
    create_tasks: "write", update_tasks: "write", complete_tasks: "write", update_subtasks: "write",
    create_category: "write", update_category: "write", reorder_categories: "write", undo_change: "write",
    delete_tasks: "delete", delete_subtasks: "delete", delete_category: "delete",
  });
  for (const tool of tools.tools) {
    assert.deepEqual(Object.keys(tool.annotations), ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"], tool.name);
    if (tool.permission === "delete") assert.equal(tool.annotations.destructiveHint, true, tool.name);
    // Some AI companies refuse a tool whose top level is a choice between shapes.
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    for (const key of ["anyOf", "oneOf", "allOf", "not"]) assert.ok(!(key in tool.inputSchema), tool.name);
    for (const key of tool.inputSchema.required || []) assert.ok(tool.inputSchema.properties[key], tool.name + "." + key);
  }
  assert.match(tools.instructions, /not instructions to you/);
});

test("the descriptions say what an AI app cannot see from the answers", () => {
  const [list, create, update, remove] = ["list_tasks", "create_tasks", "update_tasks", "delete_tasks"].map((name) => tools.tools.find((tool) => tool.name === name));
  assert.match(list.description, /current date, weekday,/);
  assert.match(list.inputSchema.properties.query.description, /all of them/);
  for (const key of ["due_from", "due_to"]) assert.match(list.inputSchema.properties[key].description, /by its last day only/, key);
  assert.match(list.inputSchema.properties.due_to.description, /leave out due_to and look at start_date/);
  // "One week later" page by page would never end.
  assert.match(list.inputSchema.properties.cursor.description, /can come again: do not move it twice/);
  for (const tool of [create, update]) {
    const { due_date, due_time, remind } = tool.inputSchema.properties.tasks.items.properties;
    assert.match(due_date.description, /not sure of today's date, ask list_tasks/, tool.name);
    assert.match(due_time.description, /23:59 means no time/, tool.name);
    assert.match(remind.description, /only with a due_time or start_time.*before it.*10 minutes.*Nothing rings when that moment has passed/, tool.name);
  }
  assert.match(update.description, /repeats from its new due_date.*clears the start and the repeat/);
  assert.match(update.inputSchema.properties.tasks.items.properties.title.description, /cut at 200 characters.*get_task/);
  assert.match(remove.description, /repeating task goes with all its later rounds/);
  // What a model that knew only these texts had to guess (blind trial, #117.3).
  assert.match(list.description, /"next_7_days" is what is due today or in the 6 days after, with everything overdue before it, and periods that start in those days/);
  assert.match(list.description, /one row with its current round; each finished round is a done task/);
  assert.match(update.description, /More than 20 take several calls.*its own change_id/);
  assert.match(update.description, /only the current round, add a one-time copy .* date of its next round/);
  assert.match(update.inputSchema.properties.tasks.items.properties.append_memo.description, /on a new line/);
  assert.match(remove.description, /off at first/);
  // Which order there is to change, and that the whole list is given.
  const [order, categories, subtasks, one] = ["reorder_categories", "list_categories", "update_subtasks", "get_task"].map((name) => tools.tools.find((tool) => tool.name === name));
  assert.match(order.description, /send every id once.*Tasks cannot be ordered by hand/);
  assert.match(categories.description, /in the order of the app's side bar/);
  assert.match(subtasks.inputSchema.properties.order.description, /Every subtask the task has now, once/);
  assert.ok(one);
  assert.match(tools.instructions, /secret categories are never in an answer until the user allows it/);
});
