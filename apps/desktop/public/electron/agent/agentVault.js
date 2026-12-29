// What the vault keeps for the AI apps connected from outside (#117): the connections the user made,
// what each of them changed and read, and the secret categories it was allowed. The rules are in
// @thread/e2ee/src/agent (index.js); this class gives them the rows of the open vault and stores what
// they answer. Main process only, for agentService.js and agentHost.js.
//
// Everything is in the bucket "agent" of the vault's store: never in a backup, never synced, gone
// with the vault. Row ids:
//   connection/<id>                 a connection, as connections() gives it
//   change/<number>[/<part>]        the record of a change (the rules' toRows)
//   read/<YYYY-MM-DD>/<connection>  what a connection read on that day, local time:
//                                   { at, by: { id, name }, tasks: [[id, MEMO | SECRET]], rest }
//   grant/<ms>-<random>             { at, by: { id, name }, categories: [id] }
//
// Only the `reply` of read() and change() is for the AI app. The rest is for the user's own lists.
// Errors carry a code, never content, and nothing is logged. Without an open vault of the signed-in
// account every method throws VAULT_LOCKED.
//
// A connection is read, changed and stored again in one turn: whoever waits for something in between
// (a user check) must read it anew, or a grant that fell away meanwhile would come back.
const { createHash, randomBytes } = require("node:crypto");
require("../e2ee/platform");
const agent = require("@thread/e2ee/src/agent");
const { indexRows, isSecret } = require("@thread/e2ee/src/agent/view");
const { Names } = require("@thread/e2ee/src/agent/undo");
const { dateText, addDays } = require("@thread/e2ee/src/agent/dates");
const { oneLine, cut } = require("@thread/e2ee/src/agent/text");

const BUCKET = "agent";
const CONNECTION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{21}$/;
const APPS = ["claude", "codex", "desktop", "other"];
const MAX_CONNECTIONS = 20;
const NAME = 40;
const CLIENT_TEXT = 100;
const MINUTE = 60000;
// The marks of a task in a read record, and how many tasks one holds: a value may have 1 MiB.
const MEMO = 1;
const SECRET = 2;
const READ_TASKS = 8000;
// Decoded records are kept up to this much (their own count of bytes) while the vault is open. In
// more than that, texts longer than LONG characters give way to a digest (historyToShow).
const KEPT_BYTES = 16 * 1024 * 1024;
const LONG = 64;
// The most items of one entry the window gets, as in activity().
const SHOWN = 100;
// Why undo() leaves a change alone and goes on with the others.
const SKIPPED = ["CHANGE_NOT_FOUND", "CHANGE_UNDONE", "CHANGE_LOCKED", "CHANGE_FINISHED"];

const connectionKey = (id) => "connection/" + id;
const plain = (value) => !!value && typeof value === "object" && !Array.isArray(value);

/* ---------------- One open store ---------------- */

// What is remembered while a store is open:
//   heads      Map of row id -> the head of a record. Most calls need only these, not the parts
//   headsAt    the write counter of the bucket they are from
//   parts      Map of change id -> { parts, bytes }, read for an undo or the activity list. They never
//              change. short: they hold digests. Without room for all the map stays empty
//   writtenAt  the counters of the rows checkWritten() has seen, checkedAt keepGrants()
//   mine       this device's own counter as checkWritten() saw it
//   fell       a grant fell away since keepGrants() was last asked
//   full       connection id -> the bytes it had when a change found no room
//   approved   whether this device was approved to write (mayWrite)
const openStores = new WeakMap();

function stateOf(store) {
  let state = openStores.get(store);
  if (!state) {
    state = { heads: null, headsAt: 0, parts: new Map(), short: false, writtenAt: null, mine: null, checkedAt: null, fell: false, full: new Map(), approved: null };
    openStores.set(store, state);
    store.watch({ committed: () => checkWritten(store, state), closed: () => openStores.delete(store) });
  }
  return state;
}

// The rows under a prefix, in key order. Small pages: one value may have 1 MiB.
function rowsUnder(store, prefix, page = 64) {
  const rows = [];
  for (let after = prefix; ; ) {
    const found = store.entries(BUCKET, after, page);
    for (const row of found) {
      if (!row.id.startsWith(prefix)) return rows;
      rows.push(row);
    }
    if (found.length < page) return rows;
    after = found[found.length - 1].id;
  }
}

const connectionsIn = (store) => rowsUnder(store, "connection/", MAX_CONNECTIONS + 1).map((row) => row.value);
const putConnectionRow = (store, row) => { store.put(BUCKET, connectionKey(row.id), row); return row; };

/* ---------------- Records of changes ---------------- */

const HEAD = /^change\/\d+$/;

// The heads as the rules take a history, oldest first. Only heads written since are read again.
function headsIn(store, state) {
  const at = store.revision(BUCKET);
  if (state.heads && at !== state.headsAt) {
    const ids = store.changedSince(BUCKET, state.headsAt);
    if (!ids) state.heads = null;
    else for (const id of ids) if (HEAD.test(id)) {
      const value = store.get(BUCKET, id);
      if (value) state.heads.set(id, value);
      else state.heads.delete(id);
    }
  }
  if (!state.heads) {
    state.heads = new Map();
    // "~" sorts after every part of a record, so each read jumps to the next head.
    for (let after = "change/"; ; ) {
      const [row] = store.entries(BUCKET, after, 1);
      if (!row || !HEAD.test(row.id)) break;
      state.heads.set(row.id, row.value);
      after = row.id + "/~";
    }
  }
  state.headsAt = at;
  return agent.fromRows([...state.heads].map(([id, value]) => ({ id, value })));
}
const small = (heads) => heads.reduce((n, head) => n + head.bytes, 0) <= KEPT_BYTES;
// The same with their parts, for an undo.
function historyIn(store, state, heads = headsIn(store, state)) {
  if (small(heads)) return withParts(heads, state, false, (head) => ({ parts: partsOf(store, state, head), bytes: head.bytes }));
  return heads.map((head) => ({ ...head, parts: partsOf(store, state, head) }));
}
// For the activity list, which is asked for after every edit of the user while it shows, and for the
// list an AI app gets of its own changes. Both only compare texts, except titles: { history, rows }, of a large history with digests in both, so that it
// is not read again each time.
function historyToShow(store, state, rows) {
  const heads = headsIn(store, state);
  if (small(heads)) return { history: historyIn(store, state, heads), rows };
  const history = withParts(heads, state, true, (head) => {
    const parts = partsOf(store, state, head).map((part) => ({ ...part, rows: part.rows.map(shortened) }));
    return { parts, bytes: Buffer.byteLength(JSON.stringify(parts)) };
  });
  return { history, rows: new Map([...rows].map(([key, row]) => [key, shortRow(row)])) };
}
function withParts(heads, state, short, read) {
  const before = state.short === short ? state.parts : new Map();
  let bytes = 0;
  Object.assign(state, { short, parts: new Map() });
  const history = heads.map((head) => {
    const item = before.get(head.id) ?? read(head);
    if ((bytes += item.bytes) <= KEPT_BYTES) state.parts.set(head.id, item);
    return { ...head, parts: item.parts };
  });
  if (bytes > KEPT_BYTES) state.parts.clear();
  return history;
}
// Equal texts have equal digests, and an empty one stays empty: all the rules ask of them here.
function digested(value) {
  if (typeof value === "string") return value.length <= LONG ? value : "\0" + createHash("sha256").update(value).digest("base64url");
  if (Array.isArray(value)) return value.map(digested);
  return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, digested(item)])) : value;
}
const digestedFields = (fields) => Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, name === "title" ? value : digested(value)]));
// Only tasks have long texts besides their title.
function shortened(entry) {
  if (entry.type !== "task") return entry;
  return { ...entry, ...(entry.fields ? { fields: digestedFields(entry.fields) } : {}), ...(entry.cells ? { cells: digestedFields(entry.cells) } : {}) };
}
const shortRows = new WeakMap(); // row -> the same with digests; a row stays the same object until it changes
function shortRow(row) {
  if (row.entityType !== "task" || !row.fields) return row;
  if (!shortRows.has(row)) shortRows.set(row, { ...row, fields: digestedFields(row.fields) });
  return shortRows.get(row);
}
function partsOf(store, state, change) {
  const key = agent.keyOf(change), head = state.heads.get(key), rows = [{ id: key, value: head }];
  while (rows.length <= head.parts) {
    const last = rows[rows.length - 1].id, found = store.entries(BUCKET, last === key ? key + "/" : last, Math.min(64, head.parts + 1 - rows.length));
    if (!found.length) break;
    rows.push(...found);
  }
  return agent.fromRows(rows)[0].parts;
}

// An undo writes only the head again: the parts of a record never change.
function putRecord(store, record, undone) {
  const rows = agent.toRows(record);
  for (const { id, value } of undone ? rows.slice(0, 1) : rows) store.put(BUCKET, id, value);
}
// `request` of the call that took it back, so that applied() finds that call too.
const undoneBy = (record, request) => (request ? { ...record, undone: { ...record.undone, request } } : record);

// Undoes `ids` for the user, the newest first, each on what the one before it left. Returns
// { rows, records, skipped }, without rows when there is nothing to store.
function takeBack(ids, { rows: before, history, reveal, now }) {
  const records = [], skipped = [], number = new Map(history.map((change) => [change.id, change.seq]));
  let rows = before, revealed = 0;
  for (const id of [...new Set(ids)].sort((a, b) => (number.get(b) ?? 0) - (number.get(a) ?? 0))) {
    const take = (open) => agent.undo(id, { rows, connection: null, history, now, reveal: open });
    let done;
    try {
      try { done = take(reveal); }
      // Go on, to count what all of them together would show.
      catch (error) { if (error.message !== "CHANGE_REVEALS") throw error; revealed += error.count; done = take(true); }
    } catch (error) {
      if (!SKIPPED.includes(error.message)) throw error;
      skipped.push({ id, code: error.message, ...(error.first ? { first: error.first } : {}) });
      continue;
    }
    const record = undoneBy(done.record, history.find((change) => change.id === id).undone?.request);
    rows = done.rows;
    history = history.map((change) => (change.id === id ? record : change));
    records.push(record);
  }
  if (revealed) throw Object.assign(Error("CHANGE_REVEALS"), { count: revealed });
  if (!records.length) return { records, skipped };
  // What one of them brought back and an older one took away again was never there for anybody.
  const there = (row) => row.operation !== "delete" && (row.entityType !== "taskCategory" || row.fields.present);
  return { rows: new Map([...rows].filter(([key, row]) => before.has(key) || there(row))), records, skipped };
}

/* ---------------- Grants ---------------- */

const rowMap = (adapter) => new Map([...adapter.objects()].map(([key, item]) => [key, item.row]));
// Categories another device has made secret while an edit of them waits here: until that is sent the
// rows show them as this device left them. For the AI apps they are secret at once. The price: one
// made normal here opens to them only when that has been sent.
function lateSecrets(adapter) {
  const late = new Map();
  for (const [key, { object, row }] of adapter.objects()) {
    if (row.entityType !== "category" || !object?.pending || isSecret(row)) continue;
    if (isSecret(adapter.replica.store.get("confirmed", object.objectId)?.fields?.[0]?.value)) late.set(key, { ...row, fields: { ...row.fields, secret: true } });
  }
  return late;
}

function dropGrants(store, state, keep) {
  for (const row of connectionsIn(store)) {
    const grants = keep(row.grants);
    if (grants.length === row.grants.length) continue;
    putConnectionRow(store, { ...row, grants });
    state.fell = true;
  }
}
const anyGrant = (store) => connectionsIn(store).some((row) => row.grants.length);

function checkAll(store, state, adapter) {
  const at = store.revision("visible");
  if (at === state.checkedAt) return;
  if (anyGrant(store)) {
    const rows = rowMap(adapter);
    dropGrants(store, state, (grants) => agent.keepGrants(grants, rows));
  }
  state.checkedAt = at;
}

// After every commit. A sync can bring a category as a normal one and then as a secret one again,
// each in its own transaction, before anybody looks at the rows; it must be allowed again then.
// While an edit of it waits here the visible row does not follow, so the rows as they come from the
// server are looked at too. Not in the commits that confirm this device's own edits: those were seen
// when they were made, and the user may have allowed the category since.
// A category made secret and allowed here that is still normal on the server loses its grant to any
// other edit of it from elsewhere, such as a new name. That is the safe side: the user allows it again.
function checkWritten(store, state) {
  const buckets = ["visible", "confirmed"], at = buckets.map((bucket) => store.revision(bucket)), since = state.writtenAt;
  if (since && at.every((n, i) => n === since[i])) return;
  // First, because looking at the rows is a transaction itself.
  state.writtenAt = at;
  const meta = store.get("confirmed", "$sync-state"), mine = meta?.deviceCounters.find((device) => device.deviceId === meta.scope.deviceId)?.counter ?? "0";
  const own = state.mine !== null && mine !== state.mine;
  state.mine = mine;
  if (!anyGrant(store)) return;
  const ids = since && buckets.map((bucket, i) => store.changedSince(bucket, since[i]));
  if (!ids?.every(Boolean)) return checkAll(store, state, adapterOf(store));
  const normal = new Set();
  buckets.forEach((bucket, i) => {
    if (bucket === "confirmed" && own) return;
    for (const id of ids[i]) {
      const row = store.get(bucket, id)?.fields?.[0]?.value;
      if (row?.entityType === "category" && !isSecret(row)) normal.add(row.entityId);
    }
  });
  if (normal.size) dropGrants(store, state, (grants) => grants.filter((cid) => !normal.has(cid)));
}

function adapterOf(store) {
  const { EncryptedReplica } = require("../e2ee/replica"), { ApplicationAdapter } = require("../e2ee/applicationAdapter");
  return new ApplicationAdapter(new EncryptedReplica(store, store.get("confirmed", "$sync-state").scope, { initialize: false }));
}

// From the start of a sync on, whether or not anything of #117 was used in this run yet.
function watchGrants(store) {
  checkWritten(store, stateOf(store));
}

// The connection as it stands on these rows: what fell away is stored right here.
function connectionOn(store, state, id, rows) {
  const row = connectionIn(store, id);
  if (!row) throw Error("AGENT_NOT_FOUND");
  const grants = agent.keepGrants(row.grants, rows);
  if (grants.length === row.grants.length) return row;
  state.fell = true;
  return putConnectionRow(store, { ...row, grants });
}
// A change was refused because the records of this connection are full: the settings say so (full()).
const noteFull = (store, state, id, error) => { if (error?.agent?.error === "history_full") state.full.set(id, agent.bytesUsed(headsIn(store, state), id)); };
// The connection with rights the user gave it for one call. One that may not read has seen no secret
// category, whatever it was allowed when it could.
const allowed = (row, pass) => (pass?.length ? { ...row, ...Object.fromEntries(pass.map((right) => [right, true])), ...(row.read ? {} : { grants: [] }) } : row);
const connectionIn = (store, id) => (typeof id === "string" && CONNECTION_ID.test(id) ? store.get(BUCKET, connectionKey(id)) : null);

/* ---------------- Reading ---------------- */

function secretAmong(rows, ids) {
  const wanted = new Set(ids), closed = new Set(), out = new Set();
  for (const row of rows.values()) if (row.entityType === "category" && isSecret(row)) closed.add(row.entityId);
  for (const row of rows.values())
    if (row.entityType === "taskCategory" && row.fields.present && closed.has(row.entityId) && wanted.has(row.parentId)) out.add(row.parentId);
  return out;
}

// The day's record of what a connection was shown: ids and marks, no titles.
function noteRead(store, connection, seen, rows, now) {
  const key = `read/${dateText(now)}/${connection.id}`, old = store.get(BUCKET, key);
  const tasks = new Map(old?.tasks), memos = new Set(seen.memos);
  const secret = connection.grants.length ? secretAmong(rows, seen.tasks) : new Set();
  let rest = old?.rest ?? 0, news = !old;
  for (const id of seen.tasks) {
    const had = tasks.get(id), mark = (had ?? 0) | (memos.has(id) ? MEMO : 0) | (secret.has(id) ? SECRET : 0);
    if (mark === had) continue;
    news = true;
    if (had === undefined && tasks.size >= READ_TASKS) rest++; // counted, maybe more than once
    else tasks.set(id, mark);
  }
  // The same list again and again is one line of the activity; only its time moves on.
  if (!news && Math.abs(now - old.at) < MINUTE) return;
  store.put(BUCKET, key, { at: now, by: { id: connection.id, name: connection.name }, tasks: [...tasks], rest });
}

/* ---------------- The activity list ---------------- */

// name(by): the connection as it is called today, or as the record has it when it was cut.
function readEntry({ id, value }, { index, names, name, secretOpen }) {
  const items = value.tasks.slice(0, SHOWN).map(([tid, mark]) => {
    const now = names.now(tid), task = index.tasks.get(now), memo = !!(mark & MEMO);
    const secret = !!(mark & SECRET) || (!!task && index.categoriesOf(now).some(isSecret));
    if (secret && !secretOpen) return { id: now, title: null, memo, hidden: true };
    return { id: now, title: (task && oneLine(task.fields.title)) || null, memo, ...(secret ? { secret: true } : {}), ...(task ? {} : { gone: true }) };
  });
  const marked = (bit) => value.tasks.filter(([, mark]) => mark & bit).length, count = value.tasks.length + value.rest;
  return { kind: "read", id, at: value.at, by: name(value.by), count, memos: marked(MEMO), secrets: marked(SECRET), items, more: count - items.length };
}
// The categories were secret when they were allowed, so their names show only while the lock is open.
function grantEntry({ id, value }, { index, names, name, secretOpen }) {
  const categories = value.categories.slice(0, SHOWN).map((cid) => {
    const now = names.now(cid), row = index.categories.get(now);
    if (!secretOpen) return { id: now, title: null, hidden: true };
    return { id: now, title: (row && oneLine(row.fields.title)) || null, ...(row ? {} : { gone: true }) };
  });
  return { kind: "grant", id, at: value.at, by: name(value.by), count: value.categories.length, categories };
}
// The first days still kept, as the keys of the read and grant rows have them.
function keptSince(now) {
  return { read: "read/" + dateText(addDays(now, -agent.KEEP_DAYS)), grant: "grant/" + String(Math.max(0, now - agent.KEEP_DAYS * 86400000 + 1)).padStart(13, "0") };
}

function activityIn(store, state, today, { ids, limit, changesOnly = false, secretOpen, now }) {
  const { history, rows } = historyToShow(store, state, today), since = keptSince(now), called = new Map(connectionsIn(store).map((row) => [row.id, row.name]));
  const name = (by) => by && { id: by.id, name: called.get(by.id) ?? by.name };
  const changes = agent.activity(history, rows, { now, secretOpen }).filter((change) => !ids || ids.includes(change.id)).map((change) => ({
    kind: "change", ...change, by: name(change.by), ...(change.undone ? { undone: { ...change.undone, by: name(change.undone.by) } } : {}),
  }));
  const kept = (kind) => (ids ? [] : rowsUnder(store, kind + "/").filter((row) => row.id >= since[kind]));
  // Before the cut, or a page could be all reading and look empty.
  const reads = kept("read"), hidden = changesOnly ? reads.length : 0;
  const others = [...(hidden ? [] : reads), ...kept("grant")].sort((a, b) => b.value.at - a.value.at), all = [];
  // Changes stay in the order they were made, even when the clock was set back in between.
  for (const change of changes) {
    while (others.length && others[0].value.at >= change.at) all.push(others.shift());
    all.push(change);
  }
  all.push(...others);
  const book = { index: indexRows(rows), names: new Names(history), name, secretOpen };
  const items = all.slice(0, limit).map((item) => (item.kind ? item : item.id.startsWith("read/") ? readEntry(item, book) : grantEntry(item, book)));
  // Before the cut: how many changes clear() would leave without an undo.
  const undoable = changes.filter((change) => change.state === "open" || change.state === "locked").length;
  return { items, more: Math.max(0, all.length - limit), ...(ids ? {} : { undoable }), ...(changesOnly ? { hidden } : {}) };
}

/* ---------------- Input ---------------- */

const invalid = () => Error("INVALID_AGENT_INPUT");
const time = (value) => Number.isSafeInteger(value) && value >= 0;

// What an AI app calls itself: its own words, so plain, short and one line.
function clientOf(value) {
  if (!plain(value)) return null;
  const text = (part) => cut(oneLine(typeof part === "string" ? part : ""), CLIENT_TEXT);
  return { name: text(value.name), version: text(value.version) };
}
// A connection with exactly the fields of the contract, each checked.
function connectionOf(row) {
  if (!plain(row) || typeof row.id !== "string" || !CONNECTION_ID.test(row.id) || typeof row.name !== "string" || !APPS.includes(row.app)) throw invalid();
  const name = oneLine(row.name);
  if (!name || name.length > NAME) throw invalid();
  for (const key of ["read", "write", "delete", "ask"]) if (typeof row[key] !== "boolean") throw invalid();
  if ((!row.read && !row.write) || (row.delete && !row.read)) throw invalid();
  if (!Array.isArray(row.grants) || row.grants.some((cid) => typeof cid !== "string" || !cid || cid.length > 256)) throw invalid();
  if (!time(row.createdAt) || (row.lastUsedAt !== null && !time(row.lastUsedAt)) || (row.client !== null && !plain(row.client))) throw invalid();
  return {
    id: row.id, name, app: row.app, read: row.read, write: row.write, delete: row.delete, grants: [...new Set(row.grants)], ask: row.ask,
    createdAt: row.createdAt, lastUsedAt: row.lastUsedAt, client: clientOf(row.client),
  };
}

// Whether this device may change anything at all. While a sync session is open the signed list of
// devices says it (a removed device is not on it). Offline and right after the start there is no
// list yet, but the store has the request this device was approved with, and later lists keep every
// device as it was approved. The first device of an account always writes.
function mayWrite(entry, store, state) {
  const engine = entry.sync?.engine;
  if (engine) return engine.history.current.devices.get(engine.deviceId)?.role === "write";
  if (state.approved === null) {
    const paired = store.get("recovery", "$paired-device"), pairing = paired && store.get("recovery", "$pair-recipient-" + paired.requestId);
    state.approved = (pairing?.request.body.device.role ?? "write") === "write";
    // Both rows hold keys.
    for (const device of [paired?.device, pairing?.device]) for (const pair of [device?.signing, device?.encryption]) pair?.privateKey.fill(0);
    for (const item of paired?.keyring?.keys ?? []) item.key.fill(0);
  }
  return state.approved;
}

class AgentVault {
  // workspace: the VaultWorkspaceService.
  constructor(workspace) {
    this.workspace = workspace;
  }

  #entry() {
    const { workspace } = this, entry = workspace.active;
    if (!entry?.unlocked || !entry.applicationActive || entry.uid !== workspace.runtime().getAccount()) throw Error("VAULT_LOCKED");
    return entry;
  }
  // work(store, state, adapter) on the open vault.
  #use(work) {
    const entry = this.#entry();
    return require("../e2ee/applicationRouting").withAdapter(this.workspace, entry, (adapter, store) => work(store, stateOf(store), adapter));
  }

  /* ---------------- Connections ---------------- */

  // Newest first.
  connections() {
    return this.#use((store) => connectionsIn(store).sort((a, b) => b.createdAt - a.createdAt));
  }
  connection(id) {
    return this.#use((store) => connectionIn(store, id));
  }
  // A new one or an old one changed. Only categories that are secret now keep their grant.
  putConnection(value) {
    const row = connectionOf(value);
    return this.#use((store, state, adapter) => {
      if (!connectionIn(store, row.id) && connectionsIn(store).length >= MAX_CONNECTIONS) throw Error("AGENT_TOO_MANY");
      return putConnectionRow(store, row.grants.length ? { ...row, grants: agent.keepGrants(row.grants, rowMap(adapter)) } : row);
    });
  }
  // What it did stays: the user can still take it back.
  removeConnection(id) {
    return this.#use((store) => {
      if (!connectionIn(store, id)) return false;
      store.delete(BUCKET, connectionKey(id));
      return true;
    });
  }
  // It was used, by the AI app that calls itself `client`. The time is kept to the minute.
  touch(id, { now, client } = {}) {
    return this.#use((store) => {
      const row = connectionIn(store, id);
      if (!row) return null;
      const next = client === undefined ? row.client : clientOf(client) ?? row.client;
      const same = next?.name === row.client?.name && next?.version === row.client?.version;
      if (same && row.lastUsedAt !== null && Math.abs(now - row.lastUsedAt) < MINUTE) return row;
      return putConnectionRow(store, { ...row, client: next, lastUsedAt: now });
    });
  }
  // Drops the grants of categories that are gone or not secret any more. True when one fell away
  // since the last call, here or before.
  keepGrants() {
    return this.#use((store, state, adapter) => {
      checkAll(store, state, adapter);
      const { fell } = state;
      state.fell = false;
      return fell;
    });
  }

  /* ---------------- Calls of an AI app ---------------- */

  // Rows, connection and rights in one turn; what was shown goes into the day's record before the
  // answer leaves. Throws the errors of the rules (refusal) or AGENT_NOT_FOUND. pass: rights the user gave
  // for this one call (agentAsk.js).
  read(id, tool, input, now, { pass } = {}) {
    return this.#use((store, state, adapter) => {
      const rows = new Map([...rowMap(adapter), ...lateSecrets(adapter)]), connection = allowed(connectionOn(store, state, id, rows), pass);
      const shown = tool === "list_changes" ? historyToShow(store, state, rows) : { rows };
      const { reply, seen } = agent.read(tool, input, { ...shown, connection, now });
      if (seen.tasks.length) noteRead(store, connection, seen, rows, now);
      return { reply };
    });
  }

  // Whether a call would work if it had the rights it lacks (pass), and what it is about (outline), for the
  // question to the user. Throws what the call itself would answer, but not to a connection that may not
  // read: it would learn what is there. The titles in the outline are for the user's eyes then.
  preview(id, tool, input, pass, now) {
    const entry = this.#entry();
    return this.#use((store, state, adapter) => {
      if (!agent.reads(tool) && !mayWrite(entry, store, state)) throw Error("AGENT_READONLY");
      const rows = new Map([...rowMap(adapter), ...lateSecrets(adapter)]), row = connectionOn(store, state, id, rows), connection = allowed(row, pass);
      if (agent.reads(tool) || pass.includes("read")) return agent.outline(tool, input, { rows, connection });
      const history = tool === "undo_change" ? historyIn(store, state) : headsIn(store, state);
      try { agent.change(tool, input, { rows, connection, history, accountId: store.scope().accountId, now }); }
      catch (error) { noteFull(store, state, id, error); throw error; }
      return agent.outline(tool, input, { rows, connection });
    });
  }

  // Resolves with { reply, change }: change is the id of the record, null when nothing changed.
  // Connection, rights, grants, rows and records are looked at only when its turn has come, in the
  // transaction that also queues the changed rows and stores the record.
  async change(id, tool, input, { request, now, signal, pass } = {}) {
    const entry = this.#entry();
    const { reply, change } = await require("../e2ee/applicationRouting").changeForAgent(this.workspace, entry, (adapter, store) => {
      const state = stateOf(store), undo = tool === "undo_change";
      if (!mayWrite(entry, store, state)) throw Error("AGENT_READONLY");
      const late = lateSecrets(adapter);
      const done = adapter.change((before) => {
        const rows = late.size ? new Map([...before, ...late]) : before;
        let result;
        // Nothing is written before the rules agree, but for grants that fell away. A refusal leaves
        // the transaction as an answer: thrown, it would bring those back, and make the store read
        // every row again.
        try {
          const connection = allowed(connectionOn(store, state, id, rows), pass), history = undo ? historyIn(store, state) : headsIn(store, state);
          result = agent.change(tool, input, { rows, connection, history, accountId: store.scope().accountId, now, request });
        } catch (error) {
          return { error };
        }
        if (!result.record) return { reply: result.reply };
        const record = undo ? undoneBy(result.record, request) : result.record;
        putRecord(store, record, undo);
        // Only for the rules: a row they left alone is stored as it was, and one that only got a rank (the
        // first new category ranks those of old versions) keeps its own mark, or the user's edit would be undone.
        for (const [key, row] of late) {
          const now = result.rows.get(key), was = before.get(key);
          result.rows.set(key, now === row ? was : { ...now, fields: { ...now.fields, secret: was.fields.secret } });
        }
        return { rows: result.rows, reply: result.reply, record };
      });
      noteFull(store, state, id, done.error);
      if (done.error) throw done.error;
      return { changed: !!done.record, reply: done.reply, change: done.record?.id ?? null };
    }, { signal });
    return { reply, change };
  }

  // The change a call with this number made or took back, for an answer that got lost.
  applied(id, request) {
    if (!request) return null;
    return this.#use((store, state) => headsIn(store, state).find((change) => change.by.id === id && (change.request === request || change.undone?.request === request))?.id ?? null);
  }

  /* ---------------- For the user ---------------- */

  // The undo button, for one change or several: newest first, all of them or none. It waits like any
  // other edit of the user. secretOpen: for the names in `changes`.
  async undo(ids, { reveal = false, now, secretOpen = false } = {}) {
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string")) throw invalid();
    const entry = this.#entry();
    const { changes, skipped } = await require("../e2ee/applicationRouting").changeForUser(this.workspace, entry, (adapter, store) => {
      const state = stateOf(store);
      if (!mayWrite(entry, store, state)) throw Error("AGENT_READONLY");
      const done = adapter.change((rows) => {
        try {
          const result = takeBack(ids, { rows, history: historyIn(store, state), reveal, now });
          for (const record of result.records) putRecord(store, record, true);
          return result;
        } catch (error) {
          return { error };
        }
      });
      if (done.error) throw done.error;
      const changed = done.records.length > 0;
      return { changed, skipped: done.skipped, changes: changed ? activityIn(store, state, rowMap(adapter), { ids: done.records.map((record) => record.id), limit: done.records.length, secretOpen, now }).items : [] };
    });
    return { changes, skipped };
  }

  // The list of 설정 > MCP, newest first; `more` counts what is left out, `undoable` the changes that
  // can still be taken back. ids: only these changes, without that count. changesOnly: without the lines
  // of reading, `hidden` says how many those are.
  activity({ ids = null, limit = 20, changesOnly = false, secretOpen = false, now = Date.now() } = {}) {
    return this.#use((store, state, adapter) => activityIn(store, state, rowMap(adapter), { ids, limit, changesOnly, secretOpen, now }));
  }
  // The user allowed secret categories: a line of the list.
  addGrant(id, categoryIds, now) {
    this.#use((store) => {
      const row = connectionIn(store, id);
      if (!row) throw Error("AGENT_NOT_FOUND");
      store.put(BUCKET, `grant/${String(now).padStart(13, "0")}-${randomBytes(4).toString("hex")}`, { at: now, by: { id: row.id, name: row.name }, categories: [...categoryIds] });
    });
  }
  // Forgets what was changed, read and allowed. The connections stay.
  clear() {
    this.#use((store) => store.transaction(() => { for (const kind of ["change", "read", "grant"]) store.deleteRange(BUCKET, kind + "/", kind + "/~"); }));
  }
  used(id) {
    return this.#use((store, state) => agent.bytesUsed(headsIn(store, state), id));
  }
  // No room for the records of this connection: a change was refused for it, and nothing was freed since.
  full(id) {
    return this.#use((store, state) => {
      const used = agent.bytesUsed(headsIn(store, state), id);
      return used >= agent.HISTORY_BYTES || state.full.get(id) === used;
    });
  }
  // What is past 14 days goes.
  expire(now) {
    this.#use((store, state) => {
      const old = agent.expired(headsIn(store, state), now), since = keptSince(now);
      store.transaction(() => {
        // The oldest records, all up to the newest of them.
        if (old.length) store.deleteRange(BUCKET, "change/", agent.keyOf({ seq: Math.max(...old.map((change) => change.seq)) + 1 }));
        store.deleteRange(BUCKET, "read/", since.read);
        store.deleteRange(BUCKET, "grant/", since.grant);
      });
    });
  }
}

module.exports = { AgentVault, watchGrants };
