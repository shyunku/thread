// The wire between the helper thread-mcp.exe (native/mcp, Go) and main (#117). This comment is the
// format; wire.go follows it and both test suites check the same vector.
//
// Where: endpoint.json next to the helper, written at every app start and removed at a normal quit:
//   { "pipe": "\\\\.\\pipe\\thread-agent-<32 hex>", "secret": "<64 hex>" }
//   Both are new random values each time. Being under %LOCALAPPDATA% does not keep other Windows
//   accounts out by itself: Codex, for one, lets its sandbox accounts change files there. So
//   closeFolder comes before the first file, Node's default rights let other accounts only read the
//   pipe (they cannot say hello), and the helper refuses a pipe that another account made.
//   The pipe can also be opened from another PC through Windows file sharing: Node has no option
//   against that. What keeps other PCs out is the Windows login of this account and the secret.
// Frame: 4 bytes little-endian length, then that many bytes of one UTF-8 JSON object with a string
//   "t". At most 256 KB; at most 4 KB until the helper has proven itself.
// Handshake (the helper speaks first, all of it within 3 s):
//   helper > { t:"hello", min, max, nonce }          the versions it speaks; nonce is 64 hex
//   app    > { t:"welcome", v, nonce, mac }          v = the highest version both speak
//   helper > { t:"open", mac, connection, client:{ name, version }, helper }
//   mac = hex(HMAC-SHA256(secret bytes, [label, min, max, v, helper nonce, app nonce].join("\n")))
//   with label "thread-agent/app" for welcome and "thread-agent/helper" for open. The helper sends
//   the connection id only after the app's mac was right, so a program that took over the pipe name
//   after a crash never sees one. min, max and v are in the mac: nobody can talk the two down.
// After that (id = 32 hex, a new random number per call):
//   helper > { t:"call", id, tool, args, chat?, asked? }  args is an object
//     chat:true says that the AI app can ask its user a question (MCP elicitation). asked is the answer
//     to one: { token, action }, action "accept", "decline", "cancel", or "failed" when it was not shown.
//   app    > { t:"result", id, text?, data?, error?, ask? } error:true marks a refusal or failure
//     ask: { token, message } in place of an answer, only after chat:true: nothing was done, the helper
//     asks the user in the AI app and sends the call again (another id) with asked.
//     data is the JSON answer. Leave text out then: the helper gives the same JSON as text to AI apps
//     that read only text, so it crosses the pipe (and counts against the 256 KB) once.
//   helper > { t:"cancel", id }                      nobody waits any more; drop it if not started
//   helper > { t:"check", id }                       asked after a lost answer, on a new pipe
//   app    > { t:"checked", id, state, text?, data?, error?, ask? }
//     state "applied", "not_applied" or "unknown" (e.g. locked). A call still running is answered
//     when it ends, "not_applied" then with its answer: what the user refused is not sent again.
//     "not_applied" is a promise: main refuses that id if it still turns up.
//   app    > { t:"bye", code, min?, max? }           then closes: "version" or "full" in place of
//                                                    welcome, "closing" at any time
// Old helper, new app and the reverse: hello, welcome and bye keep this shape in every version, and
// unknown fields and unknown "t" after open are ignored on both sides. So a new field needs no new
// version; raise max for a changed meaning, and min only when an old helper would do harm.
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createHmac, randomBytes, timingSafeEqual } = require("node:crypto");

const VERSIONS = Object.freeze({ min: 1, max: 1 });
const MAX_FRAME = 256 * 1024;
const MAX_HANDSHAKE_FRAME = 4 * 1024;
const HANDSHAKE_MS = 3000;
const MAX_CONNECTIONS = 64;
const MAX_SILENT = 256;
const ENDPOINT_FILE = "endpoint.json";
const HEX64 = /^[0-9a-f]{64}$/;
const CALL_ID = /^[0-9a-f]{32}$/;
const CONNECTION_ID = /^[A-Za-z0-9_-]{16,64}$/;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;

const fault = (code) => Object.assign(Error(code), { code });
const plain = (value) => !!value && typeof value === "object" && !Array.isArray(value);

function encodeFrame(message, limit = MAX_FRAME) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  if (body.length > limit) throw fault("FRAME_TOO_LARGE");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

// Turns pipe chunks into messages. The limit is checked on the length alone, before any of the
// body is kept, so a stranger cannot make main hold more than 4 KB.
function createFrameReader(limit = MAX_FRAME) {
  let chunks = [];
  let size = 0;
  const take = (count) => {
    const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
    chunks = all.length > count ? [all.subarray(count)] : [];
    size = all.length - count;
    return all.subarray(0, count);
  };
  let need = null;
  return {
    setLimit(value) { limit = value; },
    push(chunk) { chunks.push(chunk); size += chunk.length; },
    // The next whole message, or null. One at a time: the limit changes after the handshake.
    next() {
      if (need === null) {
        if (size < 4) return null;
        need = take(4).readUInt32LE(0);
        if (need === 0 || need > limit) throw fault("BAD_FRAME");
      }
      if (size < need) return null;
      const body = take(need);
      need = null;
      let message;
      try { message = JSON.parse(body.toString("utf8")); } catch { throw fault("BAD_FRAME"); }
      if (!plain(message) || typeof message.t !== "string") throw fault("BAD_FRAME");
      return message;
    },
  };
}

function proof(secret, label, { min, max, v, helperNonce, appNonce }) {
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update([label, min, max, v, helperNonce, appNonce].join("\n")).digest("hex");
}

function sameProof(given, expected) {
  return typeof given === "string" && HEX64.test(given)
    && timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

// The AI app names itself, so its name is only a label: one short line of printable text.
const label = (value, max) => typeof value === "string"
  ? value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim().slice(0, max) : "";

// The app's half of the handshake, without a socket. receive(message) returns one of
//   { send }        answer this
//   { send, end }   answer this and close
//   { opened }      done: { connection, client, helper, v }
// and throws BAD_HANDSHAKE for anything else.
function createHandshake({ secret, versions = VERSIONS, nonce = randomBytes(32).toString("hex") }) {
  let agreed = null;
  let done = false;
  return {
    receive(message) {
      if (done) throw fault("BAD_HANDSHAKE");
      if (!agreed) {
        const { min, max } = message;
        if (message.t !== "hello" || !Number.isSafeInteger(min) || !Number.isSafeInteger(max)
          || min < 1 || max < min || !HEX64.test(message.nonce)) throw fault("BAD_HANDSHAKE");
        const v = Math.min(max, versions.max);
        if (v < Math.max(min, versions.min)) {
          done = true;
          return { send: { t: "bye", code: "version", ...versions }, end: true };
        }
        agreed = { min, max, v, helperNonce: message.nonce, appNonce: nonce };
        return { send: { t: "welcome", v, nonce, mac: proof(secret, "thread-agent/app", agreed) } };
      }
      done = true;
      if (message.t !== "open" || !sameProof(message.mac, proof(secret, "thread-agent/helper", agreed))
        || typeof message.connection !== "string" || !CONNECTION_ID.test(message.connection)) throw fault("BAD_HANDSHAKE");
      const client = plain(message.client) ? message.client : {};
      return { opened: {
        connection: message.connection,
        client: { name: label(client.name, 80), version: label(client.version, 40) },
        helper: label(message.helper, 40),
        v: agreed.v,
      } };
    },
  };
}

// The answer to a question, as the helper brings it; anything else is no answer.
const ACTIONS = ["accept", "decline", "cancel", "failed"];
const answered = (value) => (plain(value) && typeof value.token === "string" && CALL_ID.test(value.token) && ACTIONS.includes(value.action) ? { token: value.token, action: value.action } : null);

// One pipe from the first byte to the last. handlers: open(session), call(session, { id, tool, args, chat, asked }),
// cancel(session, id), check(session, id), close(session); close only after open, and all but call and
// check may be left out. session is { connection, client, helper, v, send(message), end(code) }. send
// throws FRAME_TOO_LARGE (nothing was sent, so main can answer shorter) and does nothing once the pipe
// is gone. Any breach of the format destroys the pipe without an answer. So does a handler that throws
// or rejects: the helper then asks "check" at once instead of waiting for an answer that never comes.
// The error itself goes nowhere, so main notes its own. admit() is asked after a valid hello; false
// answers "full".
function attach(socket, { secret, versions, handlers, handshakeMs = HANDSHAKE_MS, admit = () => true }) {
  const reader = createFrameReader(MAX_HANDSHAKE_FRAME);
  const handshake = createHandshake({ secret, versions });
  let session = null;
  let ending = false;
  const timer = setTimeout(() => socket.destroy(), handshakeMs);
  const write = (message) => { const frame = encodeFrame(message); if (!ending && socket.writable) socket.write(frame); };
  // end() waits until the helper has read the last frame; a helper that never reads is cut off.
  const end = (message) => {
    if (ending || socket.destroyed) return;
    ending = true;
    if (message) socket.end(encodeFrame(message)); else socket.end();
    setTimeout(() => socket.destroy(), handshakeMs).unref?.();
  };
  const tell = async (name, ...rest) => {
    if (!handlers[name] && name !== "call" && name !== "check") return; // these two must be answered
    try { await handlers[name](session, ...rest); } catch { socket.destroy(); }
  };
  const onMessage = (message) => {
    if (!session) {
      const step = handshake.receive(message);
      if (step.end) return end(step.send);
      if (step.send) return admit() ? write(step.send) : end({ t: "bye", code: "full" });
      clearTimeout(timer);
      reader.setLimit(MAX_FRAME);
      session = { ...step.opened, send: write, end: (code = "closing") => end({ t: "bye", code }) };
      return void tell("open");
    }
    const { t, id } = message;
    if (t !== "call" && t !== "cancel" && t !== "check") return;
    if (typeof id !== "string" || !CALL_ID.test(id)) throw fault("BAD_FRAME");
    if (t !== "call") return void tell(t, id);
    if (typeof message.tool !== "string" || !TOOL_NAME.test(message.tool) || !plain(message.args)) throw fault("BAD_FRAME");
    tell("call", { id, tool: message.tool, args: message.args, chat: message.chat === true, asked: answered(message.asked) });
  };
  socket.on("data", (chunk) => {
    if (ending) return;
    try {
      reader.push(chunk);
      for (let message; !ending && !socket.destroyed && (message = reader.next());) onMessage(message);
    } catch { socket.destroy(); }
  });
  // A helper that is killed ends in EPIPE or ECONNRESET; close follows either way.
  socket.on("error", () => {});
  socket.on("close", () => {
    clearTimeout(timer);
    if (session) tell("close");
  });
  return { end, get session() { return session; } };
}

// Listens on the endpoint's pipe. A helper takes one of the 64 places with its hello; the 65th hears
// "full" and is let go. Whoever can write a hello is this account (or an administrator) and could read
// the secret as well. Every other account can still open the pipe for reading, so pipes without a hello
// have places of their own, and the oldest of them makes room: a helper says hello at once.
function createPipeServer({ endpoint, handlers, versions, handshakeMs, maxConnections = MAX_CONNECTIONS }) {
  const open = new Set(), silent = new Map();
  const server = net.createServer((socket) => {
    const pipe = attach(socket, { secret: endpoint.secret, versions, handlers, handshakeMs, admit: () => {
      if (open.size >= maxConnections) return false;
      silent.delete(pipe);
      open.add(pipe);
      return true;
    } });
    silent.set(pipe, socket);
    if (silent.size > MAX_SILENT) {
      const [oldest, itsSocket] = silent.entries().next().value;
      silent.delete(oldest);
      itsSocket.destroy();
    }
    socket.on("close", () => { silent.delete(pipe); open.delete(pipe); });
  });
  return {
    get size() { return open.size; },
    listen: () => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint.pipe, () => {
        server.off("error", reject);
        // A later accept error concerns one helper only; without a listener it would end the app.
        server.on("error", () => {});
        resolve();
      });
    }),
    // For quit and "switch off": says bye where a session is open, drops the rest. Not for a locked
    // Thread, which stays on the pipe to answer that it is locked.
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      for (const pipe of [...open, ...silent.keys()]) pipe.end(pipe.session ? { t: "bye", code: "closing" } : null);
    }),
  };
}

function createEndpoint() {
  return { pipe: "\\\\.\\pipe\\thread-agent-" + randomBytes(16).toString("hex"), secret: randomBytes(32).toString("hex") };
}

// Makes the agent folder (%LOCALAPPDATA%\Thread\agent) and keeps every other account out of it and of
// the folder above, whoever made them; native/mcp/folder.go does it. helper is the app's own copy of
// thread-mcp.exe, not the one in the folder. For the moment the feature is turned on and for every app
// start, before any file is put there; when it fails the feature stays off. Only a helper already in the
// folder is left there, and main then compares its bytes: somebody may have changed it before.
async function closeFolder(helper, folder) {
  try { await promisify(execFile)(helper, ["close-folder", folder], { windowsHide: true, timeout: 15000 }); }
  catch { throw fault("AGENT_FOLDER_OPEN"); }
}

// Written whole under another name first: a helper may read at any moment. The rename fails for a
// moment while a helper has the old file open, hence the few short tries. It does not make the folder:
// the secret belongs only in one that closeFolder has made.
async function writeEndpoint(folder, endpoint) {
  const file = path.join(folder, ENDPOINT_FILE);
  const temp = file + "." + randomBytes(4).toString("hex") + ".tmp";
  try {
    await fs.promises.writeFile(temp, JSON.stringify({ pipe: endpoint.pipe, secret: endpoint.secret }));
    for (let tries = 0; ; tries++) {
      try { return await fs.promises.rename(temp, file); }
      catch (error) {
        if (tries >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  } catch (error) {
    await fs.promises.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

// Removes only the endpoint this run wrote: after an update the new app may already have put its
// own there. Sync, because it runs while the app quits.
function removeEndpoint(folder, endpoint) {
  const file = path.join(folder, ENDPOINT_FILE);
  try {
    if (JSON.parse(fs.readFileSync(file, "utf8")).pipe !== endpoint.pipe) return false;
    fs.rmSync(file, { force: true, maxRetries: 5, retryDelay: 20 });
    return true;
  } catch { return false; }
}

module.exports = {
  VERSIONS, MAX_FRAME, MAX_HANDSHAKE_FRAME, HANDSHAKE_MS, MAX_CONNECTIONS, MAX_SILENT, ENDPOINT_FILE,
  encodeFrame, createFrameReader, proof, createHandshake, attach, createPipeServer,
  createEndpoint, closeFolder, writeEndpoint, removeEndpoint,
};
