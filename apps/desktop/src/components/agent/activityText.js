import { objectParticle } from "molecules/pickers";
import { longDate, shortDate } from "utils/dateFormat";
import { periodText } from "utils/periodDisplay";
import { dayDifference, formatClock, formatClockShort, hasDueTime } from "utils/timeDisplay";

// The words of the activity list, the notice and the undo result (#117.3 mock actText, VERB, AFTER).
// Pure functions of what agent/activity answers. A name comes with every item or not at all
// (hidden), so nothing here can show the name of a hidden task.

const WEEKDAYS = "일월화수목금토";
const VERB = { add: "추가했어요", edit: "바꿨어요", done: "완료했어요", del: "지웠어요" };
const VERB_AND = { add: "추가하고", edit: "바꾸고", done: "완료하고", del: "지우고" };
const GROUP = { created: "add", changed: "edit", completed: "done", deleted: "del" };
export const KIND_LABEL = { created: "추가", changed: "수정", completed: "완료", reopened: "미완료", deleted: "삭제", category_off: "빠짐", subtasks: "수정", order: "순서" };

/* ------------------------------ Times ------------------------------ */
export function agoText(ms, now) {
  const minutes = Math.floor((now - ms) / 60000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  const days = dayDifference(now, ms);
  if (days <= 0) return `${Math.floor(minutes / 60)}시간 전`;
  return days === 1 ? "어제" : longDate(ms, now);
}
export function dayText(ms, now) {
  const days = dayDifference(now, ms);
  return days <= 0 ? "오늘" : days === 1 ? "어제" : longDate(ms, now);
}
export const clockText = (ms, now, timeFormat) => (now - ms < 60000 ? "방금" : formatClock(new Date(ms), timeFormat));

// A due as the detail of a row: "내일", "오늘 오후 4시", "수 오전 10시", "수요일", "12.30"; a period as
// the list writes it.
export function dueText(due, start, { now, timeFormat, dateFormat }) {
  if (!due) return "기한 없음";
  if (start && start < due) {
    const text = periodText({ dueDate: due, startOffset: due - start }, timeFormat, now, dateFormat);
    return dayDifference(due, start) === 0 && dayDifference(due, now) === 0 && !text.startsWith("오늘") ? `오늘 ${text}` : text;
  }
  const days = dayDifference(due, now), clock = hasDueTime(due) ? formatClockShort(new Date(due), timeFormat) : "";
  const near = { 0: "오늘", 1: "내일", "-1": "어제" }[days];
  if (near) return clock ? `${near} ${clock}` : near;
  if (days > 1 && days < 7) return `${WEEKDAYS[new Date(due).getDay()]}${clock ? ` ${clock}` : "요일"}`;
  return shortDate(due, now, dateFormat);
}

/* ------------------------------ One item ------------------------------ */
// What to call an item: { text, hidden? } — hidden stands for a name that is not shown.
export function itemName(item) {
  if (item.type === "order") return { text: "카테고리 순서" };
  const what = item.type === "category" ? "카테고리" : "할 일";
  if (item.hidden) return { text: `비밀 ${what}`, hidden: true };
  if (item.title) return { text: item.title };
  return { text: item.gone ? `지워진 ${what}` : `제목 없는 ${what}`, hidden: true };
}

const FIELD_WORDS = { memo: "메모", important: "중요", categories: "카테고리", repeat_period: "반복", alert_start: "알림", alert_end: "알림", color: "색", photos: "사진" };
const subtaskCounts = (item) => [["add", item.created], ["edit", item.changed], ["del", item.deleted]].filter(([, n]) => n > 0);

// The small text at the end of a row. taskOf(id): the task as the window has it, for the date of one
// that was added.
export function itemNote(item, options) {
  if (item.hidden) return "";
  if (item.kind === "created" && item.type === "task") {
    const task = options.taskOf?.(item.id);
    const due = task?.dueDate ? Number(new Date(task.dueDate)) : 0;
    return due > 0 ? dueText(due, task.startOffset > 0 ? due - task.startOffset : 0, options) : "";
  }
  if (item.kind === "subtasks") return [...subtaskCounts(item).map(([kind, n]) => `하위 할 일 ${n}개 ${{ add: "추가", edit: "수정", del: "삭제" }[kind]}`), ...(item.moved ? ["하위 할 일 순서 바꿈"] : [])].join(", ");
  if (item.kind !== "changed") return "";
  const notes = [];
  if (item.renamed?.[0]) notes.push(`이름을 “${item.renamed[0]}”에서 바꿈`);
  if (item.due) {
    const [before, after] = [0, 1].map((i) => dueText(item.due[i], item.start?.[i], options));
    if (before !== after) notes.push(`${before} → ${after}`);
  }
  const words = [...new Set((item.fields ?? []).map((name) => FIELD_WORDS[name]).filter(Boolean))];
  if (words.length) notes.push(`${words.join(", ")} 바꿈`);
  return notes.join(" · ");
}

/* ------------------------------ One entry ------------------------------ */
const told = (entry) => entry.items.filter((item) => !item.quiet);
export const quietItems = (entry) => (entry.items ?? []).filter((item) => item.quiet);

// The kinds of a change in the order they are said, with how many: [["add", 3], ["edit", 2]].
function kindsOf(items, more = 0) {
  const counts = new Map();
  for (const item of items) if (GROUP[item.kind]) counts.set(GROUP[item.kind], (counts.get(GROUP[item.kind]) ?? 0) + 1);
  const list = ["add", "edit", "done", "del"].filter((kind) => counts.has(kind)).map((kind) => [kind, counts.get(kind)]);
  if (more && list.length) list[list.length - 1][1] += more;
  return list;
}
const countText = (what, kinds) => kinds.map(([kind, n], i) => `${i ? "" : `${what} `}${n}개를 ${i < kinds.length - 1 ? VERB_AND[kind] : VERB[kind]}`).join(" ");

// The line of an entry: { text } or { lead, name, text }, where the name is drawn between “ and ” and
// may be cut short.
export function headline(entry) {
  if (entry.kind === "read") {
    const extra = [entry.memos && `메모 ${entry.memos}개`, entry.secrets && `비밀 ${entry.secrets}개`].filter(Boolean);
    return { text: `할 일 ${entry.count}개를 읽었어요${extra.length ? ` (${extra.join(", ")})` : ""}` };
  }
  if (entry.kind === "grant") return { text: `비밀 카테고리 ${entry.count}개를 허용했어요` };
  const items = told(entry), category = items.find((item) => item.type === "category"), tasks = items.filter((item) => item.type === "task");
  if (category) {
    const off = tasks.filter((item) => item.kind === "category_off").length + (tasks.length ? entry.more ?? 0 : 0);
    const verb = VERB[GROUP[category.kind]] ?? VERB.edit, tail = off ? ` · 할 일 ${off}개에서 빠졌어요` : "";
    const name = itemName(category);
    return name.hidden ? { text: `${name.text}${objectParticle(name.text)} ${verb}${tail}` } : { lead: "카테고리 ", name: name.text, text: `${objectParticle(name.text)} ${verb}${tail}` };
  }
  if (items.length === 1 && items[0].type === "order") return { text: "카테고리 순서를 바꿨어요" };
  const secret = tasks.length > 0 && tasks.every((item) => item.hidden || item.secret);
  if (tasks.length === 1 && !entry.more) {
    const [item] = tasks, name = itemName(item);
    // Without the numbers (a secret task, now or then) it reads as any other change of a task.
    if (item.kind === "subtasks" && subtaskCounts(item).length) return { text: countText("하위 할 일", subtaskCounts(item)) };
    if (item.moved && !item.hidden) return name.hidden ? { text: `${name.text}의 하위 할 일 순서를 바꿨어요` } : { name: name.text, text: "의 하위 할 일 순서를 바꿨어요" };
    if (!name.hidden) return { name: name.text, text: item.kind === "reopened" ? "의 완료를 취소했어요" : `${objectParticle(name.text)} ${VERB[GROUP[item.kind]] ?? VERB.edit}` };
  }
  const what = secret ? "비밀 할 일" : "할 일", reopened = tasks.filter((item) => item.kind === "reopened").length;
  if (reopened && reopened === tasks.length) return { text: `${what} ${reopened + (entry.more ?? 0)}개의 완료를 취소했어요` };
  const kinds = kindsOf(tasks, entry.more);
  return { text: kinds.length ? countText(what, kinds) : `${what} ${tasks.length}개를 바꿨어요` };
}
export const plainHeadline = (entry) => { const { lead = "", name, text } = headline(entry); return name ? `${lead}“${name}”${text}` : text; };

// Which icon the line has.
export function iconKind(entry) {
  if (entry.kind !== "change") return entry.kind;
  const items = told(entry), category = items.find((item) => item.type === "category");
  if (category) return GROUP[category.kind] ?? "edit";
  if (items.length === 1 && items[0].kind === "subtasks") return subtaskCounts(items[0])[0]?.[0] ?? "edit";
  return kindsOf(items)[0]?.[0] ?? "edit";
}

/* ------------------------------ Undo ------------------------------ */
export const canUndo = (entry) => entry.kind === "change" && (entry.state === "open" || entry.state === "locked");
// [the sentence under a name, the short words beside it in a tooltip]
const WHY = {
  changed: ["그 뒤에 내용이 바뀌었어요", "이후 수정됨"], gone: ["그 뒤에 지워졌어요", "이미 삭제됨"], done: ["그 뒤에 완료됐어요", "이후 완료됨"],
  part: ["그 뒤에 바뀐 부분은 그대로 뒀어요", "일부만 되돌림"],
};

// What taking changes back did: { back: [item], kept: [item], restored }. Each item has the note to
// show under it and, as `short`, the same in a word or two. restored: deleted tasks were made again. A change that could not be taken back at
// all counts as kept. One that several of the changes were about is told once, as partly put back when
// only some of them could be.
export function resultOf(entries) {
  const results = new Map(); // type and id -> { item, back, why }
  const add = (item, back, why) => {
    const key = `${item.type} ${item.id}`, was = results.get(key);
    if (!was) results.set(key, { item, back, why });
    else if (was.back !== back) Object.assign(was, { back: true, why: WHY.part });
    else was.why = was.why ?? why;
  };
  let restored = false;
  for (const entry of entries) {
    if (entry.kind !== "change") continue;
    if (!entry.undone) {
      if (entry.state === "finished") for (const item of told(entry)) add(item, false, WHY.changed);
      continue;
    }
    for (const item of entry.undone.items) {
      if (item.result === "kept") add(item, false, WHY[item.why] ?? WHY.changed);
      else add(item, true, item.result === "part" ? WHY.part : undefined);
    }
    if (entry.items.some((item) => item.type === "task" && item.kind === "deleted") && entry.undone.items.some((item) => item.type === "task" && item.result !== "kept")) restored = true;
  }
  const list = (back) => [...results.values()].filter((one) => one.back === back).map((one) => (one.why ? { ...one.item, note: one.why[0], short: one.why[1] } : one.item));
  return { back: list(true), kept: list(false), restored };
}
export function resultText({ back, kept }, all = false) {
  if (!back.length) return "되돌리지 못했어요";
  if (kept.length) return `${back.length}개를 되돌리고 ${kept.length}개는 그대로 뒀어요`;
  return all && back.length > 1 ? `${back.length}개를 모두 되돌렸어요` : `${back.length}개를 되돌렸어요`;
}

// The same at a glance, for a tooltip: [{ kind: "ok" | "left", head, rows: [{ text, why?, hidden? }] }], the
// names put back and the names left. Up to six of each, or five and how many more; the hidden ones only by number.
const GLANCE = 6;
export function resultGroups({ back, kept }) {
  const rows = (items) => {
    const named = items.filter((item) => !item.hidden), hidden = items.filter((item) => item.hidden);
    const shown = named.length > GLANCE ? named.slice(0, GLANCE - 1) : named;
    const secret = (what, some) => (some.length ? [{ text: `비밀 ${what} ${some.length}개`, why: some.every((item) => item.short === some[0].short) ? some[0].short : undefined, hidden: true }] : []);
    return [
      ...shown.map((item) => { const name = itemName(item); return { text: name.text, why: item.short, hidden: name.hidden }; }),
      ...secret("카테고리", hidden.filter((item) => item.type === "category")), ...secret("할 일", hidden.filter((item) => item.type !== "category")),
      ...(named.length > shown.length ? [{ text: `외 ${named.length - shown.length}개`, hidden: true }] : []),
    ];
  };
  return [["ok", "되돌림", back], ["left", "그대로 둠", kept]].filter(([, , items]) => items.length).map(([kind, head, items]) => ({ kind, head: `${head} ${items.length}`, rows: rows(items) }));
}

// The button or sign at the end of a line: "can" | "held" (a later change first) | "undone" | "part" |
// "no", null for reads and grants.
export function undoState(entry) {
  if (entry.kind !== "change") return null;
  if (entry.state === "open") return "can";
  if (entry.state === "locked") return "held";
  if (entry.state !== "undone") return "no";
  return entry.undone?.items.some((item) => item.result !== "back") ? "part" : "undone";
}

/* ------------------------------ The notice ------------------------------ */
// One line for every change still standing: { who, text } with text as headline() gives it.
export function noticeText(entries) {
  const names = new Map(entries.map((entry) => [entry.by.id, entry.by.name]));
  const who = names.size > 1 ? `AI 앱 ${names.size}개` : [...names.values()][0] ?? "";
  if (entries.length === 1) return { who, ...headline(entries[0]) };
  const ids = (type) => new Set(entries.flatMap((entry) => told(entry).filter((item) => item.type === type && item.kind !== "category_off").map((item) => item.id))).size;
  const tasks = ids("task"), categories = ids("category");
  const parts = [tasks && `할 일 ${tasks}개`, categories && `카테고리 ${categories}개`, ids("order") && "카테고리 순서"].filter(Boolean);
  return { who, text: `${parts.join("와 ") || "할 일"}${parts.length ? "를" : "을"} 바꿨어요` };
}
