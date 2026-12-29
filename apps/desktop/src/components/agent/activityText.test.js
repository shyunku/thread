import {
  agoText, canUndo, clockText, dayText, dueText, iconKind, itemName, itemNote, noticeText, plainHeadline, quietItems, resultGroups, resultOf, resultText, undoState,
} from "./activityText";
import { at, back, change, CODEX, task } from "./agentTestMain";

// The words of the changes of AI apps (#117.3 mock actText).
const now = at(14, 30), options = { now, timeFormat: "h12", dateFormat: "dot" };
const day = (n) => new Date(2026, 11, 28 + n, 23, 59, 59, 999).getTime();
const clock = (n, hour) => new Date(2026, 11, 28 + n, hour).getTime();
const tasks = (kind, n, extra) => Array.from({ length: n }, (_, i) => task(`${kind}${i}`, `할 일 ${i}`, { kind, ...extra }));

test("headline: one task by its name, several by their number, in the order add, change, complete, delete", () => {
  expect(plainHeadline(change("a", [task("t", "우유 사기", { kind: "created" })]))).toBe("“우유 사기”를 추가했어요");
  expect(plainHeadline(change("a", [task("t", "책", { kind: "completed" })]))).toBe("“책”을 완료했어요");
  expect(plainHeadline(change("a", [task("t", "책", { kind: "reopened" })]))).toBe("“책”의 완료를 취소했어요");
  expect(plainHeadline(change("a", tasks("created", 3)))).toBe("할 일 3개를 추가했어요");
  expect(plainHeadline(change("a", [...tasks("changed", 2), ...tasks("created", 3)]))).toBe("할 일 3개를 추가하고 2개를 바꿨어요");
  expect(plainHeadline(change("a", tasks("reopened", 2)))).toBe("할 일 2개의 완료를 취소했어요");
  expect(plainHeadline(change("a", tasks("deleted", 50), { more: 30 }))).toBe("할 일 80개를 지웠어요");
});
test("headline: categories, subtasks, reads and allowed categories", () => {
  const club = { type: "category", id: "c", kind: "deleted", title: "모임" };
  expect(plainHeadline(change("a", [club, ...tasks("category_off", 3)]))).toBe("카테고리 “모임”을 지웠어요 · 할 일 3개에서 빠졌어요");
  expect(plainHeadline(change("a", [{ ...club, title: null, hidden: true }]))).toBe("비밀 카테고리를 지웠어요");
  expect(plainHeadline(change("a", [task("t", "정산", { kind: "subtasks", created: 4, changed: 0, deleted: 0 })]))).toBe("하위 할 일 4개를 추가했어요");
  expect(plainHeadline(change("a", [task("t", "정산", { kind: "subtasks", created: 1, changed: 2, deleted: 1 })]))).toBe("하위 할 일 1개를 추가하고 2개를 바꾸고 1개를 지웠어요");
  expect(plainHeadline({ kind: "read", count: 42, memos: 2, secrets: 3 })).toBe("할 일 42개를 읽었어요 (메모 2개, 비밀 3개)");
  expect(plainHeadline({ kind: "read", count: 1, memos: 0, secrets: 0 })).toBe("할 일 1개를 읽었어요");
  expect(plainHeadline({ kind: "grant", count: 2 })).toBe("비밀 카테고리 2개를 허용했어요");
});
test("a hidden name is never said, and what the AI app was not told of is not counted", () => {
  expect(plainHeadline(change("a", [task("t", null, { hidden: true })]))).toBe("비밀 할 일 1개를 바꿨어요");
  const entry = change("a", [task("t", "우유 사기"), task("s", null, { hidden: true, quiet: true })]);
  expect(plainHeadline(entry)).toBe("“우유 사기”를 바꿨어요");
  expect(quietItems(entry).map((item) => item.id)).toEqual(["s"]);
  expect(itemName({ type: "task", title: null, hidden: true })).toEqual({ text: "비밀 할 일", hidden: true });
  expect(itemName({ type: "task", title: null, gone: true })).toEqual({ text: "지워진 할 일", hidden: true });
  expect(itemNote(task("t", null, { hidden: true, due: [day(0), day(1)] }), options)).toBe("");
});

test("a new order: of the categories, and of a task's subtasks alone or with other edits", () => {
  const order = { type: "order", id: "category", kind: "order", title: null }, sub = (extra) => task("t", "정산", { kind: "subtasks", created: 0, changed: 0, deleted: 0, moved: true, ...extra });
  expect(plainHeadline(change("a", [order]))).toBe("카테고리 순서를 바꿨어요");
  expect(itemName(order)).toEqual({ text: "카테고리 순서" });
  expect(iconKind(change("a", [order]))).toBe("edit");
  expect(plainHeadline(change("a", [sub()]))).toBe("“정산”의 하위 할 일 순서를 바꿨어요");
  expect(plainHeadline(change("a", [sub({ title: null, gone: true })]))).toBe("지워진 할 일의 하위 할 일 순서를 바꿨어요");
  expect(plainHeadline(change("a", [sub({ created: 2 })]))).toBe("하위 할 일 2개를 추가했어요");
  expect(itemNote(sub({ created: 2 }), options)).toBe("하위 할 일 2개 추가, 하위 할 일 순서 바꿈");
  expect(iconKind(change("a", [sub()]))).toBe("edit");
  // Of a secret task nothing is told but that something in it changed.
  expect(plainHeadline(change("a", [task("t", null, { kind: "subtasks", hidden: true })]))).toBe(plainHeadline(change("a", [task("t", null, { kind: "subtasks", hidden: true, moved: true })])));
});

test("the result at a glance: up to six names of each kind, a short reason, the hidden ones in one row", () => {
  const items = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ type: "task", id: `x${i}`, title: `이름 ${i}`, ...more }));
  const [ok, left] = resultGroups({ back: items(6), kept: [...items(7, { short: "이후 수정됨" }), { type: "task", id: "h1", title: null, hidden: true, short: "이후 완료됨" }, { type: "task", id: "h2", title: null, hidden: true, short: "이후 완료됨" }] });
  expect(ok).toEqual({ kind: "ok", head: "되돌림 6", rows: items(6).map(({ title }) => ({ text: title })) });
  expect(left.head).toBe("그대로 둠 9");
  expect(left.rows).toEqual([...items(5).map(({ title }) => ({ text: title, why: "이후 수정됨" })), { text: "비밀 할 일 2개", why: "이후 완료됨", hidden: true }, { text: "외 2개", hidden: true }]);
  // Different reasons are not told of the hidden ones together. Nothing put back, or nothing left: one group.
  const mixed = [{ type: "category", id: "h1", title: null, hidden: true, short: "이후 수정됨" }, { type: "category", id: "h2", title: null, hidden: true, short: "이미 삭제됨" }];
  expect(resultGroups({ back: [], kept: mixed })).toEqual([{ kind: "left", head: "그대로 둠 2", rows: [{ text: "비밀 카테고리 2개", hidden: true }] }]);
  expect(resultGroups({ back: [mixed[0], { type: "task", id: "h3", title: null, hidden: true }], kept: [] })[0].rows.map((row) => row.text)).toEqual(["비밀 카테고리 1개", "비밀 할 일 1개"]);
  const entry = change("a", [task("t", "정산")]), part = resultOf([back(entry, { t: { result: "part" } })]);
  expect(resultGroups(part)).toEqual([{ kind: "ok", head: "되돌림 1", rows: [{ text: "정산", why: "일부만 되돌림" }] }]);
});

test("subtasks of a secret task come without their numbers and still read as a sentence", () => {
  const entry = (extra) => change("a", [task("t", null, { kind: "subtasks", ...extra })]);
  const hidden = entry({ hidden: true }), became = entry({ title: "정산" }), open = entry({ title: "정산", secret: true, created: 2, changed: 0, deleted: 0 });
  expect(plainHeadline(hidden)).toBe("비밀 할 일 1개를 바꿨어요"); // secret now, the lock closed
  expect(plainHeadline(became)).toBe("“정산”을 바꿨어요"); // secret when it was changed, a normal one now
  expect(plainHeadline(open)).toBe("하위 할 일 2개를 추가했어요"); // the lock open
  expect(noticeText([hidden])).toEqual({ who: "Claude Code", text: "비밀 할 일 1개를 바꿨어요" });
  expect([hidden, became, open].map(iconKind)).toEqual(["edit", "edit", "add"]);
});

test("the note of a row: dates, a new name, the fields in words", () => {
  const taskOf = (id) => ({ a: { dueDate: new Date(clock(1, 11)) }, b: {} })[id];
  expect(itemNote(task("a", "회의", { kind: "created" }), { ...options, taskOf })).toBe("내일 오전 11시");
  expect(itemNote(task("b", "회의", { kind: "created" }), { ...options, taskOf })).toBe("");
  expect(itemNote(task("t", "관리비", { due: [day(-2), day(0)], start: [0, 0], fields: ["due_date"] }), options)).toBe("12.26 → 오늘");
  expect(itemNote(task("t", "새 이름", { renamed: ["옛 이름", "새 이름"], fields: ["memo", "alert_start", "alert_end", "unknown"] }), options)).toBe("이름을 “옛 이름”에서 바꿈 · 메모, 알림 바꿈");
  expect(itemNote(task("t", "정산", { kind: "subtasks", created: 2, changed: 1, deleted: 0 }), options)).toBe("하위 할 일 2개 추가, 하위 할 일 1개 수정");
});
test("dates near today are said in words", () => {
  expect(dueText(0, 0, options)).toBe("기한 없음");
  expect(dueText(day(0), 0, options)).toBe("오늘");
  expect(dueText(clock(0, 16), 0, options)).toBe("오늘 오후 4시");
  expect(dueText(day(-1), 0, options)).toBe("어제");
  expect(dueText(day(2), 0, options)).toBe("수요일");
  expect(dueText(clock(2, 10), 0, options)).toBe("수 오전 10시");
  expect(dueText(day(-9), 0, options)).toBe("12.19");
});
test("when it happened", () => {
  expect(agoText(now - 30000, now)).toBe("방금");
  expect(agoText(now - 12 * 60000, now)).toBe("12분 전");
  expect(agoText(at(11, 40), now)).toBe("2시간 전");
  expect(agoText(at(18, 0, 27), now)).toBe("어제");
  expect(dayText(at(1), now)).toBe("오늘");
  expect(dayText(at(1, 0, 27), now)).toBe("어제");
  expect(clockText(now - 5000, now, "h12")).toBe("방금");
  expect(clockText(at(13, 52), now, "h12")).toBe("오후 1:52");
});

test("the icon and what can be undone", () => {
  expect(iconKind(change("a", [...tasks("changed", 1), ...tasks("created", 1)]))).toBe("add");
  expect(iconKind(change("a", [task("t", "정산", { kind: "subtasks", created: 0, changed: 0, deleted: 2 })]))).toBe("del");
  expect(iconKind({ kind: "read" })).toBe("read");
  const open = change("a", tasks("changed", 1));
  expect([open, { ...open, state: "locked" }, { ...open, state: "finished" }, back(open)].map((entry) => [canUndo(entry), undoState(entry)])).toEqual([[true, "can"], [true, "held"], [false, "no"], [false, "undone"]]);
  expect(undoState(back(open, { changed0: { result: "kept", why: "changed" } }))).toBe("part");
  expect(undoState({ kind: "read" })).toBeNull();
});
test("what an undo did", () => {
  const entry = change("a", tasks("changed", 4));
  const sum = resultOf([back(entry, { changed1: { result: "kept", why: "gone" }, changed2: { result: "part" }, changed3: { result: "kept", why: "done" } })]);
  expect(sum.back.map((item) => [item.id, item.note])).toEqual([["changed0", undefined], ["changed2", "그 뒤에 바뀐 부분은 그대로 뒀어요"]]);
  expect(sum.kept.map((item) => item.note)).toEqual(["그 뒤에 지워졌어요", "그 뒤에 완료됐어요"]);
  expect(sum.restored).toBe(false);
  expect(resultText(sum)).toBe("2개를 되돌리고 2개는 그대로 뒀어요");
  const gone = resultOf([back(change("b", tasks("deleted", 2)))]);
  expect(gone.restored).toBe(true);
  expect([resultText(gone), resultText(gone, true)]).toEqual(["2개를 되돌렸어요", "2개를 모두 되돌렸어요"]);
  expect(resultText(resultOf([back(change("c", tasks("changed", 1)))]), true)).toBe("1개를 되돌렸어요");
  // The user had changed the whole of it since.
  const kept = resultOf([{ ...entry, state: "finished" }]);
  expect(kept.kept).toHaveLength(4);
  expect(resultText(kept)).toBe("되돌리지 못했어요");
});
test("what an undo did: a task that several changes were about is told once", () => {
  const one = (id) => change(id, [task("t", "책", { kind: "changed" })]);
  const both = resultOf([back(one("a")), back(one("b"))]);
  expect(both.back.map((item) => [item.id, item.note])).toEqual([["t", undefined]]);
  expect(resultText(both, true)).toBe("1개를 되돌렸어요");
  // One of them could not be taken back any more, whichever comes first.
  for (const entries of [[back(one("a")), { ...one("b"), state: "finished" }], [{ ...one("b"), state: "finished" }, back(one("a"))]]) {
    const sum = resultOf(entries);
    expect([sum.back.map((item) => [item.id, item.note]), sum.kept]).toEqual([[["t", "그 뒤에 바뀐 부분은 그대로 뒀어요"]], []]);
  }
  expect(resultOf([{ ...one("a"), state: "finished" }, { ...one("b"), state: "finished" }]).kept).toHaveLength(1);
});
test("the notice: one change as it is, several by the tasks they touched, by whom", () => {
  const one = change("a", tasks("created", 3)), two = change("b", tasks("completed", 2), { by: { id: CODEX, name: "Codex" } });
  expect(noticeText([one])).toEqual({ who: "Claude Code", text: "할 일 3개를 추가했어요" });
  expect(noticeText([two, one])).toEqual({ who: "AI 앱 2개", text: "할 일 5개를 바꿨어요" });
  // The same task twice is one task.
  expect(noticeText([one, change("c", tasks("created", 1))])).toEqual({ who: "Claude Code", text: "할 일 3개를 바꿨어요" });
  expect(noticeText([one, change("c", [{ type: "category", id: "k", kind: "created", title: "모임" }])])).toEqual({ who: "Claude Code", text: "할 일 3개와 카테고리 1개를 바꿨어요" });
});
