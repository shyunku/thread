import "./agent.scss";
import "../UndoNotice.scss";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSecretSession } from "../../hooks/useSecretSession";
import { DIALOG_Z, stopEvents, trapTab, usePopupLayer } from "../../molecules/pickers";
import { loadAgentView, setAgentHome } from "./agentStore";
import ChangeNotice from "./ChangeNotice";
import ResultDialog from "./ResultDialog";

// A step dialog over the whole window below the title bar, one of the main screen's popups: it keeps
// the keys of the list and takes Esc. The settings have their own place for a step dialog.
function DialogHost({ onClose, children }) {
  const ref = useRef(null);
  usePopupLayer(ref, { onEscape: onClose, zBase: DIALOG_Z });
  return createPortal(
    <div ref={ref} className="main-scope ag-host" {...stopEvents({ onKeyDown: (event) => trapTab(event, ref.current) })}>{children}</div>,
    document.body
  );
}

// What the main screen has of the AI apps connected from outside (#117.3): the notice of a change and the
// undo result. It also lends the settings window the tasks, the categories and the lock of the secret
// ones. What an AI app asks for has a window of its own (AskWindow.js).
export default function AgentLayer({ categories, taskMap }) {
  const { unlocked, unlock } = useSecretSession();
  const [result, setResult] = useState(null); // the ids whose undo result is shown
  const openSecret = useCallback(() => unlock({}), [unlock]);
  // Before the paint: nothing drawn with the lock open may stay after it closed.
  useLayoutEffect(() => {
    setAgentHome({ categories: categories ?? {}, taskMap: taskMap ?? {}, secretOpen: unlocked, openSecret });
  }, [categories, taskMap, unlocked, openSecret]);
  useEffect(() => {
    void loadAgentView();
    return () => setAgentHome(null);
  }, []);
  return (
    <>
      <ChangeNotice onResult={setResult} />
      {result && <DialogHost onClose={() => setResult(null)}><ResultDialog ids={result} onClose={() => setResult(null)} /></DialogHost>}
    </>
  );
}
