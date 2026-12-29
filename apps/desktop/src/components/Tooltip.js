import { Children, cloneElement, isValidElement, useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { LockIcon, TickIcon } from "molecules/pickers/icons";
import "./Tooltip.scss";

// One shared tooltip for the whole window (#102). Any element with a non-empty `data-tip`
// gets it: shown 250ms after the pointer rests on it or keyboard focus reaches it, under the
// element (above it when it would cross the window bottom), kept inside the window.
// With `data-tip-groups` as well it shows groups of short rows in place of the text, as JSON:
// [{ kind: "ok" | "left", head, rows: [{ text, why?, hidden? }] }].
// Mount <TooltipLayer/> once.
export const TOOLTIP_DELAY = 250;
const GAP = 8; // between the element and the tip
const EDGE = 4; // minimum distance from the window edges
export const TOOLTIP_FADE = 200; // a little longer than the fade of Tooltip.scss
const HIDE_EVENT = "thread:tooltip-hide";

// Hides the tip now, e.g. when a drag starts.
export function hideTooltip() {
  window.dispatchEvent(new Event(HIDE_EVENT));
}

// Where the tip goes for an element rect, a tip size and the window size.
export function placeTooltip(rect, size, view) {
  const up = rect.bottom + GAP + size.height > view.height - EDGE;
  const centred = rect.left + rect.width / 2 - size.width / 2;
  const left = Math.max(EDGE, Math.min(view.width - size.width - EDGE, centred));
  const side = up ? rect.top - GAP - size.height : rect.bottom + GAP;
  // A tall element near the top fits neither way; keep the tip inside the window anyway.
  const top = Math.max(EDGE, Math.min(view.height - size.height - EDGE, side));
  return { left, top, up };
}

function focusVisible(el) {
  try { return el.matches(":focus-visible"); } catch { return false; }
}

function Group({ group: { kind, head, rows } }) {
  return (
    <div className="tip-g">
      <div className={`tip-h ${kind}`}>{kind === "ok" ? <TickIcon size={12} strokeWidth={2.4} /> : <LockIcon size={12} />}{head}</div>
      <ul>{rows.map((row, i) => <li key={i}><span className={row.hidden ? "hid" : "nm"}>{row.text}</span>{row.why && <small>{row.why}</small>}</li>)}</ul>
    </div>
  );
}

export function TooltipLayer() {
  const tipRef = useRef(null), textRef = useRef(null);
  const [groups, setGroups] = useState(null);

  useEffect(() => {
    const tip = tipRef.current, text = textRef.current;
    let target = null, timer = 0, emptying = 0, observer = null, drawn = "";

    // Only on a real change: the tip lives in body too, so rewriting it would re-trigger the observer.
    const fill = (words = "", wanted = "") => {
      if (text.textContent !== (wanted ? "" : words)) text.textContent = wanted ? "" : words;
      if (wanted === drawn) return;
      drawn = wanted;
      tip.classList.toggle("groups", !!wanted);
      flushSync(() => setGroups(wanted ? JSON.parse(wanted) : null));
    };

    const hide = () => {
      clearTimeout(timer);
      observer?.disconnect();
      observer = null;
      target = null;
      tip.classList.remove("on");
      // The name of a secret task must not stay in the page; while the tip fades it still has its text.
      clearTimeout(emptying);
      if (tip.textContent) emptying = setTimeout(fill, TOOLTIP_FADE);
    };
    const place = () => {
      if (!target) return;
      const { left, top, up } = placeTooltip(target.getBoundingClientRect(),
        { width: tip.offsetWidth, height: tip.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight });
      tip.classList.toggle("up", up);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    };
    const show = () => {
      if (!target?.isConnected) return hide();
      clearTimeout(emptying);
      fill(target.dataset.tip, target.dataset.tipGroups);
      place();
      tip.classList.add("on");
      // Labels that change while shown (e.g. 중요로 표시 → 중요 해제) update in place; a target that
      // is removed or re-mounted (row deleted, sync re-render, regrouping) takes the tip with it.
      observer = new MutationObserver(() => {
        if (!target?.isConnected || !target.dataset.tip) return hide();
        fill(target.dataset.tip, target.dataset.tipGroups);
        place();
      });
      observer.observe(target, { attributes: true, attributeFilter: ["data-tip", "data-tip-groups"] });
      observer.observe(document.body, { childList: true, subtree: true });
    };
    const schedule = (el) => {
      target = el;
      timer = setTimeout(show, TOOLTIP_DELAY);
    };
    const onOver = (event) => {
      const el = event.target instanceof Element ? event.target.closest("[data-tip]") : null;
      if (el === target) return;
      hide();
      // No tips while a button is held (drags, selections).
      if (!el || !el.dataset.tip || event.buttons) return;
      schedule(el);
    };
    // Keyboard focus shows the tip as hover does (the old tooltip used :focus-within). A mouse
    // click on a button is not :focus-visible, so clicks do not bring the tip back.
    const onFocusIn = (event) => {
      const el = event.target instanceof Element ? event.target.closest("[data-tip]") : null;
      if (!el || !el.dataset.tip || el === target || !focusVisible(event.target)) return;
      hide();
      schedule(el);
    };
    const onFocusOut = (event) => {
      if (target && target.contains(event.target) && !target.contains(event.relatedTarget)) hide();
    };
    // Leaving the window or the document.
    const onOut = (event) => { if (!event.relatedTarget) hide(); };
    const onKey = (event) => { if (event.key === "Escape") hide(); };

    document.addEventListener("mouseover", onOver);
    document.addEventListener("mouseout", onOut);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("mousedown", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("wheel", hide, { capture: true, passive: true });
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    window.addEventListener(HIDE_EVENT, hide);
    return () => {
      hide();
      clearTimeout(emptying);
      document.removeEventListener("mouseover", onOver);
      document.removeEventListener("mouseout", onOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("mousedown", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("wheel", hide, { capture: true });
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
      window.removeEventListener(HIDE_EVENT, hide);
    };
  }, []);

  // Screen readers keep using each control's own aria-label, so the tip itself is hidden from them.
  return createPortal(
    <div ref={tipRef} className="thread-tooltip" aria-hidden="true"><span ref={textRef} />{groups?.map((group) => <Group key={group.kind} group={group} />)}</div>,
    document.body,
  );
}

// Convenience wrapper: <Tooltip label="설정"><button aria-label="설정">…</button></Tooltip>
// puts the label on the child as data-tip. Adds no element of its own.
export default function Tooltip({ label, children }) {
  const child = Children.only(children);
  return isValidElement(child) ? cloneElement(child, { "data-tip": label || undefined }) : child;
}
