import { useEffect, useRef, useState } from "react";
import {
  clockText, dayText, iconKind, itemName, itemNote, KIND_LABEL, plainHeadline, quietItems, resultGroups, resultOf, resultText, undoState,
} from "../../../components/agent/activityText";
import {
  ACTIVITY_MAX, clearAgentFocus, useAgentFocus, useAgentHome,
} from "../../../components/agent/agentStore";
import Headline from "../../../components/agent/Headline";
import { RevealNames } from "../../../components/agent/ResultDialog";
import useAgentUndo from "../../../components/agent/useAgentUndo";
import { subjectParticle } from "../../../molecules/pickers";
import { ChevIcon, EyeIcon, InfoIcon, NoUndoIcon, PencilIcon, PlusIcon, ShieldIcon, TickIcon, TrashIcon, UndoIcon } from "../../../molecules/pickers/icons";
import { formatClock } from "../../../utils/timeDisplay";
import { useDateFormat, useTimeFormat } from "../../../utils/timeFormat";
import { SettingsButton, SettingsCard, SettingsSection, Skeleton, Toggle } from "../SettingsUI";

const FIRST_NAMES = 4;
const ICONS = {
  add: <PlusIcon size={15} />, edit: <PencilIcon size={14} />, done: <TickIcon size={15} />, del: <TrashIcon size={14} />,
  read: <EyeIcon size={15} />, grant: <EyeIcon size={15} />,
};
const HELD = "이 뒤에 또 바뀌었어요. 나중에 바뀐 것부터 되돌리면 켜져요";
const NO = "그 뒤에 내용이 바뀌어서 되돌릴 수 없어요";
const takenBack = ({ undone }) => (undone?.by ? `${undone.by.name}${subjectParticle(undone.by.name)} 되돌렸어요` : "되돌렸어요");

function ItemRow({ label, item, note }) {
  const name = itemName(item);
  return (
    <li>
      {label && <span className="k">{label}</span>}
      {!name.hidden && item.secret && <span className="sh"><ShieldIcon size={13} strokeWidth={2} /></span>}
      <span className={name.hidden ? "hid" : "nm"} data-tip={name.hidden ? undefined : name.text}>{name.text}</span>
      {item.memo && <span className="m">메모도 읽음</span>}
      {item.hidden ? <RevealNames /> : note && <small data-tip={note}>{note}</small>}
    </li>
  );
}
const Locked = ({ text }) => <li className="wide"><span className="sh"><ShieldIcon size={13} strokeWidth={2} /></span><span className="hid">{text}</span><RevealNames /></li>;

// What an AI app read that day: the tasks whose memo it read first, the secret ones apart.
function ReadBody({ entry }) {
  const [all, setAll] = useState(false);
  const plain = entry.items.filter((item) => !item.hidden && !item.secret).sort((a, b) => b.memo - a.memo);
  const open = entry.items.filter((item) => item.secret && !item.hidden), hidden = entry.items.filter((item) => item.hidden);
  const shown = all ? plain : plain.slice(0, FIRST_NAMES);
  const locked = entry.more && hidden.length ? Math.max(hidden.length, entry.secrets) : hidden.length;
  // From the number that was read: secret ones that were not sent are in `locked` already.
  const rest = entry.count - shown.length - open.length - locked;
  return (
    <ul className="cols">
      {shown.map((item) => <ItemRow key={item.id} item={item} />)}
      {open.map((item) => <ItemRow key={item.id} item={item} />)}
      {locked > 0 && <Locked text={`비밀 할 일 ${locked}개`} />}
      {rest > 0 && <li className="wide">{plain.length > shown.length ? <button type="button" className="ag-link" onClick={() => setAll(true)}>외 {rest}개 더 보기</button> : <span className="hid">외 {rest}개</span>}</li>}
    </ul>
  );
}
function GrantBody({ entry }) {
  const named = entry.categories.filter((item) => !item.hidden), hidden = entry.count - named.length;
  return (
    <ul>
      {named.map((item) => <ItemRow key={item.id} item={{ ...item, type: "category", secret: true }} />)}
      {hidden > 0 && <Locked text={`비밀 카테고리 ${hidden}개`} />}
    </ul>
  );
}
function ChangeBody({ entry, options }) {
  const items = entry.items.filter((item) => !item.quiet || !item.hidden);
  // Of a deleted category the line has the name already: here is what lost it.
  const rows = entry.tool === "delete_category" && items.some((item) => item.type === "task") ? items.filter((item) => item.type === "task") : items;
  const [only] = rows;
  if (rows.length === 1 && (only.type === "order" || (only.kind === "subtasks" && !only.hidden))) return null; // the line above says it all
  return (
    <ul>
      {rows.map((item) => <ItemRow key={item.type + item.id} label={KIND_LABEL[item.kind]} item={item} note={itemNote(item, options)} />)}
      {entry.more > 0 && <li><span className="k" /><span className="hid">외 {entry.more}개</span></li>}
    </ul>
  );
}

// The sentence over the names. later: the change that has to be undone first, where it is known.
function whyText(entry, state, later, options) {
  if (entry.kind === "read") return "하루 동안 읽은 것을 모아 보여 줘요.";
  if (entry.kind === "grant") return "끄려면 위 연결 목록에서 “허용 중”을 누르세요.";
  const said = [];
  const told = entry.items.filter((item) => !item.quiet), [only] = told, quiet = quietItems(entry);
  if (state === "held") {
    const kind = later && KIND_LABEL[later.items[0]?.kind];
    said.push(later ? `이 뒤 ${formatClock(new Date(later.at), options.timeFormat)}에 또 바뀌었어요${kind ? `(${kind})` : ""}. 나중에 바뀐 것부터 되돌릴 수 있어요.` : "이 뒤에 또 바뀌었어요. 나중에 바뀐 것부터 되돌릴 수 있어요.");
  }
  if (state === "undone") said.push(`${takenBack(entry)}.`);
  if (state === "no") said.push(only?.type === "order" ? "그 뒤에 카테고리가 또 바뀌어서 되돌리지 않아요." : "그 뒤에 내용이 바뀐 할 일이라 되돌리지 않아요.");
  if (state === "part") said.push(`${resultText(resultOf([entry]))}.`);
  if (told.length === 1 && only.type === "order") said.push("왼쪽 메뉴에 나오는 카테고리 순서예요.");
  if (told.length === 1 && only.kind === "subtasks" && !only.hidden) {
    const { created, changed, deleted, moved } = only, name = itemName(only);
    if (name.hidden) said.push(`${name.text}의 하위 할 일이에요.`);
    else said.push(created && !changed && !deleted ? `“${name.text}”에 추가했어요.` : `“${name.text}”의 하위 할 일이에요.`);
    if (moved && (created || changed || deleted)) said.push("하위 할 일 순서도 바꿨어요.");
  }
  if (entry.tool === "delete_category" && told.some((item) => item.kind === "category_off")) said.push("할 일은 그대로 있고 카테고리만 빠졌어요.");
  if (quiet.length) said.push(entry.tool === "delete_category" ? `비밀 할 일 ${quiet.length}개에서도 빠졌는데, AI 앱에는 알려 주지 않았어요.` : `비밀 할 일 ${quiet.length}개도 바뀌었는데, AI 앱에는 알려 주지 않았어요.`);
  return said.join(" ");
}

// Blue takes the change back, yellow has a result to see. The grey ones cannot be pressed: they show only
// on the line under the mouse or the keyboard (calm). A line that was taken back is struck through instead.
function UndoCell({ entry, state, busy, onUndo, onHeld, onResult }) {
  const icon = { size: 16, strokeWidth: 1.9 };
  if (state === "can") return <button type="button" className="ag-undo" disabled={busy} data-tip="되돌리기" aria-label="되돌리기" onClick={onUndo}><UndoIcon {...icon} /></button>;
  if (state === "held") return <button type="button" className="ag-undo held calm" aria-disabled="true" data-tip={HELD} aria-label="되돌리기" onClick={onHeld}><UndoIcon {...icon} /></button>;
  if (state === "no") return <span className="ag-undo no calm" role="img" data-tip={NO} aria-label={NO}><NoUndoIcon {...icon} /></span>;
  if (state !== "part") return null;
  const result = resultOf([entry]), text = resultText(result);
  return <button type="button" className="ag-undo part" data-tip={text} data-tip-groups={JSON.stringify(resultGroups(result))} aria-label={`${result.kept.length ? "" : "일부만 되돌림. "}${text}. 결과 보기`} onClick={onResult}><InfoIcon {...icon} /></button>;
}

function ActivityRow({ entry, now, open, fresh, busy, later, options, onToggle, onUndo, onHeld, onResult }) {
  const state = undoState(entry), kind = iconKind(entry), who = entry.by.name;
  const why = open && whyText(entry, state, later, options), past = state === "undone" ? takenBack(entry) : undefined;
  // The whole line opens it; the arrow is what the keyboard has.
  const press = (event) => { if (!event.target.closest("button")) onToggle(); };
  return (
    <div className={"ag-act" + (open ? " open" : "") + (fresh ? " fresh" : "") + (past ? " past" : "")} data-entry={entry.id}>
      <div className="ag-act__h" onClick={press}>
        <span className="ag-act__c" data-tip={entry.kind === "read" ? "마지막으로 읽은 시각" : undefined}>{clockText(entry.at, now, options.timeFormat)}</span>
        <span className={`ag-act__i ${kind === "grant" ? "sec" : kind}`} aria-hidden="true">{ICONS[kind]}</span>
        <span className="ag-act__t" data-tip={past}><Headline entry={entry} tip={past} /></span>
        <span className="ag-act__w" data-tip={who}>{who}</span>
        <span className="ag-act__r"><UndoCell entry={entry} state={state} busy={busy} onUndo={onUndo} onHeld={onHeld} onResult={onResult} /></span>
        <button type="button" className="ag-act__x" aria-expanded={open} aria-label={`${plainHeadline(entry)}${past ? `, ${past}` : ""} 자세히`} onClick={onToggle}><ChevIcon /></button>
      </div>
      {open && (
        <div className="ag-act__b">
          {why && <p className="why">{why}</p>}
          {entry.kind === "read" ? <ReadBody entry={entry} /> : entry.kind === "grant" ? <GrantBody entry={entry} /> : <ChangeBody entry={entry} options={options} />}
        </div>
      )}
    </div>
  );
}

const nextLimit = (limit) => (limit < 100 ? 100 : Math.min(ACTIVITY_MAX, limit + 100));
const flip = (set, id) => { const next = new Set(set); if (!next.delete(id)) next.add(id); return next; };
const NONE = new Set();
const ONLY = "수정만 표시";

// 최근 활동 (#117.3 mock actSection): what the AI apps changed, read and were allowed to see. list: the
// newest `limit` of it (useAgentActivity), onLimit asks for more. changesOnly: without the lines of
// reading (#121), onChangesOnly(next) keeps the choice. active: the settings are open.
// onResult(ids) shows what an undo did, onClear asks to delete the records.
export default function ActivityList({ list, limit, onLimit, changesOnly, onChangesOnly, active, now, onResult, onClear }) {
  const [open, setOpen] = useState(NONE);
  const [fresh, setFresh] = useState(NONE);
  const focus = useAgentFocus();
  const home = useAgentHome();
  const { items, more, hidden, loaded, failed, limit: got } = list;
  const [undo, question, busy] = useAgentUndo();
  const timeFormat = useTimeFormat(), dateFormat = useDateFormat();
  const ref = useRef(null), head = useRef(null);
  const [height, setHeight] = useState(0);
  const options = { now, timeFormat, dateFormat, taskOf: (id) => home?.taskMap?.[id] };

  // 보기 on the notice: these changes open and marked, the first of them in view.
  useEffect(() => {
    if (!focus || !loaded || !active || got !== limit) return;
    const ids = focus.ids.filter((id) => items.some((entry) => entry.id === id));
    if (ids.length < focus.ids.length && more && limit < ACTIVITY_MAX) { onLimit(nextLimit(limit)); return; }
    clearAgentFocus();
    if (!ids.length) return;
    setOpen(new Set(ids));
    setFresh(new Set(ids));
    requestAnimationFrame(() => {
      const first = ref.current?.querySelector(".ag-act.fresh");
      const section = first?.closest(".settings-section");
      if (section && first === section.querySelector(".ag-act")) section.scrollIntoView?.({ block: "start" });
      else first?.scrollIntoView?.({ block: "center" });
    });
  }, [focus, loaded, active, items, more, limit, got, onLimit]);
  useEffect(() => { if (!active) { setOpen(NONE); setFresh(NONE); setHeight(0); } }, [active]);
  // The list gets shorter, but the switch must stay under the mouse: the page keeps enough height below it.
  const switchTo = (next) => {
    setHeight(Math.min(head.current.closest(".settings-section").offsetHeight, head.current.closest(".menu-content")?.clientHeight ?? 0));
    onChangesOnly(next);
  };

  const run = async (entry) => {
    setFresh(NONE);
    const result = await undo([entry.id]);
    if (!result) return;
    const sum = resultOf(result.changes);
    if (sum.kept.length || sum.restored) onResult([entry.id]);
  };
  let day = null;
  const tools = (
    <div className="ag-tools" ref={head}>
      <label className="ag-only">{ONLY}<Toggle label={ONLY} checked={changesOnly} onChange={switchTo} /></label>
      <SettingsButton variant="ghost" className="ag-sm" onClick={onClear}>기록 지우기</SettingsButton>
    </div>
  );
  return (
    <SettingsSection title="최근 활동" action={(items.length > 0 || hidden > 0) && tools} style={height ? { minHeight: height } : undefined}>
      {!loaded ? <SettingsCard className="ag-acts"><div className="ag-day"><Skeleton width={40} height={12} /></div>{[0, 1, 2].map((i) => <div key={i} className="ag-act__h"><Skeleton width={`${60 - i * 12}%`} /></div>)}</SettingsCard>
        : !items.length ? <div className="settings-empty">{failed ? "최근 활동을 불러오지 못했어요." : hidden ? `바꾼 활동이 없어요. ${ONLY}를 끄면 AI 앱이 읽은 기록이 보여요.` : "아직 활동이 없어요. AI 앱이 할 일을 읽거나 바꾸면 여기에 남아요."}</div>
          : (
            <>
              <div className="settings-card ag-acts" ref={ref}>
                {items.map((entry) => {
                  const name = dayText(entry.at, now), first = name !== day;
                  day = name;
                  // The next one to undo is the oldest of those that can be undone now.
                  const later = entry.first?.length ? items.filter((other) => entry.first.includes(other.id)).pop() : undefined;
                  return [
                    first && <div key={`day-${entry.id}`} className="ag-day">{name}</div>,
                    <ActivityRow key={entry.id} entry={entry} now={now} open={open.has(entry.id)} fresh={fresh.has(entry.id)} busy={!!busy} later={later} options={options}
                      onToggle={() => { setOpen((was) => flip(was, entry.id)); setFresh(NONE); }} onUndo={() => run(entry)} onHeld={() => setFresh(new Set(entry.first))} onResult={() => onResult([entry.id])} />,
                  ];
                })}
                {more && (limit < ACTIVITY_MAX ? <button type="button" className="ag-more" onClick={() => onLimit(nextLimit(limit))}>이전 기록 더 보기</button>
                  : <div className="ag-more ag-more--end">최근 {ACTIVITY_MAX}개까지만 보여 줘요</div>)}
              </div>
              <p className="settings-note">바꾸기 전 내용은 이 PC에만 암호화해서 14일 동안 둬요. 그동안 되돌릴 수 있어요.</p>
            </>
          )}
      {question}
    </SettingsSection>
  );
}
