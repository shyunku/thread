import "./agent.scss";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { subjectParticle } from "../../molecules/pickers";
import { CloseIcon, PlugIcon, UndoIcon } from "../../molecules/pickers/icons";
import { LEAVE_TIME } from "../useUndoNotice";
import { canUndo, noticeText, resultOf, resultText } from "./activityText";
import { ACTIVITY_MAX, onAgentChanges, showAgentChanges, useAgentActivity, useAgentSeen } from "./agentStore";
import Headline from "./Headline";
import useAgentUndo from "./useAgentUndo";

export const NOTICE_TIME = 10000;
const byKeyboard = (element) => { try { return element.matches(":focus-visible"); } catch { return false; } };

// "Claude Code가 할 일 3개를 추가했어요 · 보기 · 되돌리기" (#117.3 mock agNoteHtml): one notice for
// everything AI apps changed since the window was last seen. It stays 10 s from when the user can
// see it, waits while the pointer or the focus is on it, and goes when nothing in it can be taken
// back any more. After 되돌리기 it says what that did, and then shows what is left: changes that came
// while it ran, and those that could not be taken back yet. onResult(ids) opens the result dialog.
export default function ChangeNotice({ onResult }) {
  const [shown, setShown] = useState(null); // { ids, seq, done?: { text, more }, rest?: ids not told of yet }
  const [leaving, setLeaving] = useState(false);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false); // by the keyboard
  const left = useRef(NOTICE_TIME);
  const seen = useAgentSeen();
  const [undo, question, busy] = useAgentUndo();
  const ids = shown?.ids ?? null;
  const { items, loaded, failed, key } = useAgentActivity({ ids: ids ?? [], active: !!ids && !shown.done });
  const standing = items.filter(canUndo);
  const done = shown?.done ?? null;
  const seq = shown?.seq ?? 0;

  const drop = useCallback(() => {
    setShown((was) => (was?.done && was.rest.length ? { ids: was.rest, seq: was.seq + 1 } : null));
    setLeaving(false); setHover(false); setFocused(false);
  }, []);
  useEffect(() => onAgentChanges(({ added }) => {
    if (!added.length) return;
    setLeaving(false);
    setShown((was) => ({ ids: [...new Set([...added, ...((was?.done ? was.rest : was?.ids) ?? [])])].slice(0, ACTIVITY_MAX), seq: (was?.seq ?? 0) + 1 }));
  }), []);

  // Taken back somewhere else (the settings, the AI app itself) or changed by the user since.
  const empty = !!ids && !done && loaded && key === ids.join() && !standing.length;
  useEffect(() => { if (empty) drop(); }, [empty, failed, drop]);

  const visible = !!done || standing.length > 0;
  const running = visible && seen && !hover && !focused && !busy && !question && !leaving;
  useEffect(() => { left.current = NOTICE_TIME; }, [seq]);
  useEffect(() => {
    if (!running) return undefined;
    const since = Date.now(), timer = setTimeout(() => setLeaving(true), Math.max(0, left.current));
    return () => { clearTimeout(timer); left.current -= Date.now() - since; };
  }, [running, seq]);
  useEffect(() => {
    if (!leaving) return undefined;
    const timer = setTimeout(drop, LEAVE_TIME);
    return () => clearTimeout(timer);
  }, [leaving, drop]);

  const takeBack = async () => {
    const asked = standing, askedIds = asked.map((entry) => entry.id), over = items.filter((entry) => !canUndo(entry)), result = await undo(askedIds);
    if (!result) return;
    // One the user had changed completely in the meantime was left as it is.
    const kept = asked.filter((entry) => result.skipped?.some((item) => item.id === entry.id && item.code === "CHANGE_FINISHED")).map((entry) => ({ ...entry, state: "finished" }));
    const sum = resultOf([...result.changes, ...kept]), settled = new Set([...over, ...result.changes, ...kept].map((entry) => entry.id));
    setFocused(false); // the button it was on is gone
    setShown((was) => {
      // Closed while it ran: what was asked for and is still there counts all the same.
      const rest = (was?.ids ?? askedIds).filter((id) => !settled.has(id));
      return { ids: askedIds, seq: (was?.seq ?? 0) + 1, rest, done: { text: resultText(sum, !rest.length), more: sum.kept.length > 0 || sum.restored } };
    });
  };

  if (!visible) return question;
  const line = done ? null : noticeText(standing);
  return (
    <>
      {createPortal(
        <div className={`main-scope no-auto-hover ag-note ${leaving ? "out" : "in"}`} role="status" aria-live="polite"
          onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
          onFocus={(event) => setFocused(byKeyboard(event.target))} onBlur={() => setFocused(false)}>
          {done ? <UndoIcon size={15} /> : <PlugIcon size={16} />}
          {done ? <span className="tx">{done.text}</span> : (
            <span className="tx"><b data-tip={line.who}>{line.who}</b><span className="ac">{subjectParticle(line.who)}&nbsp;<Headline line={line} /></span></span>
          )}
          {done ? done.more && <button type="button" className="u" onClick={() => { onResult(ids); drop(); }}>결과 보기</button> : (
            <>
              <button type="button" onClick={() => { showAgentChanges(standing.map((entry) => entry.id)); drop(); }}>보기</button>
              <button type="button" className="u" disabled={!!busy} onClick={takeBack}>되돌리기</button>
            </>
          )}
          <button type="button" className="x" aria-label="닫기" data-tip="닫기" onClick={() => setLeaving(true)}><CloseIcon size={15} /></button>
          {!done && <i key={seq} className={running ? undefined : "paused"} aria-hidden="true" />}
        </div>,
        document.body
      )}
      {question}
    </>
  );
}
