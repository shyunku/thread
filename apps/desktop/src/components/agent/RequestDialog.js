import "./agent.scss";
import { useState } from "react";
import { CheckCard, SettingsButton } from "../../modals/settings/SettingsUI";
import StepDialog, { Callout } from "../../modals/settings/data/StepDialog";
import { subjectParticle } from "../../molecules/pickers";
import { ShieldIcon } from "../../molecules/pickers/icons";
import { categoryTaskCount } from "../../utils/menuFilters";
import { AppIcon, canDoText, lockNote, rightsText, SENDS, secretCategories } from "./connectionText";

export const NOTHING_TO_SHOW = "지금은 비밀 카테고리가 없어서 보여 줄 것이 없어요.";

// Nothing the user could still allow: the request only needs a 확인.
export const nothingToAllow = (categories, connection) => secretCategories(categories).every((category) => connection.grants.includes(category.id));

// A request for secret categories, after the user check (#117.3 mock requestDialog). The reason is
// written by the AI app and shown as plain text. onAnswer("allow" | "deny" | "never" | "done", ids);
// onDismiss: the × (나중에, or done when there is nothing to allow).
export default function RequestDialog({ connection, request, categories, taskMap, busy = false, onAnswer, onDismiss }) {
  const [picked, setPicked] = useState([]);
  const list = secretCategories(categories);
  const had = (category) => connection.grants.includes(category.id);
  const chosen = list.filter((category) => picked.includes(category.id) && !had(category));
  if (!list.length) {
    return (
      <StepDialog title="보여 줄 비밀 카테고리가 없어요" className="ag-dlg step-dialog--narrow" onClose={onDismiss}
        footer={<><span /><SettingsButton variant="primary" disabled={busy} onClick={() => onAnswer("done")}>확인</SettingsButton></>}>
        <p><b>{connection.name}</b>{subjectParticle(connection.name)} 비밀 카테고리를 보게 해 달라고 요청했어요. {NOTHING_TO_SHOW}</p>
      </StepDialog>
    );
  }
  const all = nothingToAllow(categories, connection);
  return (
    <StepDialog title={all ? "이미 모두 볼 수 있어요" : "비밀 카테고리를 보여 줄까요?"} className="ag-dlg req-dlg" closeLabel={all ? "닫기" : "나중에"}
      onClose={onDismiss}
      footer={all ? <><span /><SettingsButton variant="primary" disabled={busy} onClick={() => onAnswer("done")}>확인</SettingsButton></> : (
        <>
          <SettingsButton variant="link" disabled={busy} onClick={() => onAnswer("never")}>이 앱의 요청 받지 않기</SettingsButton>
          <span className="r">
            <SettingsButton disabled={busy} onClick={() => onAnswer("deny")}>거절</SettingsButton>
            <SettingsButton variant="primary" disabled={busy || !chosen.length} onClick={() => onAnswer("allow", chosen.map((category) => category.id))}>
              {chosen.length ? `${chosen.length}개 허용` : "허용"}
            </SettingsButton>
          </span>
        </>
      )}>
      <div className="req-who">
        <span className="settings-row__icon" aria-hidden="true"><AppIcon app={connection.app} size={18} /></span>
        <span><b data-tip={connection.name}>{connection.name}</b><small>권한: {rightsText(connection)}</small></span>
      </div>
      <div className="req-why">
        <small>{request.reason ? "AI가 쓴 이유 · Thread가 확인한 내용이 아니에요" : "AI가 쓴 이유"}</small>
        <span className={request.reason ? undefined : "none"}>{request.reason || "AI가 이유를 적지 않았어요."}</span>
      </div>
      <div className="ag-lb"><span>{all ? "이 AI 앱이 볼 수 있는 비밀 카테고리" : "보여 줄 비밀 카테고리"}</span><small>직접 끌 때까지 계속 보여요</small></div>
      <div className="req-list">
        {list.map((category) => (
          <CheckCard key={category.id} checked={had(category) || picked.includes(category.id)} disabled={busy || had(category)}
            onChange={(on) => setPicked((was) => (on ? [...was, category.id] : was.filter((id) => id !== category.id)))}>
            <span className="sh" style={{ color: category.color || undefined }}><ShieldIcon size={15} /></span>
            <span className="nm">{category.title}</span>
            <span className="c">{had(category) ? "이미 허용함" : `할 일 ${categoryTaskCount(taskMap, categories, category.id)}개`}</span>
          </CheckCard>
        ))}
      </div>
      <p className="ag-hint">{canDoText(connection)} {lockNote("설정 > 앱 연결에서")}</p>
      {!all && <Callout>{SENDS}</Callout>}
    </StepDialog>
  );
}
