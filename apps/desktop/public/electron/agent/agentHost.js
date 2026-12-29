// Main's side of the connection between AI apps and Thread (#117): the helper file and its folder, the
// pipe, how much may wait and what an AI app is told when nothing can be read or changed. What a
// connection may see and do is decided by AgentVault (agentVault.js) with the rules of
// packages/e2ee/src/agent; the window, the user's checks and the requests are agentService.js. The
// format of the pipe is pipeProtocol.js.
//
// One call: its input first (the same words for everybody), then whether the vault is open, then the
// connection, then the read or the change.
//   - The pipe stays open while Thread is locked, signed out or on another account, and says so.
//   - Reads take turns between the connections, one at a time, and after each the app has the main
//     process to itself for as long as the read took. Changes of one connection run one after another;
//     AgentVault puts those of all connections behind the user's own.
//   - A call that lacks a right, and a request for the secret categories, first wait for the user
//     (agentAsk.js), beside the queue: what the connection may do goes on meanwhile.
//   - One connection may have MAX_WAITING calls waiting or running; more are told to try again. A pipe
//     that says more than MAX_SAID in ten seconds is cut. So whoever floods it slows down only itself.
// Nothing that was asked, answered or thrown is ever logged.
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const pipeProtocol = require("./pipeProtocol");
require("../e2ee/platform");
const { check, missing, refusal, limits } = require("@thread/e2ee/src/agent");
const { PLACE } = require("@thread/e2ee/src/agent/errors");
const { timeText } = require("@thread/e2ee/src/agent/dates");

const HELPER = "thread-mcp.exe";
const PROBLEMS = new Set(["AGENT_FOLDER_OPEN", "AGENT_HELPER_MISSING", "AGENT_PIPE_FAILED"]);
const MAX_WAITING = 16;
// How long a change may stand behind others of its connection. AgentVault adds its own 20 s for the
// vault; the helper gives up after 45 s and AI apps after 60 s.
const WAIT_MS = 20000;
// The longest pause after a read, and how long "switch off" waits for the last answers to go out.
const MAX_PAUSE_MS = 100, LAST_ANSWERS_MS = 1000;
// A script of an AI app may well read hundreds of tasks one by one; nothing asks this often.
const MAX_SAID = 2000, SAID_MS = 10000;
// A helper that lost its pipe asks again within a few seconds. One that was ended never does, and
// then what still waits for it must not happen any more.
const GONE_MS = 10000;
// Calls whose outcome is remembered per connection, for "check" (pipeProtocol.js).
const REMEMBERED = 1000;

// What an AI app is told, in the style of packages/e2ee/src/agent/errors.js. None of it says anything
// about tasks, categories or other connections.
const SAY = {
  locked: "Thread is locked. Nothing was changed. Ask the user to unlock Thread, then try again.",
  signed_out: "No account is signed in to Thread. Nothing was changed. Ask the user to sign in to Thread, then try again.",
  unknown_connection: `Thread does not know this connection. The user cut it, or it belongs to another account. Nothing was changed. The user can make a new one in ${PLACE}. The old registration of Thread has to be removed from this AI app before the new command is used.`,
  busy: "Thread is busy. Nothing was changed. Try again in a moment.",
  read_only_device: "This PC may only look at the tasks in Thread, not change them. Nothing was changed.",
  turned_off: `The user turned MCP off in Thread. Nothing was changed. They can turn it on again in ${PLACE}.`,
  closing: "Thread is closing. Nothing was changed. Ask the user to open Thread again, then try again.",
  cancelled: "This call was taken back before it started. Nothing was changed.",
  repeated_call: "Thread has already dealt with this call and does not run it again. Read the tasks again before you send a new one.",
  // The user was asked (agentAsk.js). None of these is said of the secret categories.
  refused_by_user: "The user said no. Nothing was changed. Do not ask again unless the user tells you to.",
  closed_by_user: "The user closed the question without an answer. Nothing was changed. Do not ask again unless the user tells you to.",
  not_allowed_yet: "The user has not answered yet. Nothing was changed. Thread's window at the bottom right of the screen still asks them. Tell them to allow it there and to tell you then; after that send the same call again.",
  refused_often: `The user said no several times just now, so Thread does not ask again for some minutes. Nothing was changed. They can turn this on for the connection in ${PLACE}.`,
  asking_already: "Thread is already asking the user about other calls of this connection. Nothing was changed. Try again when they have answered.",
  too_long: "The answer is too long to send. Ask for less at a time: a lower limit, a narrower filter or a single task.",
};
const say = (error, message = SAY[error]) => ({ error: true, data: { error, message } });
const applied = (change, why) => `This was applied (change_id ${change}), but ${why}. Read the tasks again to see it. Do not repeat the change.`;

const problemOf = (error, otherwise) => (PROBLEMS.has(error?.message) ? error.message : otherwise);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });
// For how long something waited: the PC's clock can be set while it does.
const elapsed = () => performance.now();

class AgentHost {
  // folder: where the helper and the endpoint go; source: the app's own copy of the helper.
  // vault: AgentVault. whyClosed(): Promise of "locked" or "signed_out", asked when the vault is not open.
  // events, all of them optional:
  //   used()                          a connection was used, or named its AI app for the first time
  //   changed({ change, undone })     an AI app changed something, or took that change back
  //   limited(until)                  a connection reached a limit that lasts until then (ms)
  //   full()                          a change found no room for its record
  // asks: AgentAsk, or null when nobody can be asked: then a missing right is only told.
  constructor({ folder, source, vault, whyClosed, events = {}, asks = null, wire = pipeProtocol, now = Date.now, wait = WAIT_MS, gone = GONE_MS }) {
    Object.assign(this, { folder, source, vault, whyClosed, events, asks, wire, now, wait, gone });
    this.helper = path.join(folder, HELPER);
    this.problem = null; // why it does not run although it should
    this.wanted = false;
    this.run = null; // { endpoint, server } while helpers can come in
    this.turn = Promise.resolve();
    this.lanes = new Map(); // connection id -> what waits and what was answered (laneOf)
    this.readers = []; // lanes with a waiting read, in the order of their turns
    this.reading = false;
    this.said = new WeakMap(); // session -> { since, count }
  }

  /* ------------------------------ On and off ------------------------------ */
  // The switch and the app start. Resolves when helpers can come in or this.problem says why not;
  // never rejects. Starts wait for each other, so on, off and on again ends as pressed last.
  start() {
    this.wanted = true;
    return this.turn = this.turn.then(() => this.begin());
  }
  async begin() {
    if (!this.wanted || this.run) return;
    const run = { endpoint: this.wire.createEndpoint(), server: null };
    try {
      await this.placeHelper();
      if (!this.wanted) return;
      run.server = this.wire.createPipeServer({ endpoint: run.endpoint, handlers: this.handlers(run) });
      await run.server.listen();
      if (!this.wanted) return void run.server.close();
      // From here on stop() and quit() know this run. The file comes last: who finds it finds the pipe.
      this.run = run;
      await this.wire.writeEndpoint(this.folder, run.endpoint);
      if (this.run === run) this.problem = null;
      else this.wire.removeEndpoint(this.folder, run.endpoint);
    } catch (error) {
      if (this.run === run) this.run = null;
      void run.server?.close();
      this.wire.removeEndpoint(this.folder, run.endpoint);
      this.problem = this.wanted ? problemOf(error, "AGENT_PIPE_FAILED") : null;
    }
  }
  // The switch goes off. What has not started is refused, then the pipes close. Everything that
  // matters happens before the first await; the rest lets the last answers go out.
  async stop() {
    const run = this.letGo("turned_off");
    if (!run) return;
    await Promise.race([Promise.allSettled([...this.lanes.values()].flatMap((lane) => [...lane.jobs.values()].map((job) => job.done))), sleep(LAST_ANSWERS_MS)]);
    void run.server.close();
  }
  // The app ends: the same in one go, because nothing runs after it.
  quit() { void this.letGo("closing")?.server.close(); }
  letGo(code) {
    this.wanted = false;
    this.problem = null;
    const run = this.run;
    this.run = null;
    this.refuseWaiting(code);
    if (run) this.wire.removeEndpoint(this.folder, run.endpoint);
    return run;
  }

  // Closes the folder to other accounts, then puts the helper there if its bytes are not the app's
  // own: another version, or somebody changed it before the folder was closed.
  async placeHelper() {
    let bytes;
    try { bytes = await fs.promises.readFile(this.source); } catch { throw Error("AGENT_HELPER_MISSING"); }
    await this.wire.closeFolder(this.source, this.folder);
    const there = await fs.promises.readFile(this.helper).catch(() => null);
    if (there?.equals(bytes)) return;
    const name = `${this.helper}.${randomBytes(4).toString("hex")}`, fresh = name + ".new", old = name + ".old";
    let moved = false;
    try {
      await fs.promises.writeFile(fresh, bytes);
      for (let tries = 0; ; tries++) {
        try { await fs.promises.rename(fresh, this.helper); break; }
        catch (error) {
          if (tries >= 40) throw error; // a virus scanner looks at a new program first
          // Windows does not replace a program that runs, but it can be renamed; the AI app keeps
          // using it until it starts the next one. closeFolder removes the old ones at a later start.
          if (!moved) moved = await fs.promises.rename(this.helper, old).then(() => true, () => false);
          await sleep(50);
        }
      }
    } catch {
      await fs.promises.rm(fresh, { force: true }).catch(() => {});
      // Rather the old one than none: the AI app's settings name this file.
      if (moved) await fs.promises.rename(old, this.helper).catch(() => {});
      throw Error("AGENT_HELPER_MISSING");
    }
    if (moved) await fs.promises.rm(old, { force: true }).catch(() => {});
  }

  /* ------------------------------ What the app does meanwhile ------------------------------ */
  // Thread was locked, the account left or the switch went off: nothing that waits may start.
  refuseWaiting(code) { for (const lane of this.lanes.values()) for (const job of [...lane.jobs.values()]) this.takeBack(lane, job, code); }
  // The user cut a connection. Its helpers may stay: they are told so from now on.
  forget(id) {
    const lane = this.lanes.get(id);
    if (!lane) return;
    for (const job of [...lane.jobs.values()]) this.takeBack(lane, job, "unknown_connection");
    this.lanes.delete(id);
  }
  // Until when a connection's limit lasts (ms), or null.
  limitedUntil(id) {
    const until = this.lanes.get(id)?.until ?? 0;
    return until > this.now() ? until : null;
  }

  /* ------------------------------ The pipe ------------------------------ */
  handlers(run) {
    return {
      // The helper comes in as soon as its AI app starts it, before any call: the window waits for this.
      open: (session) => { try { this.connectionOf(session); } catch { /* the first call says why */ } },
      call: (session, call) => { this.listen(session); return this.call(run, session, call); },
      cancel: (session, id) => {
        this.listen(session);
        const lane = this.lanes.get(session.connection), job = lane?.jobs.get(id);
        if (job) this.takeBack(lane, job, "cancelled"); // else it is answered already
      },
      check: (session, id) => { this.listen(session); this.check(session, id); },
      close: (session) => {
        const lane = this.lanes.get(session.connection);
        if (lane) setTimeout(() => {
          for (const job of [...lane.jobs.values()]) if (job.session === session && !job.watchers.size) this.takeBack(lane, job, "cancelled");
        }, this.gone).unref?.();
      },
    };
  }
  // Throws, and so ends the pipe, when it is told far more than anybody asks for.
  listen(session) {
    const now = elapsed();
    let said = this.said.get(session);
    if (!said || now - said.since > SAID_MS) this.said.set(session, said = { since: now, count: 0 });
    if (++said.count > MAX_SAID) throw Error("TOO_MUCH_SAID");
  }
  // The connection of a pipe, or null when this account has none like it. Throws VAULT_LOCKED.
  connectionOf(session) {
    const { name, version } = session.client;
    const row = this.vault.touch(session.connection, { now: this.now(), ...(name ? { client: { name, version } } : {}) });
    if (!row) return null;
    const lane = this.laneOf(row.id), seen = JSON.stringify([row.lastUsedAt, row.client]);
    if (lane.seen !== seen) { lane.seen = seen; this.events.used?.(); }
    return row;
  }
  // Only for connections the vault knows, so made-up ids leave nothing behind.
  laneOf(id) {
    let lane = this.lanes.get(id);
    if (!lane) this.lanes.set(id, lane = {
      id, seen: null,
      jobs: new Map(), // call id -> job, waiting or running
      reads: [], changes: [], changing: false,
      times: {}, until: 0, // limits.js; in memory only
      settled: new Map(), // call id -> change id, or null: main promised that it is not applied
    });
    return lane;
  }

  // A promise that ends with the answer; a rejection ends the pipe (pipeProtocol.js attach). There is
  // no await before the call is in its lane, so a "cancel" right behind it finds it.
  // chat: the AI app can ask the user itself. asked: the answer it brings (agentAsk.js right).
  call(run, session, { id, tool, args, chat, asked }) {
    const answer = (message) => this.send(session, { t: "result", id, ...message });
    let input, row;
    // First of all, because it costs nothing: a full lane is not looked at any closer.
    if (this.lanes.get(session.connection)?.jobs.size >= MAX_WAITING) return answer(say("busy"));
    try { input = check(tool, args); } catch (error) { return answer({ error: true, data: refusal(error) }); }
    if (this.run !== run) return answer(say("turned_off"));
    try { row = this.connectionOf(session); } catch (error) { return this.refusalOf(error).then(answer); }
    if (!row) return answer(say("unknown_connection"));
    const lane = this.laneOf(row.id);
    if (lane.jobs.has(id) || lane.settled.has(id)) return answer(say("repeated_call"));
    const lacks = missing(tool, row), secret = tool === "request_secret_access";
    const no = asked && !secret && this.asks?.saidNo({ row, tool, input, lacks, asked });
    if (no) return answer(say(no));
    const job = { id, tool, input, row, session, at: elapsed(), stop: new AbortController(), why: null, waits: true, watchers: new Set() };
    job.done = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    lane.jobs.set(id, job);
    if (secret && !lacks.length) void this.askSecret(lane, job);
    // A connection that may not read has no use for a secret category; it is told what it lacks.
    else if (lacks.length && !secret && this.asks) void this.askRight(lane, job, lacks, { chat, asked });
    else this.queue(lane, job);
    return job.done;
  }
  queue(lane, job) {
    const { changes, deletions } = limits.cost(job.tool, job.input);
    if (changes + deletions) {
      lane.changes.push(job);
      void this.runChanges(lane);
    } else {
      lane.reads.push(job);
      if (lane.reads.length === 1) this.readers.push(lane);
      this.nextRead();
    }
  }

  // Only what would work is asked: a wrong id, a full record or a reached limit is answered at once.
  async askRight(lane, job, lacks, said) {
    let answer;
    try {
      const { until } = limits.take(lane.times, job.tool, job.input, this.now());
      if (until) return this.end(lane, job, this.limited(lane, until));
      const what = this.vault.preview(lane.id, job.tool, job.input, lacks, this.now());
      answer = await this.asks.right({ row: job.row, tool: job.tool, input: job.input, lacks, what, ...said, signal: job.stop.signal });
    } catch (error) {
      if (error?.agent?.error === "history_full") this.events.full?.();
      return this.end(lane, job, await this.refusalOf(error, job));
    }
    if (!job.waits) return; // taken back meanwhile
    if (answer.ask) return this.end(lane, job, { ask: answer.ask });
    if (answer.code) return this.end(lane, job, say(answer.code));
    job.at = elapsed();
    job.allowed = answer;
    this.queue(lane, job);
  }
  async askSecret(lane, job) {
    try {
      await this.asks?.secret({ row: job.row, reason: job.input.reason ?? "", signal: job.stop.signal });
      if (!job.waits) return;
      job.waits = false;
      this.end(lane, job, { data: this.vault.read(lane.id, job.tool, job.input, this.now()).reply });
    } catch (error) { this.end(lane, job, await this.refusalOf(error, job)); }
  }

  nextRead() {
    if (this.reading) return;
    const lane = this.readers.shift();
    if (!lane) return;
    const job = lane.reads.shift(), begun = elapsed();
    if (lane.reads.length) this.readers.push(lane);
    this.reading = true;
    job.waits = false;
    this.runRead(lane, job);
    setTimeout(() => { this.reading = false; this.nextRead(); }, Math.min(MAX_PAUSE_MS, Math.ceil(elapsed() - begun)));
  }
  runRead(lane, job) {
    try {
      const { reply } = this.vault.read(lane.id, job.tool, job.input, this.now(), { pass: job.allowed?.pass() });
      job.allowed?.spent();
      this.end(lane, job, { data: reply });
    } catch (error) {
      if (error?.agent) job.allowed?.spent();
      this.refusalOf(error).then((answer) => this.end(lane, job, answer));
    }
  }

  async runChanges(lane) {
    if (lane.changing) return;
    lane.changing = true;
    for (let job; (job = lane.changes.shift());) {
      job.waits = false;
      try { await this.runChange(lane, job); } catch (error) { this.drop(lane, job, error); }
    }
    lane.changing = false;
  }
  async runChange(lane, job) {
    if (elapsed() - job.at >= this.wait) return this.end(lane, job, say("busy"));
    const now = this.now(), taken = limits.take(lane.times, job.tool, job.input, now);
    if (taken.until) return this.end(lane, job, this.limited(lane, taken.until));
    let done;
    try { done = await this.vault.change(lane.id, job.tool, job.input, { request: job.id, now, signal: job.stop.signal, pass: job.allowed?.pass() }); }
    catch (error) {
      // Something may have failed after it was stored, and then "nothing was changed" would be wrong.
      const change = this.changeOf(lane.id, job.id);
      if (!change) {
        if (error?.agent?.error === "history_full") this.events.full?.();
        if (error?.agent) job.allowed?.spent();
        return this.end(lane, job, await this.refusalOf(error, job));
      }
      done = { reply: { change_id: change, message: applied(change, "Thread could not put the answer together") }, change };
    }
    // What the user allowed once is used up, also by a call the rules refuse. One that did not get its turn
    // may come again with it.
    job.allowed?.spent();
    if (done.change) {
      lane.times = taken.times;
      this.settle(lane, job.id, done.change);
      this.events.changed?.({ change: done.change, undone: job.tool === "undo_change" });
    }
    this.end(lane, job, { data: done.reply }, done.change);
  }

  limited(lane, until) {
    if (lane.until !== until) { lane.until = until; this.events.limited?.(until); }
    // Rounded up to the minute: a clock that shows this time is past it.
    return say("rate_limited", `This connection has changed as much as it may in ten minutes. Nothing was changed. It works again from ${timeText(until + 59999)} (local time). Tell the user, and do not try before then.`);
  }

  // What a failure is called. Only the rules' own refusals say more than a fixed sentence.
  async refusalOf(error, job) {
    switch (error?.message) {
      case "VAULT_LOCKED": case "VAULT_SESSION_CHANGED": return say(job?.why ?? await this.whyClosed());
      case "VAULT_BUSY": return say("busy");
      case "AGENT_CANCELLED": return say(job?.why ?? "cancelled");
      case "AGENT_NOT_FOUND": return say("unknown_connection");
      case "AGENT_READONLY": return say("read_only_device");
    }
    if (!error?.agent) console.error("AGENT_CALL_FAILED");
    return { error: true, data: refusal(error) };
  }

  /* ------------------------------ The end of a call ------------------------------ */
  // Nobody waits for it any more, or it may not run any more. One that waits here is answered at once;
  // one that AgentVault has is answered when it lets go, or with its result if it had already begun.
  takeBack(lane, job, code) {
    job.why ??= code;
    job.stop.abort();
    if (!job.waits) return;
    job.waits = false;
    lane.reads = lane.reads.filter((other) => other !== job);
    lane.changes = lane.changes.filter((other) => other !== job);
    if (!lane.reads.length) this.readers = this.readers.filter((other) => other !== lane);
    this.end(lane, job, say(job.why));
  }
  end(lane, job, answer, change = null) {
    if (!lane.jobs.delete(job.id)) return;
    const not = !!answer.error || !!answer.ask;
    try {
      if (not && job.watchers.size) this.settle(lane, job.id, null);
      this.send(job.session, { t: "result", id: job.id, ...answer }, change);
      for (const session of job.watchers) this.send(session, { t: "checked", id: job.id, ...(not ? { state: "not_applied" } : { state: "applied", ...answer }) }, change);
      job.resolve();
    } catch (error) { job.reject(error); }
  }
  drop(lane, job, error) { lane.jobs.delete(job.id); job.reject(error); }
  // An answer that does not fit into a frame was not sent at all, so a shorter one can go in its place.
  send(session, message, change = null) {
    try { session.send(message); }
    catch (error) {
      if (error?.code !== "FRAME_TOO_LARGE") throw error;
      const { t, id, state } = message;
      session.send({ t, id, ...(state ? { state } : {}), ...(change ? { text: applied(change, "the answer is too long to send") } : say("too_long")) });
    }
  }

  // After a lost answer the helper asks on a new pipe what became of its call.
  check(session, id) {
    const lane = this.lanes.get(session.connection), job = lane?.jobs.get(id);
    if (job) return void job.watchers.add(session);
    const answer = (state, change) => this.send(session, { t: "checked", id, state, ...(change ? { text: applied(change, "the answer was lost when the connection broke") } : {}) });
    let change, row;
    try { change = this.vault.applied(session.connection, id); row = this.vault.connection(session.connection); }
    catch { return answer("unknown"); }
    // The records can be cleared by the user a moment after the change.
    change ??= lane?.settled.get(id) ?? null;
    if (change) return answer("applied", change);
    // A cut connection, or one of an account that is not the open one: its changes are out of sight.
    if (!row) return answer("unknown");
    this.settle(this.laneOf(row.id), id, null);
    answer("not_applied");
  }
  changeOf(connection, id) { try { return this.vault.applied(connection, id); } catch { return null; } }
  settle(lane, id, change) {
    lane.settled.set(id, change);
    if (lane.settled.size > REMEMBERED) lane.settled.delete(lane.settled.keys().next().value);
  }
}

module.exports = { AgentHost, HELPER, MAX_WAITING, MAX_SAID, REMEMBERED };
