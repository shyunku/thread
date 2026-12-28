import "./agent.scss";
import { createPortal } from "react-dom";
import { SettingsButton } from "../../modals/settings/SettingsUI";
import { subjectParticle } from "../../molecules/pickers";
import { ShieldIcon } from "../../molecules/pickers/icons";
import { shorten } from "./connectionText";
import { NOTHING_TO_SHOW } from "./RequestDialog";

// An AI app asked to see secret categories (#117.3 mock reqCard): a card in the corner, over the
// settings too, until it is answered. After 나중에 it is a small button there.
export default function RequestCard({ name, width, folded = false, nothing = false, busy = false, onOpen, onLater, onDeny, onDone }) {
  const line = `${name}${subjectParticle(name)} 비밀 카테고리를 보게 해 달라고 요청했어요`;
  return createPortal(
    folded ? (
      <button type="button" className="main-scope no-auto-hover req-mini" data-tip={`비밀 카테고리 요청 · ${shorten(name, 18)}`} aria-label={`비밀 카테고리 요청 · ${name}`} onClick={onOpen}>
        <ShieldIcon size={19} strokeWidth={2} />
      </button>
    ) : (
      <div className="main-scope req-card" role="status" style={{ width }}>
        <div className="h">
          <span className="req-i" aria-hidden="true"><ShieldIcon size={18} strokeWidth={2} /></span>
          <div><b>{line}</b><p>{nothing ? NOTHING_TO_SHOW : "본인 확인을 하고 보여 줄 카테고리를 골라요."}</p></div>
        </div>
        <div className="f">
          {nothing ? <SettingsButton variant="primary" className="ag-sm" disabled={busy} onClick={onDone}>확인</SettingsButton> : (
            <>
              <SettingsButton variant="ghost" className="ag-sm" data-tip="지우지 않고 작게 접어 둬요" onClick={onLater}>나중에</SettingsButton>
              <span />
              <SettingsButton variant="ghost" className="ag-sm" disabled={busy} onClick={onDeny}>거절</SettingsButton>
              <SettingsButton variant="primary" className="ag-sm" disabled={busy} onClick={onOpen}>확인하기</SettingsButton>
            </>
          )}
        </div>
      </div>
    ),
    document.body
  );
}
