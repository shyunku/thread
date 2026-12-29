import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { osAuthName } from "../../hooks/useSecretSession";
import { DIALOG_Z, stopEvents, usePopupLayer } from "../../molecules/pickers";
import "../../molecules/pickers/pickers.scss";

// While the system's own window asks who is there (#117.6): it says why itself, so here is only the
// dimmed app behind it. Keys and clicks go nowhere, the second press of a double click too, and the
// focus goes back when it is over.
export default function SystemCheck() {
  const ref = useRef(null);
  const [opener] = useState(() => document.activeElement);
  usePopupLayer(ref, { onEscape: () => {}, zBase: DIALOG_Z });
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
    return () => { if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true }); };
  }, [opener]);
  return createPortal(
    <div ref={ref} className="main-scope no-auto-hover tp-dialog-wrap ag-system" role="status" aria-label={`${osAuthName()}에서 본인 확인을 기다리는 중`} aria-busy="true" tabIndex={-1}
      {...stopEvents({ onKeyDown: (event) => event.preventDefault() })}>
      <div className="tp-scrim" />
    </div>,
    document.body
  );
}
