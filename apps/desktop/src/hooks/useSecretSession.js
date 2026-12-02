import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { setPhotoSecretSession } from "../components/photo/photoStore";
import ConfirmDialog from "../molecules/pickers/ConfirmDialog";
import Toast from "../molecules/Toast";
import IpcSender from "../utils/IpcSender";

// Secret categories for this app run (#102, #104). Never persisted: the unlock lasts until it is
// locked again (the top-bar lock, SecretLock), the app closes or the vault locks. One state: while
// unlocked the secret categories and their tasks show everywhere (showSecret is the same flag).
// The user is confirmed the way the vault opens: OS auth (Windows Hello / Touch ID) when
// the vault uses it, otherwise the vault password. Both ask in the main-screen dialog
// (ConfirmDialog, mock .hello).
const SecretSessionContext = createContext({
  unlocked: false,
  showSecret: false,
  method: null,
  unlock: () => Promise.resolve(false),
  probeMethod: () => {},
  findMethod: () => Promise.resolve({ method: null }),
  setShowSecret: () => Promise.resolve(false),
  toggleShowSecret: () => Promise.resolve(false),
  lock: () => {},
});

export const osAuthName = () =>
  typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent || "") ? "Touch ID" : "Windows Hello";

// "열 때 … 확인해요" under the secret checkbox, by the method last seen (generic before).
export function secretMethodLine(method) {
  if (method === "os") return `열 때 ${osAuthName()}로 확인해요`;
  if (method === "password") return "열 때 보관함 비밀번호로 확인해요";
  return "열 때 본인 확인을 해요";
}

const DIALOG_TITLE = "비밀 카테고리 잠금을 풀까요?";
const dialogText = (method) =>
  `${method === "os" ? osAuthName() : "보관함 비밀번호"}로 본인 확인을 해요. 다시 잠그거나 앱을 닫을 때까지 비밀 카테고리와 그 할 일이 보여요.`;
const WAIT_TEXT = "본인 확인을 준비하고 있어요. 잠시만 기다려 주세요.";
// The vault answers a check only after a running vault action (a sync) ends, up to about 10s.
// An answer slower than this opens the dialog in its waiting state instead of showing nothing.
export const SLOW_ANSWER_MS = 250;
const FAILED = "잠금을 풀 수 없어요.";
const BUSY = "잠시 뒤에 다시 해 주세요.";
const WRONG = "비밀번호가 맞지 않아요.";
// The vault answers BUSY while another check (or vault action) runs; OS auth has its own.
const isBusy = (data) => data?.code === "BUSY" || data?.code === "OS_AUTH_BUSY";

// The method the vault confirms with, from an answer: OS auth first, then the password.
const methodOf = (data) => (data?.osAvailable ? "os" : data?.passwordAvailable ? "password" : null);

export function SecretSessionProvider({ uid, children }) {
  const [unlocked, setUnlocked] = useState(false);
  const [method, setMethod] = useState(null);
  const [dialog, setDialog] = useState(null);
  const unlockedRef = useRef(false);
  const pendingRef = useRef(null);
  const finishRef = useRef(null);
  const generationRef = useRef(0);
  const probingRef = useRef(false);

  const lock = useCallback(() => {
    generationRef.current++;
    // Main stops giving out the secret tasks' photos (#114); a vault lock resets it there too.
    if (unlockedRef.current) setPhotoSecretSession(false);
    unlockedRef.current = false;
    // An ask still open ends as "not unlocked".
    finishRef.current?.(false);
    pendingRef.current = null;
    setUnlocked(false);
    setDialog(null);
  }, []);

  // A vault lock (screen lock, suspend, 잠그기) locks the secret categories again.
  useEffect(() => IpcSender.vault?.onLocked?.(uid ?? null, lock), [uid, lock]);

  // The vault password in the dialog's field; a wrong one keeps the dialog with a line.
  const askPassword = useCallback((finish, color) => {
    const check = (_id, password) => {
      setDialog((d) => d && { ...d, busy: true, error: null });
      IpcSender.vault.verifyUser({ method: "password", password: password ?? "" }, ({ success, data } = {}) => {
        if (success && data?.verified) return finish(true);
        if (!success) {
          Toast.error(FAILED);
          return finish(false);
        }
        setDialog((d) => d && { ...d, busy: false, error: isBusy(data) ? BUSY : WRONG });
      });
    };
    setDialog({ kind: "password", color, busy: false, error: null, confirm: check, cancel: () => finish(false) });
  }, []);

  const verifyOs = useCallback(
    (finish, color, passwordAvailable) => {
      IpcSender.vault.verifyUser({ method: "os" }, ({ success, data } = {}) => {
        if (success && data?.verified) return finish(true);
        // Cancelling the OS prompt is silent; a failed or missing OS check falls back to the
        // vault password when there is one.
        if (success && data?.code === "OS_AUTH_CANCELLED") return finish(false);
        if (success && isBusy(data)) {
          Toast.warn(BUSY);
          return finish(false);
        }
        if (success && (data?.passwordAvailable ?? passwordAvailable)) return askPassword(finish, color);
        Toast.error(FAILED);
        finish(false);
      });
    },
    [askPassword]
  );

  // Resolves true once unlocked; asks at most once at a time. `color` tints the dialog icon
  // (the category being opened).
  const unlock = useCallback(({ color } = {}) => {
    if (unlockedRef.current) return Promise.resolve(true);
    if (pendingRef.current) return pendingRef.current;
    const generation = generationRef.current;
    const promise = new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        if (finishRef.current === finish) finishRef.current = null;
        setDialog(null);
        resolve(ok && generation === generationRef.current);
      };
      finishRef.current = finish;
      // A slow first answer (a sync holds the vault) shows the dialog waiting; 취소 still ends it.
      const slow = setTimeout(() => {
        if (!done) setDialog({ kind: "wait", color, busy: true, cancel: () => finish(false) });
      }, SLOW_ANSWER_MS);
      // Which way does the vault confirm the user? A password check with no password is
      // refused before any real check, and the answer says what is available.
      IpcSender.vault.verifyUser({ method: "password" }, ({ success, data } = {}) => {
        clearTimeout(slow);
        if (done) return;
        if (success && isBusy(data)) {
          Toast.warn(BUSY);
          return finish(false);
        }
        // A probe never unlocks; a "verified" answer to it is not trusted.
        const next = success && data && !data.verified ? methodOf(data) : null;
        if (!next) {
          Toast.error(FAILED);
          return finish(false);
        }
        setMethod(next);
        if (next === "password") return askPassword(finish, color);
        setDialog({
          kind: "os",
          color,
          // The dialog stays, waiting, until the OS check answers (it may wait for a sync
          // first); it cannot be cancelled then, the OS prompt is on its way.
          confirm: () => {
            setDialog((d) => d && { ...d, busy: true, cancel: () => {} });
            verifyOs(finish, color, data.passwordAvailable);
          },
          cancel: () => finish(false),
        });
      });
    }).then((ok) => {
      if (pendingRef.current === promise) pendingRef.current = null;
      if (ok) {
        unlockedRef.current = true;
        setUnlocked(true);
        // Right after the verified check: main gives out the secret tasks' photos (#114).
        setPhotoSecretSession(true);
      }
      return ok;
    });
    pendingRef.current = promise;
    return promise;
  }, [askPassword, verifyOs]);

  // Learns the method without asking (the ＋ popup's "열 때 … 확인해요" line).
  const probeMethod = useCallback(() => {
    if (method || probingRef.current || !IpcSender.vault?.verifyUser) return;
    probingRef.current = true;
    IpcSender.vault.verifyUser({ method: "password" }, ({ success, data } = {}) => {
      probingRef.current = false;
      const next = success && data && !data.verified ? methodOf(data) : null;
      if (next) setMethod(next);
    });
  }, [method]);

  // Asks the vault, without unlocking, how it would confirm the user: resolves { method } ("os",
  // "password", or null when it has no way) or { busy: true } while another vault action runs.
  // Used before a category turns secret while locked (#106): it must be possible to open it again.
  const findMethod = useCallback(
    () =>
      new Promise((resolve) => {
        if (!IpcSender.vault?.verifyUser) return resolve({ method: null });
        IpcSender.vault.verifyUser({ method: "password" }, ({ success, data } = {}) => {
          if (success && isBusy(data)) return resolve({ busy: true });
          const next = success && data && !data.verified ? methodOf(data) : null;
          if (next) setMethod(next);
          resolve({ method: next });
        });
      }),
    []
  );

  // Showing the secrets is the unlock; hiding them locks again.
  const showSecret = unlocked;
  const setShowSecret = useCallback(
    async (next) => {
      if (!next) {
        lock();
        return false;
      }
      return unlock({});
    },
    [unlock, lock]
  );
  const toggleShowSecret = useCallback(() => setShowSecret(!unlockedRef.current), [setShowSecret]);

  const value = useMemo(
    () => ({ unlocked, showSecret, method, unlock, probeMethod, findMethod, setShowSecret, toggleShowSecret, lock }),
    [unlocked, showSecret, method, unlock, probeMethod, findMethod, setShowSecret, toggleShowSecret, lock]
  );

  return createElement(
    SecretSessionContext.Provider,
    { value },
    children,
    dialog &&
      createElement(ConfirmDialog, {
        // The waiting dialog turns into the OS one in place; the password one has a field.
        key: dialog.kind === "password" ? "password" : "ask",
        icon: "shield",
        iconColor: dialog.color || "var(--accent)",
        title: DIALOG_TITLE,
        body: dialog.kind === "wait" ? (method ? dialogText(method) : WAIT_TEXT) : dialogText(dialog.kind),
        input:
          dialog.kind === "password"
            ? { type: "password", label: "보관함 비밀번호", placeholder: "보관함 비밀번호" }
            : undefined,
        busy: !!dialog.busy,
        error: dialog.error,
        choices: [{ id: "confirm", label: "확인" }],
        onChoose: dialog.confirm,
        onCancel: dialog.cancel,
      })
  );
}

export function useSecretSession() {
  return useContext(SecretSessionContext);
}
