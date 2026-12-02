import "../../modals/settings/data/StepDialog.scss";
import "../../modals/settings/SettingsUI.scss";
import "./AiNotice.scss";
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { DIALOG_Z, stopEvents, trapTab, usePopupLayer } from "molecules/pickers";
import { CloseIcon, SparkIcon } from "molecules/pickers/icons";

// The first time the AI mode is turned on (#114.5 mock noticeHtml): what is sent where, before it
// is on. The company follows 설정 > AI. 켜기 turns it on; 취소, × and Esc leave it off; 설정 > AI 열기
// opens the settings on the AI page (the mode stays off).
export default function AiNotice({ corp = "OpenAI", name = "GPT", onOn, onCancel, onSettings }) {
  const wrapRef = useRef(null);
  const boxRef = useRef(null);
  const okRef = useRef(null);
  usePopupLayer(wrapRef, { onEscape: () => onCancel?.(), zBase: DIALOG_Z });
  useLayoutEffect(() => {
    okRef.current?.focus({ preventScroll: true });
  }, []);
  return createPortal(
    <div ref={wrapRef} className="main-scope ai-notice" {...stopEvents()}>
      <div className="step-dialog__scrim">
        <div ref={boxRef} className="step-dialog step-dialog--narrow" role="dialog" aria-modal="true" aria-label="AI 모드를 켤까요?" onKeyDown={(e) => trapTab(e, boxRef.current)}>
          <header className="step-dialog__head">
            <h3><SparkIcon size={18} />AI 모드를 켤까요?</h3>
            <button type="button" className="step-dialog__close" aria-label="닫기" title="닫기" onClick={() => onCancel?.()}><CloseIcon size={18} /></button>
          </header>
          <div className="step-dialog__body">
            <p>할 일 추가 칸에 적은 글과 붙인 사진을 <b>{corp}({name})</b>로 보내 할 일로 정리해요.</p>
            <ul>
              <li>이 PC에서 바로 보내고, Thread 서버를 거치지 않아요.</li>
              <li>보낸 글과 사진은 앱 기록에 남기지 않아요.</li>
              <li>비밀 카테고리의 이름은 보내지 않아요.</li>
            </ul>
            <div className="step-dialog__callout step-dialog__callout--info">회사 · 모델 · API 키는 설정 &gt; AI에서 바꿀 수 있어요.</div>
          </div>
          <footer className="step-dialog__foot">
            <button type="button" className="settings-button settings-button--link" onClick={() => onSettings?.()}>설정 &gt; AI 열기</button>
            <span className="r">
              <button type="button" className="settings-button settings-button--ghost" onClick={() => onCancel?.()}>취소</button>
              <button type="button" ref={okRef} className="settings-button settings-button--primary" onClick={() => onOn?.()}>켜기</button>
            </span>
          </footer>
        </div>
      </div>
    </div>,
    document.body
  );
}
