import "./AskWindow.scss";
import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CheckCard, SettingsButton } from "../../modals/settings/SettingsUI";
import {
  AlertIcon, CloseIcon, EyeIcon, PencilIcon, PlusIcon, ShieldIcon, TickIcon, TrashIcon, UndoIcon,
} from "../../molecules/pickers/icons";
import { migratePrefs } from "../../store/prefsSlice";
import { shortDate } from "../../utils/dateFormat";
import IpcSender from "../../utils/IpcSender";
import { TooltipLayer } from "../Tooltip";
import { agentCall } from "./agentStore";

// Thread's small window that asks for an AI app (#117.6, main electron/agent/agentAsk.js and
// agentAskWindow.js; docs/designs/pc-2.8.0-agent-approval-mock.html). A page of its own (#/agent-ask)
// without the store: it knows one question and what main answers to a press. Main makes the texts and
// decides; the window closes when nothing is left to ask.

// It comes up by itself, maybe right under the pointer, and its buttons change: a press this soon was
// meant for what was there.
export const ARMED_MS = 500;
const ICONS = { add: PlusIcon, edit: PencilIcon, done: TickIcon, delete: TrashIcon, undo: UndoIcon, read: EyeIcon };
const SAYS = { busy: "잠시 뒤에 다시 해 주세요.", wrong: "비밀번호가 맞지 않아요.", failed: "본인 확인을 하지 못했어요." };

// The date style of the settings, as redux-persist stored it.
export function storedPrefs() {
  try { return migratePrefs(JSON.parse(JSON.parse(localStorage.getItem("persist:root")).prefs)); } catch { return migratePrefs(null); }
}

function Items({ view, prefs }) {
  const Icon = ICONS[view.icon] ?? EyeIcon;
  if (!view.items.length) return null;
  return (
    <div className={`aw-list ${view.icon}`}>
      {view.items.map(({ title, due, category }, i) => (
        <div key={i}>
          <Icon size={14} />
          <span className={`nm${title === null ? " hid" : ""}`} data-tip={title || undefined}>{title === null ? `비밀 ${category ? "카테고리" : "할 일"}` : title}</span>
          {due !== undefined && <small>{due ? shortDate(due, Date.now(), prefs) : "날짜 없음"}</small>}
        </div>
      ))}
      {view.more > 0 && <div className="more">외 {view.more}개</div>}
    </div>
  );
}

function Categories({ list, picked, busy, onPick }) {
  return (
    <div className="aw-cats">
      {list.map(({ id, title, color, had }) => (
        <CheckCard key={id} checked={had || picked.includes(id)} disabled={busy || had} onChange={(on) => onPick(on ? [...picked, id] : picked.filter((one) => one !== id))}>
          <span className="sh" style={{ color: color || undefined }}><ShieldIcon size={15} /></span>
          <span className="nm" data-tip={title}>{title}</span>
          {had && <small>이미 허용함</small>}
        </CheckCard>
      ))}
    </div>
  );
}

// On a low screen the lists give way: main makes the window no higher than this (agentAskWindow.js bounds).
const highest = () => (window.screen?.availHeight > 300 ? window.screen.availHeight - 36 : undefined);
const FRESH = { offer: null, picked: [], password: null, typed: "", error: null, busy: false };

function Question() {
  const [view, setView] = useState(null);
  const [state, setState] = useState(FRESH);
  const [prefs] = useState(storedPrefs);
  const box = useRef(null);
  const seen = useRef({ id: null, since: 0, height: 0 });
  const patch = (next) => setState((was) => ({ ...was, ...next }));

  const load = useCallback(() => agentCall("ask").then((next) => {
    if (next && next.id !== seen.current.id) {
      seen.current = { ...seen.current, id: next.id, since: performance.now() };
      setState(FRESH);
    } else if (next?.kind === "secret") {
      // The categories as they are now, or none: the check was too long ago.
      const { categories } = next, free = new Set((categories ?? []).filter((category) => !category.had).map((category) => category.id));
      setState((was) => (!was.offer ? was : categories ? { ...was, offer: categories, picked: was.picked.filter((id) => free.has(id)) } : FRESH));
    }
    if (next) setView(next);
  }, () => {}), []);
  useEffect(() => {
    void load();
    return IpcSender.agent?.onAsk?.(load);
  }, [load]);

  // Main sizes the window to the page, and shows it with the first size.
  const measure = useCallback(() => {
    const height = box.current?.offsetHeight;
    if (!height || height === seen.current.height) return;
    if (!seen.current.height) seen.current.since = performance.now();
    seen.current.height = height;
    agentCall("askSize", height).catch(() => {});
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    if (!view || !box.current || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [view, measure]);

  const { offer, picked, password, typed, error, busy } = state, secret = view?.kind === "secret";
  const buttons = offer ? "pick" : password ? "password" : "ask", escape = useRef(null), field = useRef(null);
  useLayoutEffect(() => { seen.current.since = performance.now(); }, [buttons]);
  // Of the whole window: nothing in it has the focus when it was only clicked.
  useEffect(() => {
    const onKeyDown = (event) => { if (event.key === "Escape") escape.current?.(); };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
  // A wrong password is typed over.
  useEffect(() => { if (error && !busy) field.current?.select(); }, [error, busy]);
  escape.current = null;
  if (!view) return null;

  const answer = async (kind, more = {}) => {
    if (busy || performance.now() - seen.current.since < ARMED_MS) return;
    const { id } = view;
    patch({ busy: true, error: null });
    try {
      const reply = await agentCall("answerAsk", { id, answer: kind, ...more });
      // Done: the window goes, or the next question comes with the event.
      if (seen.current.id !== id || reply.done) return;
      if (reply.categories) patch({ ...FRESH, offer: reply.categories });
      else if (reply.password) patch({ busy: false, password: kind, typed: "" });
      else patch({ busy: false, error: SAYS[Object.keys(SAYS).find((key) => reply[key])] ?? null });
    } catch (failure) {
      if (seen.current.id === id && failure?.message !== "VAULT_LOCKED") patch({ busy: false, error: "처리하지 못했어요. 다시 해 주세요." });
    }
  };
  const later = () => answer("later");
  const check = () => { if (typed) void answer(password, { password: typed }); };

  let title = view.title, note = view.note, body, foot;
  const deny = <SettingsButton variant="ghost" className="ag-sm" disabled={busy} onClick={() => answer("deny")}>거절</SettingsButton>;
  const ok = <><span /><SettingsButton variant="primary" className="ag-sm" disabled={busy} onClick={() => answer("done")}>확인</SettingsButton></>;
  if (offer) {
    const free = offer.filter((category) => !category.had);
    title = !offer.length ? "보여 줄 비밀 카테고리가 없어요" : free.length ? "보여 줄 비밀 카테고리를 골라 주세요" : "이미 모두 볼 수 있어요";
    note = !offer.length ? "지금은 비밀 카테고리가 없어서 보여 줄 것이 없어요." : `직접 끌 때까지 ${view.name}에 계속 보여요. 고른 카테고리의 할 일은 AI 앱을 만든 회사로 전송돼요.`;
    if (offer.length) body = <Categories key={view.id} list={offer} picked={picked} busy={busy} onPick={(next) => patch({ picked: next })} />;
    foot = !free.length ? ok : (
      <>
        {deny}
        <span />
        <SettingsButton variant="primary" className="ag-sm" disabled={busy || !picked.length} onClick={() => answer("allow", { categories: picked })}>{picked.length ? `${picked.length}개 허용` : "허용"}</SettingsButton>
      </>
    );
  } else if (secret) {
    note = "본인 확인을 하고 보여 줄 카테고리를 골라요.";
    body = (
      <div className="aw-why">
        <small>{view.reason ? "AI가 쓴 이유 · Thread가 확인한 내용이 아니에요" : "AI가 쓴 이유"}</small>
        <span className={view.reason ? undefined : "none"}>{view.reason || "AI가 이유를 적지 않았어요."}</span>
      </div>
    );
    foot = <>{deny}<span /><SettingsButton variant="primary" className="ag-sm" disabled={busy} onClick={() => answer("check")}>확인하기</SettingsButton></>;
  } else {
    body = <Items key={view.id} view={view} prefs={prefs} />;
    foot = (
      <>
        {deny}
        <span />
        <SettingsButton className="ag-sm" disabled={busy} data-tip={view.always} onClick={() => answer("always")}>계속 허용</SettingsButton>
        <SettingsButton variant="primary" className="ag-sm" disabled={busy} onClick={() => answer("once")}>이번만 허용</SettingsButton>
      </>
    );
  }
  if (password) {
    foot = (
      <>
        <SettingsButton variant="ghost" className="ag-sm" disabled={busy} onClick={() => patch({ password: null, typed: "", error: null })}>취소</SettingsButton>
        <span />
        <SettingsButton variant="primary" className="ag-sm" disabled={busy || !typed} onClick={check}>확인</SettingsButton>
      </>
    );
  }
  escape.current = () => {
    if (busy) return;
    if (password) patch({ password: null, typed: "", error: null });
    else void later();
  };
  return (
    <div className="aw-room">
      <div ref={box} className="main-scope aw" style={{ maxHeight: highest() }} role="dialog" aria-label="Thread 권한 요청" aria-busy={busy}>
        <div className="aw-h">
          <img src={process.env.PUBLIC_URL + "/logo192.png"} alt="" />
          Thread
          <button type="button" className="no-auto-hover" aria-label="나중에" data-tip="나중에" disabled={busy} onClick={later}><CloseIcon size={14} /></button>
        </div>
        <div className="aw-b">
          <b>{title}</b>
          {note && <p>{note}</p>}
          {body}
          {view.late && !offer && <div className="aw-late"><AlertIcon size={13} /><span>AI 앱은 더 기다리지 않아요. 허용한 뒤 다시 시켜 주세요.</span></div>}
          {password && (
            <input ref={field} type="password" className={error ? "bad" : undefined} autoFocus autoComplete="off" placeholder="보관함 비밀번호" aria-label="보관함 비밀번호" value={typed} readOnly={busy}
              onChange={(event) => patch({ typed: event.target.value, error: null })} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) check(); }} />
          )}
          {error && <p className="err" role="alert">{error}</p>}
          <div className="aw-f">{foot}</div>
        </div>
      </div>
      <TooltipLayer />
    </div>
  );
}

// A page that cannot be drawn would leave a window that nobody sees: main makes another one.
export default class AskWindow extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { agentCall("askSize", 0).catch(() => {}); }
  render() { return this.state.failed ? null : <Question />; }
}
