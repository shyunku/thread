import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openPopupCount } from "molecules/pickers";

// The undo notice (#107.11, mock .undo-toast): one at a time; a new action replaces it (the one
// before can no longer be undone). It leaves after NOTICE_TIME, right after an undo, and when the
// user unchecks the very task or subtask it says was completed. LEAVE_TIME is its way out.
export const NOTICE_TIME = 5000;
export const LEAVE_TIME = 160;

const isEditable = (el) =>
  el instanceof Element && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
// The quick add field with nothing typed (#114.5): after an AI add the focus stays in it, and Ctrl+Z
// there has no text to take back, so it reaches that add's notice.
const isEmptyQuickAdd = (el) => el instanceof HTMLInputElement && el.hasAttribute("data-quick-add") && el.value === "";
// Ctrl+Z (Meta+Z on macOS); the code also matches the Korean layout.
const isUndoKey = (event) =>
  (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey &&
  (event.code === "KeyZ" || event.key?.toLowerCase() === "z");

// The end of an entry's undo, once (the photos' purge waits for it).
function end(e) {
  if (!e || e.ended) return;
  e.ended = true;
  try { e.onEnd?.(e.used); } catch { /* the caller's */ }
}

// Returns { notice, show, undo, dismissDone, clear }.
// - show({ kind: "done" | "del" | "add" | "photo", name, count, target: { tid, sid }, secret, over, undo }) shows it for
//   a change just sent and returns settle(ok) for that change's answer: a refused change takes
//   the notice away, and an undo pressed before the answer waits for it (it runs only once the
//   change went through). Without `undo` the notice has no 되돌리기. `over`: it shows over the photo
//   windows and the settings (a photo deleted there), and Ctrl+Z works over them too. `onEnd(used)`
//   runs once when the notice is over: it left, another replaced it, it was cleared, or 되돌리기
//   was pressed (used true).
// - undo() takes the shown change back, once.
// - dismissDone(tid, sid) lets it go when that task (or subtask) is unchecked by hand.
// - clear(which, { cancel }) drops it at once, without the way out (the lock closed, another
//   vault); with cancel (the default) an undo still waiting for its change's answer never runs.
export default function useUndoNotice() {
  const [notice, setNotice] = useState(null); // { seq, kind, name, canUndo, leaving }
  const entry = useRef(null);
  const timer = useRef(null);
  const seq = useRef(0);
  // Undos pressed before their change was answered (they run once it is).
  const waiting = useRef(new Set());
  const cancelWaiting = useCallback(() => {
    waiting.current.forEach((e) => { e.wanted = false; });
    waiting.current.clear();
  }, []);

  const drop = useCallback(() => {
    clearTimeout(timer.current);
    end(entry.current);
    entry.current = null;
    setNotice(null);
  }, []);
  const leave = useCallback((e) => {
    if (entry.current !== e || e.leaving) return;
    e.leaving = true;
    end(e);
    clearTimeout(timer.current);
    setNotice((n) => (n?.seq === e.seq ? { ...n, leaving: true } : n));
    timer.current = setTimeout(() => entry.current === e && drop(), LEAVE_TIME);
  }, [drop]);

  const show = useCallback(({ kind, name, count = 1, target = {}, secret = false, over = false, undo = null, onEnd = null }) => {
    clearTimeout(timer.current);
    end(entry.current);
    const e = { seq: ++seq.current, kind, target, secret, undo, onEnd, ok: false, wanted: false, used: false, leaving: false, ended: false };
    entry.current = e;
    setNotice({ seq: e.seq, kind, name: name ?? "", count, over, canUndo: !!undo, leaving: false });
    timer.current = setTimeout(() => leave(e), NOTICE_TIME);
    return (ok) => {
      waiting.current.delete(e);
      if (!ok) {
        e.wanted = false;
        if (entry.current === e) drop();
        return;
      }
      e.ok = true;
      if (e.wanted) {
        e.wanted = false;
        e.undo();
      }
    };
  }, [leave, drop]);

  const undo = useCallback(() => {
    const e = entry.current;
    if (!e || e.leaving || e.used || !e.undo || e.ended) return;
    e.used = true;
    if (e.ok) e.undo();
    else {
      e.wanted = true;
      waiting.current.add(e);
    }
    leave(e);
  }, [leave]);

  const dismissDone = useCallback((tid, sid = null) => {
    const e = entry.current;
    if (e?.kind === "done" && e.target.tid === tid && (e.target.sid ?? null) === sid) leave(e);
  }, [leave]);

  const clear = useCallback((which, { cancel = true } = {}) => {
    if (cancel) cancelWaiting();
    const e = entry.current;
    if (e && (!which || which(e))) drop();
  }, [drop, cancelWaiting]);

  useEffect(() => () => {
    clearTimeout(timer.current);
    cancelWaiting();
    end(entry.current);
  }, [cancelWaiting]);

  // Ctrl+Z while it can be undone; text fields keep their own undo (but an AI add's notice takes it
  // in the empty quick add field), and an open popup, dialog or modal keeps the keys (an `over`
  // notice: only popups other than the photo windows).
  const armed = !!notice && notice.canUndo && !notice.leaving;
  const over = !!notice?.over;
  const kind = notice?.kind ?? null;
  useEffect(() => {
    if (!armed) return undefined;
    const onKey = (event) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || !isUndoKey(event)) return;
      const field = isEditable(event.target) ? event.target : isEditable(document.activeElement) ? document.activeElement : null;
      if (field && !(kind === "add" && isEmptyQuickAdd(field))) return;
      if (over) {
        if (openPopupCount() > document.querySelectorAll("[data-photo-layer]").length) return;
      } else if (openPopupCount() > 0 || document.querySelector(".modal.active")) return;
      event.preventDefault();
      undo();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [armed, over, kind, undo]);

  return useMemo(() => ({ notice, show, undo, dismissDone, clear }), [notice, show, undo, dismissDone, clear]);
}
