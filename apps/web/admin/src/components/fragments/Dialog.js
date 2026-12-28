import { useEffect, useRef } from "react";

// The keyboard stays inside while it is open, and goes back to where it was afterwards.
export default function Dialog({ title, onClose, children }) {
  const box = useRef(null);
  const opener = useRef(document.activeElement); // before an autofocused input takes the focus
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // An autofocused input inside keeps the focus.
    if (!box.current.contains(document.activeElement)) box.current.focus();
    const onKeyDown = (event) => {
      if (event.key === "Escape") close.current();
      if (event.key !== "Tab") return;
      event.preventDefault();
      const stops = [...box.current.querySelectorAll("button, input, a[href]")].filter((element) => !element.disabled);
      const at = stops.indexOf(document.activeElement); // -1: on the window itself, or behind it after a click there
      const next = event.shiftKey ? (at > 0 ? at - 1 : stops.length - 1) : (at + 1) % stops.length;
      stops[next]?.focus();
    };
    const openedBy = opener.current;
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (openedBy?.isConnected) openedBy.focus();
    };
  }, []);
  return (
    <div className="scrim">
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={box}>
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}
