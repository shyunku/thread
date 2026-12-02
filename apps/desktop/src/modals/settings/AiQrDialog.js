import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { aiCall, aiSettingsError, PROVIDER_NAMES, setAiView } from "../../components/ai/aiStore";
import { readQrImage } from "../../utils/pairingQrImage";
import { SettingsButton } from "./SettingsUI";
import StepDialog, { Callout } from "./data/StepDialog";

export const AI_QR_PREFIX = "thread-ai:v1:";

// QR로 AI 키 옮기기 / 불러오기 (#114.5 mock setDialog). "show": a QR of the company, the model and
// the key, sealed by main for the devices of this account, for 10 minutes. "load": the QR from a
// captured image file or the clipboard (Ctrl V), opened by main; the key is kept for this PC and
// account and checked once.
export default function AiQrDialog({ mode, onClose }) {
  return mode === "show" ? <ShowQr onClose={onClose} /> : <LoadQr onClose={onClose} />;
}

function ShowQr({ onClose }) {
  const [made, setMade] = useState(null); // { qr, expiresAt, provider, model, url }
  const [error, setError] = useState(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let live = true;
    aiCall("transfer", "create", {}).then(async (data) => {
      // A screen capture is clean: low error correction, and whole pixels per module (at least 3)
      // so the capture reads back reliably (a QR scaled to an odd size did not).
      const size = QRCode.create?.(data.qr, { errorCorrectionLevel: "L" })?.modules?.size ?? 69;
      const scale = Math.max(3, Math.floor(200 / (size + 2)));
      const url = await QRCode.toDataURL(data.qr, { errorCorrectionLevel: "L", margin: 1, scale });
      if (!live) return;
      setMade({ ...data, url, side: (size + 2) * scale });
      setNow(Date.now());
    }).catch((e) => live && setError(aiSettingsError(e?.message, "QR을 만들지 못했어요. 다시 해 주세요.")));
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => { live = false; clearInterval(timer); };
  }, []);
  const expired = !!made && made.expiresAt <= now;
  const minutes = made ? Math.max(1, Math.min(10, Math.ceil((made.expiresAt - now) / 60000))) : 10;
  const name = PROVIDER_NAMES[made?.provider]?.name ?? "";
  return (
    <StepDialog title="QR로 AI 키 옮기기" className="step-dialog--narrow ai-qr" onClose={onClose}
      footer={<><span /><SettingsButton variant="primary" onClick={onClose}>닫기</SettingsButton></>}>
      <p>다른 PC의 <b>설정 &gt; AI</b>에서 <b>QR 불러오기</b>를 누른 뒤, 이 화면을 캡처한 이미지를 여세요.</p>
      {error ? <Callout tone="danger">{error}</Callout> : expired ? (
        <Callout>QR이 만료됐어요. 닫고 다시 보여 주세요.</Callout>
      ) : (
        <>
          <div className="qr-box">{made ? <img src={made.url} alt="AI 키를 옮기는 QR" style={{ width: made.side, height: made.side }} /> : <span className="qr-wait">QR 만드는 중…</span>}</div>
          <p className="step-dialog__list step-dialog__center">{made ? `${name} · ${made.model} · ${minutes}분 뒤 만료` : " "}</p>
        </>
      )}
      <Callout tone="info">같은 계정으로 로그인한 기기만 풀 수 있게 암호화했어요. 그래도 다른 사람에게는 보여 주지 마세요.</Callout>
    </StepDialog>
  );
}

function LoadQr({ onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null); // { provider, model }
  const live = useRef(true);
  const busyRef = useRef(false);
  useEffect(() => () => { live.current = false; }, []);

  const open = async (blob) => {
    if (!blob || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const qr = await readQrImage(blob, { prefix: AI_QR_PREFIX, notFound: "AI_QR_NOT_FOUND" }).catch((e) => {
        throw Error(e?.message === "INVALID_QR_IMAGE" ? "AI_QR_IMAGE" : "AI_QR_NOT_FOUND");
      });
      const view = await aiCall("transfer", "open", { qr });
      setAiView(view);
      if (!live.current) return;
      setDone(view.imported);
      // The key is checked once with its company (the badge shows the result).
      if (view.imported?.provider) aiCall("checkKey", view.imported.provider).then(setAiView, () => {});
    } catch (e) {
      if (live.current) setError(aiSettingsError(e?.message, "QR을 불러오지 못했어요. 다시 해 주세요."));
    } finally {
      busyRef.current = false;
      if (live.current) setBusy(false);
    }
  };
  // Ctrl V anywhere while the dialog is open.
  useEffect(() => {
    if (done) return undefined;
    const onPaste = (event) => {
      const item = [...(event.clipboardData?.items ?? [])].find((i) => i.kind === "file" && i.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (!file) return;
      event.preventDefault();
      void open(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // open reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);
  const fromClipboard = async () => {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (type) { await open(await item.getType(type)); return; }
      }
      setError("클립보드에 이미지가 없어요. 화면을 캡처한 뒤 Ctrl V를 눌러 주세요.");
    } catch {
      setError("클립보드를 읽지 못했어요. Ctrl V를 눌러 붙여 넣어 주세요.");
    }
  };

  if (done) {
    const name = PROVIDER_NAMES[done.provider]?.name ?? "";
    return (
      <StepDialog title="QR로 AI 키 불러오기" className="step-dialog--narrow ai-qr" onClose={onClose}
        footer={<><span /><SettingsButton variant="primary" onClick={onClose}>완료</SettingsButton></>}>
        <p className="ok">✓ AI 키를 불러왔어요.</p>
        <p>{name} · {done.model} · 이 PC의 이 계정에만 암호화해서 둬요.</p>
      </StepDialog>
    );
  }
  return (
    <StepDialog title="QR로 AI 키 불러오기" className="step-dialog--narrow ai-qr" onClose={onClose} closable={!busy}
      footer={<><SettingsButton variant="ghost" disabled={busy} onClick={onClose}>취소</SettingsButton><span /></>}>
      <p>쓰던 기기의 <b>설정 &gt; AI</b>에서 <b>QR 보여 주기</b>를 누르고, 그 화면을 캡처해 가져오세요.</p>
      <div className="step-dialog__choices">
        <label className={busy ? "disabled" : ""}>
          <input type="file" accept="image/png,image/jpeg,image/webp,image/bmp" disabled={busy} onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void open(file);
          }} />
          <b>QR 이미지 열기</b><span>캡처한 이미지 파일</span>
        </label>
        <button type="button" disabled={busy} onClick={() => void fromClipboard()}>
          <b>클립보드에서 붙여 넣기</b><span>방금 캡처했다면 Ctrl V</span>
        </button>
      </div>
      {busy && <p className="step-dialog__list">QR을 읽는 중…</p>}
      {error && <Callout tone="danger">{error}</Callout>}
    </StepDialog>
  );
}
