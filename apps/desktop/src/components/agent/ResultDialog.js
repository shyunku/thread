import "./agent.scss";
import { SettingsButton } from "../../modals/settings/SettingsUI";
import StepDialog from "../../modals/settings/data/StepDialog";
import { LockIcon, TickIcon } from "../../molecules/pickers/icons";
import { itemName, resultOf, resultText } from "./activityText";
import { useAgentActivity, useAgentHome } from "./agentStore";

// 이름 보기: opens the lock of the secret categories (its own user check); the names come with the
// next answer of main.
export function RevealNames() {
  const home = useAgentHome();
  if (!home?.openSecret) return null;
  return <button type="button" className="ag-link" onClick={() => home.openSecret()}>이름 보기</button>;
}

const heading = (items, verb) => {
  const tasks = items.some((item) => item.type === "task"), categories = items.some((item) => item.type === "category");
  return `${verb} ${tasks && categories ? "것" : categories ? "카테고리" : "할 일"}`;
};
function Items({ items }) {
  return (
    <ul className="res-l">
      {items.map((item) => {
        const name = itemName(item);
        return <li key={item.type + item.id}><span className={name.hidden ? "hid" : undefined}>{name.text}</span>{item.note && <small>{item.note}</small>}</li>;
      })}
    </ul>
  );
}

// What 되돌리기 put back and what it left (#117.3 mock 'result'), for the changes `ids`. Drawn from the
// records of today, so a name that is hidden by now does not show.
export default function ResultDialog({ ids, onClose }) {
  const { items, loaded, failed } = useAgentActivity({ ids });
  const result = resultOf(items), { back, kept, restored } = result;
  const title = !loaded ? "되돌린 결과" : failed && !items.length ? "결과를 불러오지 못했어요" : resultText(result);
  return (
    <StepDialog title={title} className="ag-dlg step-dialog--narrow res-dlg" onClose={onClose}
      footer={<><span /><SettingsButton variant="primary" onClick={onClose}>확인</SettingsButton></>}>
      {!loaded && <div className="step-dialog__waiting" role="status"><i className="step-dialog__spinner" />불러오는 중…</div>}
      {back.length > 0 && <><div className="res-h ok"><TickIcon size={14} strokeWidth={2.4} />{heading(back, "되돌린")}</div><Items items={back} /></>}
      {kept.length > 0 && <><div className="res-h"><LockIcon size={13} />{heading(kept, "그대로 둔")}</div><Items items={kept} /></>}
      {[...back, ...kept].some((item) => item.hidden) && <p className="ag-hint">비밀 할 일이라 이름을 가렸어요. <RevealNames /></p>}
      {kept.length > 0 && <p className="ag-hint">AI가 바꾼 뒤에 다시 바뀐 할 일은 그대로 둬요.</p>}
      {restored && <p className="ag-hint">새 할 일로 다시 만들었어요. 다 올리지 못한 사진은 돌아오지 않아요.</p>}
    </StepDialog>
  );
}
