import { useEffect, useRef, useState } from "react";
import { IoLockClosedOutline } from "react-icons/io5";
import PasswordField from "./PasswordField";
import { osAuthLabel } from "../modals/settings/data/format";
import { closeAllModals } from "../molecules/Modal";
import "./LockScreen.scss";

// The tick inside "이 PC에서 다시 묻지 않기" (#111 mock tick9).
const Tick = () => (
  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

// 잠금 풀기 of the settings window, which can stay open over this screen (설정 > 앱 연결, #117). False
// when no lock screen is there to do it.
const UNLOCK_EVENT = "thread:unlock";
export const requestUnlock = () => !window.dispatchEvent(new CustomEvent(UNLOCK_EVENT, { cancelable: true }));

// Compact unlock screen (#74): OS authentication first, password on request. Under the unlock
// button a small "이 PC에서 다시 묻지 않기" (#111): an unlock with it checked also turns on 설정 >
// 데이터 및 보안 > 앱을 다시 켤 때 잠금 화면 건너뛰기 (the unlock is the identity check). The
// actions get (remember) / (password, remember).
export default function LockScreen({ osAvailable = false, passwordAvailable = true, onOSUnlock, onPasswordUnlock }) {
  const [usePassword, setUsePassword] = useState(!osAvailable && passwordAvailable);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const password = useRef(null);
  const mounted = useRef(true);
  const pending = useRef(false);
  useEffect(() => () => { mounted.current = false; }, []);
  useEffect(() => { if (usePassword) password.current?.focus?.(); }, [usePassword]);

  const run = async (method) => {
    if (pending.current) return;
    const value = method === "password" ? password.current?.value || "" : "";
    if (method === "password" && !value) { setError("비밀번호를 입력해 주세요."); return; }
    pending.current = true;
    setBusy(true);
    setError("");
    if (password.current) password.current.value = "";
    try {
      const action = method === "os" ? onOSUnlock : onPasswordUnlock;
      if (typeof action !== "function" || (await (method === "os" ? action(remember) : action(value, remember))) !== true) throw Error("UNVERIFIED_UNLOCK");
      return true;
    } catch {
      if (mounted.current) setError(method === "os"
        ? `본인 확인이 취소됐어요.${passwordAvailable ? " 비밀번호로도 열 수 있어요." : ""}`
        : "비밀번호가 맞지 않아요.");
      return false;
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  // The system's own window needs nothing of this screen, so the settings stay. What has to be typed
  // or read here needs them out of the way.
  const asked = useRef(null);
  asked.current = async () => {
    if (osAvailable && (await run("os")) !== false) return;
    closeAllModals();
    if (!osAvailable && passwordAvailable) password.current?.focus?.();
  };
  useEffect(() => {
    const onAsked = (event) => { event.preventDefault(); void asked.current(); };
    window.addEventListener(UNLOCK_EVENT, onAsked);
    return () => window.removeEventListener(UNLOCK_EVENT, onAsked);
  }, []);

  return (
    <section className="lock-screen" aria-labelledby="lock-screen-title">
      <div className="lock-screen__icon" aria-hidden="true"><IoLockClosedOutline /></div>
      <h1 id="lock-screen-title">Thread가 잠겼어요</h1>
      <p>다시 열려면 본인 확인이 필요해요.</p>
      {!osAvailable && !passwordAvailable ? (
        <p className="lock-screen__error" role="alert">이 기기에서 열 수 있는 방법이 없어요. 복구가 필요해요.</p>
      ) : usePassword ? (
        <form className="lock-screen__form" onSubmit={(event) => { event.preventDefault(); void run("password"); }}>
          <PasswordField ref={password} id="lock-password" label="비밀번호" placeholder="비밀번호" maxLength={256}
            disabled={busy} autoComplete="current-password" required />
          <button type="submit" className="lock-screen__primary" disabled={busy}>{busy ? "확인 중…" : "열기"}</button>
        </form>
      ) : (
        <button type="button" className="lock-screen__primary" disabled={busy} onClick={() => void run("os")}>
          {busy ? "확인 중…" : `${osAuthLabel()}로 열기`}
        </button>
      )}
      {(osAvailable || passwordAvailable) && (
        <button type="button" role="checkbox" aria-checked={remember} disabled={busy}
          className={"lock-screen__remember" + (remember ? " on" : "")} onClick={() => setRemember((value) => !value)}>
          <span className="lock-screen__box" aria-hidden="true">{remember && <Tick />}</span>
          이 PC에서 다시 묻지 않기
        </button>
      )}
      {osAvailable && passwordAvailable && (
        <button type="button" className="lock-screen__switch" disabled={busy}
          onClick={() => { setError(""); setUsePassword((value) => !value); }}>
          {usePassword ? `${osAuthLabel()}로 열기` : "비밀번호로 열기"}
        </button>
      )}
      {error && <p className="lock-screen__error" role="alert">{error}</p>}
    </section>
  );
}
