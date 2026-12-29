// What an AI app connected from outside (#117, MCP) may read and change in the vault, and how its
// changes are recorded and taken back. The rules are in docs/tasks/0117-design.md. Only rules on
// plain rows are here: no storage, no pipe, no window, and no Node module, so the phone app can use
// the same code (#119). Load the platform first (src/platform.js); new ids need it.
//
// One call, in the main process:
//
//   try {
//     const input = check(tool, args);             // no data needed; the same words for everyone
//     // reading
//     const { reply, seen } = read(tool, input, { rows, connection, history, now });
//     // changing: everything below in ONE store transaction, after waiting for the vault
//     const { reply, rows: next, record } = change(tool, input, { rows, connection, history, accountId, now, request });
//   } catch (error) { reply = refusal(error); }    // the transaction has rolled back
//
//   undo(id, { rows, connection: null, history, now })  the user's button, also in one transaction
//
// missing(tool, connection) names the rights a call lacks. When the user allows just that call (#117.6),
// the caller hands read() and change() the connection with these rights for once; outline() is what the
// question to the user shows. A right for once never opens a secret category.
//
// Rows in: `rows` is a Map of identity(row) -> row with every row the vault shows, secret ones too:
// what ApplicationAdapter.objects() has, with the secret categories another device deleted while a
// task was still in them (secretCategories.js), so such a task stays hidden. They are never changed in place. Pass all of them; what the
// connection may not see is left out here, on these rows, so nothing can change in between.
//
// Rows out: `rows` is a new Map; a row that did not change is the same object, a deleted one has
// operation "delete". The caller queues the difference the way ApplicationAdapter.mutate does for a
// composite topic (compare, prepareSchedule, sendOrder, enqueueSplit). record is null when nothing
// changed: then there is nothing to queue or store.
//
// The same transaction must hold: reading the connection (its rights and grants) and the rows, the
// call to change() or undo(), queueing the changed rows, and storing toRows(record). Read before
// the wait they could be out of date; stored apart, a change could exist without its undo.
//
// connection: { id, name, read, write, delete, grants: [category id] } from the vault, or null when
// it was cut meanwhile. Keep grants with keepGrants(grants, rows) whenever the visible rows change
// (after each local change and each sync): a category that was normal in between must be allowed again.
//
// history: the records as fromRows() gives them, for all connections. Only list_changes, undo_change,
// undo() and activity() read their parts; for the other tools the heads are enough. After change() add the
// record; after an undo put the returned record in place of the old one and store only its head
// (toRows(record)[0]): the parts never change. Drop expired(history, now) with their rows (every key
// that starts with keyOf(record)), at the start and once a day.
//
// limits.take(times, tool, input, now) before the wait; keep the returned times only when a record
// was made. One list per connection, or one connection could notice what another does.
//
// request: the helper's number for the call, kept in the record, so that after a cut answer main can
// find whether it was applied (history.find((c) => c.by.id === id && c.request === number)).
const { TOOLS, check } = require("./input");
const { change, undo, read, allow, missing, reads } = require("./change");
const { outline } = require("./outline");
const { refusal, fail } = require("./errors");
const { keepGrants } = require("./view");
const { KEEP_DAYS, HISTORY_BYTES, bytesUsed, keyOf, toRows, fromRows, expired } = require("./record");
const { activity } = require("./activity");
const limits = require("./limits");

module.exports = {
  TOOLS, check, allow, missing, reads, outline, read, change, undo, activity, refusal, fail, keepGrants,
  KEEP_DAYS, HISTORY_BYTES, bytesUsed, keyOf, toRows, fromRows, expired, limits,
};
