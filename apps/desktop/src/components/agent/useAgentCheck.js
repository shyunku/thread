import { createElement, useCallback, useEffect, useRef, useState } from "react";
import ConfirmDialog from "molecules/pickers/ConfirmDialog";
import Toast from "molecules/Toast";
import { SLOW_ANSWER_MS } from "../../hooks/useSecretSession";
import { agentCall, agentError, useAgentView } from "./agentStore";

// The user check of the app connections (#117.3), asked the way useSecretSession asks: the way the
// vault opens, a waiting dialog when the vault answers late, and the password in the same dialog.
// Main does the check itself and gives a ticket for the one purpose.

const BUSY = "잠시 뒤에 다시 해 주세요.";
const WRONG = "비밀번호가 맞지 않아요.";
const FAILED = "본인 확인을 하지 못했어요.";
const isBusy = (data) => data?.code === "BUSY" || data?.code === "OS_AUTH_BUSY" || data?.code === "VAULT_BUSY";
const methodOf = (data) => (data?.osAvailable ? "os" : data?.passwordAvailable ? "password" : null);

export const releaseTicket = (ticket) => { if (ticket) agentCall("release", ticket).catch(() => {}); };

// Returns [ask, element]. ask({ purpose, connection?, why }) resolves to { ticket, newId? }, or null when
// the user cancelled, the check failed (said in a toast) or Thread was locked. One check at a time.
export default function useAgentCheck() {
  const [dialog, setDialog] = useState(null);
  const current = useRef(null);
  const { locked } = useAgentView();

  const ask = useCallback(({ purpose, connection, why }) => {
    current.current?.finish(null);
    return new Promise((resolve) => {
      let slow = 0;
      const run = {
        done: false,
        finish(result) {
          clearTimeout(slow);
          if (run.done) return releaseTicket(result?.ticket); // answered after it was cancelled
          run.done = true;
          if (current.current === run) current.current = null;
          setDialog(null);
          resolve(result);
        },
      };
      current.current = run;
      const cancel = () => run.finish(null);
      const verify = (input) => agentCall("verify", { purpose, ...(connection ? { connection } : {}), ...input });
      const fail = (error) => {
        if (run.done) return;
        // A lock says so on its own screen.
        if (error?.message !== "VAULT_LOCKED") Toast.error(isBusy({ code: error?.message }) ? BUSY : agentError(error?.message, FAILED));
        cancel();
      };
      const passed = (data) => run.finish({ ticket: data.ticket, newId: data.newId });

      const askPassword = () => {
        if (run.done) return;
        const check = (_id, password) => {
          setDialog((d) => d && { ...d, busy: true, error: null });
          verify({ method: "password", password: password ?? "" }).then((data) => {
            if (data?.verified) return passed(data);
            if (!run.done) setDialog((d) => d && { ...d, busy: false, error: isBusy(data) ? BUSY : WRONG });
          }, fail);
        };
        setDialog({ kind: "password", why, busy: false, error: null, confirm: check, cancel });
      };
      const askOs = (passwordAvailable) => {
        // The system's own window asks; this one stands behind it until it answers. It cannot be
        // cancelled then, as in useSecretSession: the second press of a double click lands on it.
        setDialog({ kind: "os", why, busy: true, cancel: () => {} });
        verify({ method: "os" }).then((data) => {
          if (data?.verified) return passed(data);
          if (run.done) return;
          if (data?.code === "OS_AUTH_CANCELLED") return cancel();
          if (isBusy(data)) { Toast.warn(BUSY); return cancel(); }
          if (data?.passwordAvailable ?? passwordAvailable) return askPassword();
          fail();
        }, fail);
      };

      slow = setTimeout(() => { if (!run.done) setDialog({ kind: "wait", why, busy: true, cancel }); }, SLOW_ANSWER_MS);
      // Which way does the vault confirm the user? A password check without a password is refused
      // before any real check, and the answer says what there is.
      verify({ method: "password" }).then((data) => {
        clearTimeout(slow);
        if (run.done) return;
        if (isBusy(data)) { Toast.warn(BUSY); return cancel(); }
        const method = data && !data.verified ? methodOf(data) : null;
        if (method === "os") askOs(data.passwordAvailable);
        else if (method === "password") askPassword();
        else fail();
      }, (error) => { clearTimeout(slow); fail(error); });
    });
  }, []);

  useEffect(() => { if (locked) current.current?.finish(null); }, [locked]);
  useEffect(() => () => current.current?.finish(null), []);

  const element = dialog && createElement(ConfirmDialog, {
    key: dialog.kind === "password" ? "password" : "ask",
    icon: "shield",
    iconColor: "var(--accent)",
    title: "본인 확인",
    body: dialog.kind === "password" ? `${dialog.why} 보관함 비밀번호를 적어 주세요.` : dialog.why,
    input: dialog.kind === "password" ? { type: "password", label: "보관함 비밀번호", placeholder: "보관함 비밀번호" } : undefined,
    busy: !!dialog.busy,
    error: dialog.error,
    choices: [{ id: "confirm", label: "확인" }],
    onChoose: dialog.confirm,
    onCancel: dialog.cancel,
  });
  return [ask, element];
}

// Runs action(ticket). When main says the ticket is no longer good (it is kept for 10 minutes), the
// user is asked again and the action runs once more. Resolves to { data, check } or null when the
// user cancelled; rejects with the action's own error.
export async function withCheck(ask, spec, action, held = null) {
  let check = held ?? (await ask(spec));
  if (!check) return null;
  try {
    return { data: await action(check), check };
  } catch (error) {
    if (error?.message !== "AGENT_CHECK_NEEDED" || !held) throw error;
    check = await ask(spec);
    return check ? { data: await action(check), check } : null;
  }
}
