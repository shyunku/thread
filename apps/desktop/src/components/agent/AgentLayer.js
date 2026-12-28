import "./agent.scss";
import "../UndoNotice.scss";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSecretSession } from "../../hooks/useSecretSession";
import { useHomeLayout } from "../../layouts/homeLayoutContext";
import { DIALOG_Z, openPopupCount, stopEvents, trapTab, usePopupLayer } from "../../molecules/pickers";
import { CloseIcon, TickIcon } from "../../molecules/pickers/icons";
import Toast from "../../molecules/Toast";
import {
  agentAction, agentError, clearAgentOpened, loadAgentView, sayAgent, setAgentHome, useAgentOpened, useAgentSaid, useAgentView,
} from "./agentStore";
import ChangeNotice from "./ChangeNotice";
import { shorten } from "./connectionText";
import RequestCard from "./RequestCard";
import RequestDialog, { nothingToAllow } from "./RequestDialog";
import ResultDialog from "./ResultDialog";
import useAgentCheck, { releaseTicket, withCheck } from "./useAgentCheck";

const requestKey = (request) => `${request.id}/${request.at}`;
// A question or a step dialog is on the screen already: nothing opens over it by itself.
const occupied = () => openPopupCount() > 0 || !!document.querySelector(".modal.active .step-dialog__scrim");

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

function SaidNotice() {
  const said = useAgentSaid();
  if (!said) return null;
  return createPortal(
    <div key={said.seq} className={`main-scope undo-notice plain in${said.over ? " over" : ""}`} role="status" aria-live="polite">
      <span className={`un-i${said.tone === "no" ? " no" : ""}`}>{said.tone === "no" ? <CloseIcon size={15} /> : <TickIcon size={15} strokeWidth={2.4} />}</span>
      <span>{said.text}</span>
    </div>,
    document.body
  );
}

// Requests for secret categories: the card, the small button and the dialog behind the user check.
function Requests({ categories, taskMap }) {
  const view = useAgentView();
  const { panelW } = useHomeLayout();
  const opened = useAgentOpened();
  const [ask, checkElement] = useAgentCheck();
  const [later, setLater] = useState(() => new Set());
  const [open, setOpen] = useState(null); // { key, check }
  const [busy, setBusy] = useState(false);
  const nothing = useMemo(() => !Object.values(categories ?? {}).some((category) => category?.secret), [categories]);

  const connectionOf = (request) => view.connections.find((connection) => connection.id === request.id);
  const requests = view.requests.filter(connectionOf);
  const current = open && requests.find((request) => requestKey(request) === open.key);
  const waiting = requests.find((request) => !later.has(requestKey(request)));
  const shown = waiting ?? requests[0];
  const spec = (request) => ({ purpose: "request", connection: request.id, why: "비밀 카테고리 요청을 보려면 확인이 필요해요." });

  const close = useCallback(() => setOpen((was) => { releaseTicket(was?.check?.ticket); return null; }), []);
  // Answered, cut or locked meanwhile.
  const gone = !!open && !current;
  useEffect(() => { if (gone) close(); }, [gone, close]);

  const fold = (request) => setLater((was) => new Set(was).add(requestKey(request)));
  const start = async (request) => {
    if (busy) return;
    if (nothing) { setOpen({ key: requestKey(request), check: null }); return; }
    setBusy(true);
    const check = await ask(spec(request));
    setBusy(false);
    if (check) setOpen({ key: requestKey(request), check });
  };
  const answer = async (request, kind, ids = []) => {
    if (busy) return;
    const { name } = connectionOf(request), allow = kind === "allow";
    const send = (check) => agentAction("answer", { id: request.id, answer: kind, ...(allow ? { categories: ids, ticket: check.ticket } : {}) });
    setBusy(true);
    try {
      if (allow) {
        const result = await withCheck(ask, spec(request), send, open?.check);
        if (!result) return;
        if (result.check !== open?.check) releaseTicket(result.check.ticket);
      } else await send();
      close();
      if (allow) sayAgent(`비밀 카테고리 ${ids.length}개를 허용했어요. 설정 > 앱 연결에서 끌 수 있어요.`);
      if (kind === "deny") sayAgent("요청을 거절했어요. 1시간 동안은 다시 묻지 않아요.", "no");
      if (kind === "never") sayAgent(`앞으로 ${shorten(name, 18)}의 요청을 받지 않아요. 설정에서 다시 켤 수 있어요.`, "no");
    } catch (error) {
      if (error?.message !== "VAULT_LOCKED") Toast.error(agentError(error?.message));
      void loadAgentView();
    } finally {
      setBusy(false);
    }
  };

  // The Windows notification was pressed: straight to the check, unless something else is open.
  useEffect(() => {
    if (!opened || !view.loaded) return;
    clearAgentOpened();
    const request = requests.find((item) => item.id === opened);
    if (!request) return;
    setLater((was) => { const next = new Set(was); next.delete(requestKey(request)); return next; });
    if (!occupied()) void start(request);
    // Only when a notification was pressed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, view.loaded]);

  const dismiss = () => {
    if (nothingToAllow(categories, connectionOf(current))) return void answer(current, "done");
    fold(current);
    close();
  };

  return (
    <>
      {shown && !current && (
        <RequestCard name={connectionOf(shown).name} width={Math.min(360, panelW || 320) - 40} folded={!waiting && !nothing} nothing={nothing} busy={busy}
          onOpen={() => start(shown)} onLater={() => fold(shown)} onDeny={() => answer(shown, "deny")} onDone={() => answer(shown, "done")} />
      )}
      {current && (
        <DialogHost onClose={dismiss}>
          <RequestDialog connection={connectionOf(current)} request={current} categories={categories} taskMap={taskMap} busy={busy}
            onAnswer={(kind, ids) => answer(current, kind, ids)} onDismiss={dismiss} />
        </DialogHost>
      )}
      {checkElement}
    </>
  );
}

// What the main screen has of the AI apps connected from outside (#117.3): the notice of a change, the
// request for secret categories, the app's own short line after an answer, and the undo result. It
// also lends the settings window the tasks, the categories and the lock of the secret ones.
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
      <SaidNotice />
      <Requests categories={categories} taskMap={taskMap} />
      {result && <DialogHost onClose={() => setResult(null)}><ResultDialog ids={result} onClose={() => setResult(null)} /></DialogHost>}
    </>
  );
}
