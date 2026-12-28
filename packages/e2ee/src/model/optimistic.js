// Application data model shared by the desktop and mobile apps: how task, subtask,
// category and task-category rows change locally (moved from the desktop sync-v2 replica).
const identity = (c) =>
  JSON.stringify([c.entityType, c.parentId || "", c.entityId]);
// sort_rank is a string bigint. Categories from before #102 and subtasks from before #106
// have none: they sort after ranked ones, by created_at, until a move (or, for categories, a
// create) ranks them all.
const rankOf = (c) =>
  typeof c.fields.sort_rank === "string" &&
  /^(0|[1-9][0-9]*)$/.test(c.fields.sort_rank)
    ? BigInt(c.fields.sort_rank)
    : null;
function compareRank(a, b) {
  const x = rankOf(a),
    y = rankOf(b);
  if (x !== y) return x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
  if (a.entityType === "category" || a.entityType === "subtask") {
    const t = (a.fields.created_at || 0) - (b.fields.created_at || 0);
    if (t) return t < 0 ? -1 : 1;
  }
  return a.entityId < b.entityId ? -1 : a.entityId === b.entityId ? 0 : 1;
}
// The order of listed subtasks (entityLists rows: {sid, sort_rank, created_at, ...}), the same
// on every app (#106).
const compareSubtasks = (a, b) =>
  compareRank(
    { entityType: "subtask", entityId: a.sid, fields: a },
    { entityType: "subtask", entityId: b.sid, fields: b }
  );
// Ordered task (or category) rows, the list a move or create ranks against. Subtasks are
// ranked among the subtasks of the same task (parentId).
function ordered(rows, exclude, entityType = "task", parentId) {
  return [...rows.values()]
    .filter(
      (c) =>
        c.entityType === entityType &&
        (entityType !== "subtask" || c.parentId === parentId) &&
        c.entityId !== exclude &&
        c.operation !== "delete" &&
        c.fields.deleted_at == null
    )
    .sort(compareRank);
}
// The space a rank gets when nothing limits it, as the released versions wrote them.
const GAP = 4294967296n;
// One edit holds at most 100 objects (replica.enqueue), so making room may change this many
// rows besides the new or moved one, whatever the length of the list. An action that changes
// more rows of its own passes a smaller m.maxRanked (recurrence.js).
const MAX_RANKED = 80;
// Less space than CROWDED between two rows is about to run out; rows spread out again get
// ROOMY if they can; a gap of WIDE can take in MAX_RANKED rows at full GAP.
const CROWDED = 256n,
  ROOMY = 1048576n,
  WIDE = GAP * 100n;
// The rank of a row put before list[index] (at the end when there is none). There is nearly
// always room between the two neighbours and no other row changes. Without it the smallest run
// of rows around the place with space to share is spread out again; the order never changes.
// Rows put at one place over and over use up what the rows around it can share. Ranks have no
// upper limit, so before that happens space is brought from the nearest wide gap above, or from
// the end of the list: each edit there moves some more of the rows below the gap up into it,
// until the gap has come down to the place.
function rankFor(list, index, setRank, limit) {
  const size = list.length;
  const rankAt = (i) => (i < 0 ? 0n : BigInt(list[i].fields.sort_rank));
  const room = (i) => (i === size ? GAP * 2n : rankAt(i) - rankAt(i - 1));
  const between = (i) => rankAt(i - 1) + room(i) / 2n;
  if (room(index) >= CROWDED) return between(index);
  // The rows `from` .. `from + count - 1`, the one at `index` among them, and the new one.
  const near = Math.ceil(limit / 2);
  let from = index,
    count = 0,
    space = 0n;
  for (let n = 1; n <= Math.min(near, size) && space < ROOMY; n++)
    for (let i = Math.max(0, index - n + 1); i <= Math.min(index, size - n); i++) {
      const s = i + n === size ? GAP : (rankAt(i + n) - rankAt(i - 1)) / BigInt(n + 2);
      if (s > space) [from, count, space] = [i, n, s];
    }
  if (space < ROOMY) {
    let gap = index + 1;
    while (gap < size && room(gap) < WIDE) gap++;
    // From the end the gap starts large enough to reach any place in the list.
    const top = gap < size ? rankAt(gap) : rankAt(size - 1) + GAP * BigInt(size) + WIDE * 4n;
    // It stops well inside the run a later edit here can spread out.
    const first = Math.max(index + Math.ceil(near / 2), gap - (limit - near));
    for (let i = first; i < gap; i++) setRank(i, top - GAP * BigInt(gap - i));
  }
  if (room(index) >= 2n) return between(index);
  if (space > 0n) {
    const low = rankAt(from - 1);
    for (let i = 0; i < count; i++)
      setRank(from + i, low + space * BigInt(from + i < index ? i + 1 : i + 2));
    return low + space * BigInt(index - from + 1);
  }
  // No room within the limit: the nearest place that has some, rather than refusing the edit.
  for (let n = 1; ; n++)
    for (const i of [index - n, index + n])
      if (i >= 0 && i <= size && room(i) >= 2n) return between(i);
}
// PC 2.7.0 and the phone app 2.2.0 number every task (i + 1) * GAP again when they add or move one,
// and refuse the edit when that changes more than 100 rows. An edit here changes one row, so ranks
// would drift away from those numbers and the phone could no longer add a task. An edit that leaves
// UNEVEN or more tasks off their number therefore puts them back, at most `limit` of them; the next
// edits do the rest. With more than LOST off, every edit would rewrite 80 rows and the phone still
// could not follow, so those lists are left alone. Up to FITS the phone still manages itself, and an
// edit that cannot put all of them back leaves them: half of a list in new numbers can end up mixed
// with the other half when another device numbered it differently meanwhile (rebase.js keeps the
// first number of each row). Not needed once those versions are out of use.
const UNEVEN = 40,
  FITS = 95,
  LOST = 400;
// ranks: those of the whole list, ascending, the new row's (`own`) included. Never changes the order:
// ranks that are too high come down from the first on, those too low go up from the last on.
function evenOut(ranks, own, setRank, limit) {
  const even = (i) => GAP * BigInt(i + 1);
  const off = ranks.filter((rank, i) => rank !== even(i)).length;
  if (off < UNEVEN || off > LOST || (off > limit + 1 && off <= FITS)) return;
  let left = limit;
  const put = (i) => {
    if (i !== own && --left < 0) return;
    ranks[i] = even(i);
    setRank(i, ranks[i]);
  };
  for (let i = 0; i < ranks.length && left > 0; i++) if (ranks[i] > even(i)) put(i);
  for (let i = ranks.length - 1; i >= 0 && left > 0; i--) if (ranks[i] < even(i)) put(i);
}
function optimistic(rows, m) {
  const key = identity(m),
    prior = rows.get(key),
    now = m.localTime;
  const live = (c) =>
    c && c.operation !== "delete" && c.fields.deleted_at == null;
  const task = (id) => rows.get(identity({ entityType: "task", entityId: id }));
  if (m.entityType === "subtask" && !live(task(m.parentId)))
    throw Error("PARENT_DELETED");
  const fields = { ...prior?.fields, ...m.changes, updated_at: now };
  // The generation names the pending occurrence (its due). A period start (start_offset, #109)
  // or an alert override does not change which occurrence is pending, so it does not bump it.
  if (m.entityType === "task" && m.operation === "patch" &&
      ["due_date", "repeat_period", "repeat_start_at"].some(k =>
        Object.hasOwn(m.changes || {}, k) && m.changes[k] !== prior?.fields[k])) {
    fields.recurrence_generation = String(BigInt(prior?.fields.recurrence_generation || "0") + 1n);
  }
  if (m.operation === "create") {
    if (prior) throw Error("ENTITY_EXISTS");
    Object.assign(fields, { created_at: fields.created_at ?? now });
    if (m.entityType === "task") {
      Object.assign(fields, {
        memo: fields.memo ?? "",
        done: fields.done ?? false,
        done_at: fields.done_at ?? 0,
        due_date: fields.due_date ?? 0,
        repeat_period: fields.repeat_period ?? "",
        repeat_start_at: fields.repeat_start_at ?? 0,
        recurrence_generation: "0",
        sort_rank: "0",
      });
    }
    if (m.entityType === "subtask")
      Object.assign(fields, {
        done: fields.done ?? false,
        done_at: fields.done_at ?? 0,
        due_date: fields.due_date ?? 0,
      });
    if (m.entityType === "category")
      Object.assign(fields, {
        secret: fields.secret ?? false,
        locked: fields.locked ?? false,
        color: fields.color ?? "",
      });
  } else if (m.entityType !== "taskCategory" && !live(prior)) {
    throw Error("ENTITY_DELETED");
  }
  if (["add", "remove"].includes(m.operation)) {
    if (
      !live(task(m.parentId)) ||
      !live(
        rows.get(identity({ entityType: "category", entityId: m.entityId }))
      )
    )
      throw Error("RELATION_TARGET_DELETED");
    fields.present = m.operation === "add";
  }
  if (m.operation === "completeRecurringTask") {
    // Keep the intent durable. The server owns calendar/occurrence generation;
    // do not invent a different local clone ID or next date before its receipt.
    throw Error("RECURRING_COMPLETION_PENDING");
  }
  if (Object.hasOwn(m.changes || {}, "done")) {
    fields.done_at = fields.done ? m.changes.done_at || now : 0;
  }
  if (m.operation === "delete") {
    if (
      m.entityType === "category" &&
      [...rows.values()].some(
        (c) =>
          c.entityType === "taskCategory" &&
          c.entityId === m.entityId &&
          c.fields.present &&
          live(task(c.parentId))
      )
    )
      throw Error("CATEGORY_IN_USE");
    fields.deleted_at = now;
    if (m.entityType === "task") {
      for (const [id, c] of rows) {
        if (c.parentId !== m.entityId) continue;
        if (c.entityType === "subtask")
          rows.set(id, {
            ...c,
            operation: "delete",
            fields: { ...c.fields, deleted_at: now },
          });
        if (c.entityType === "taskCategory")
          rows.set(id, { ...c, fields: { ...c.fields, present: false } });
      }
    }
  }
  // Subtasks (#106) are ranked by a move. A new one is ranked only next to ranked siblings
  // (unranked ones already end with the newest by created_at), and one created with a rank
  // (a recurring completion's copy) keeps it.
  const ranks =
    m.entityType === "subtask"
      ? m.operation === "move" ||
        (m.operation === "create" &&
          rankOf({ fields }) === null &&
          ordered(rows, m.entityId, "subtask", m.parentId).some((c) => rankOf(c) !== null))
      : (m.entityType === "task" || m.entityType === "category") &&
        (m.operation === "create" || m.operation === "move");
  // The caller knows a free place: a restored row gets its old one (agent/undo.js).
  if (m.rank) fields.sort_rank = m.rank;
  else if (ranks) {
    if (m.operation === "move" && m.anchorId === m.entityId) return;
    let list = ordered(rows, m.entityId, m.entityType, m.parentId),
      index = m.anchorId
        ? list.findIndex((c) => c.entityId === m.anchorId)
        : list.length;
    if (m.anchorId && index < 0) throw Error("ANCHOR_DELETED");
    if (m.anchorId && m.after) index++;
    // Ranks are encrypted objects that sync, so an edit changes only the ones it needs. Rows it
    // leaves alone stay the same object, so callers can tell which rows it really changed.
    let ranked = 0;
    const setRank = (i, value) => {
      const c = list[i],
        rank = String(value);
      if (c.fields.sort_rank === rank) return;
      ranked++;
      const updated = { ...c, fields: { ...c.fields, sort_rank: rank } };
      rows.set(identity(c), updated);
      list[i] = updated;
    };
    // Rows without a rank (older clients) get one after the ranked rows.
    list.forEach((c, i) => {
      if (rankOf(c) === null)
        setRank(i, (i ? BigInt(list[i - 1].fields.sort_rank) : 0n) + GAP);
    });
    const limit = m.maxRanked ?? Math.min(MAX_RANKED, Math.max(0, 99 - (m.categoryIds || []).length));
    let rank = rankFor(list, index, setRank, limit);
    if (m.entityType === "task") {
      const ranks = list.map((c) => BigInt(c.fields.sort_rank)),
        above = ranks.findIndex((other) => other > rank),
        own = above < 0 ? ranks.length : above;
      ranks.splice(own, 0, rank);
      // One less: a completed repeat writes the task itself too, whether or not its rank changes.
      evenOut(ranks, own, (i, value) => {
        if (i === own) rank = value;
        else setRank(i < own ? i : i - 1, value);
      }, limit - ranked - 1);
    }
    fields.sort_rank = String(rank);
  }
  rows.set(key, {
    entityType: m.entityType,
    entityId: m.entityId,
    parentId: m.parentId,
    operation: m.operation === "delete" ? "delete" : "upsert",
    version: prior?.version || "0",
    fields,
  });
  if (m.operation === "create" && m.entityType === "task") {
    for (const id of m.categoryIds || [])
      optimistic(rows, {
        entityType: "taskCategory",
        entityId: id,
        parentId: m.entityId,
        operation: "add",
        localTime: now,
      });
  }
}
module.exports = { identity, ordered, compareRank, compareSubtasks, optimistic };
