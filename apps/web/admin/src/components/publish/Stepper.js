import { Fragment } from "react";
import { CheckIcon, CrossIcon } from "components/fragments/Icons";
import { formatSize } from "static/js/format";
import { describeStop, isRefusal } from "static/js/tuf/failures";
import { uploadProgress } from "static/js/tuf/view";

const NAMES = ["폴더 선택", "올리기", "서버 검증", "게시"];
const TODO = ["todo", ""];

export function stepsOf(state, now) {
  const { screen, sorted, plan, upload, failure, outcome } = state;
  if (screen === "entry") return [["current", "폴더를 고르세요"], TODO, TODO, TODO];
  if (screen === "picked") return [["current", sorted.name], TODO, TODO, TODO];
  if (screen === "stopped") return [["failed", describeStop(sorted).step], TODO, TODO, TODO];
  const picked = ["done", sorted.name];
  const sent = ["done", formatSize(plan.bytes)];
  const passed = ["done", "통과"];
  if (screen === "upload") return [picked, ["current", `${uploadProgress(upload, plan, now).percent}%`], TODO, TODO];
  if (screen === "verifying") return [picked, sent, ["current", "검증 중"], TODO];
  if (screen === "result") return [picked, sent, passed, ["current", "게시 대기"]];
  if (screen === "publishing") return [picked, sent, passed, ["current", "게시 중"]];
  if (screen === "done") return [picked, sent, passed, ["done", `v${outcome.next.timestamp} 게시됨`]];
  const failed = ["failed", `실패: ${failure.code}`];
  if (failure.stage === "publish") return [picked, sent, passed, failed];
  if (failure.stage === "verify" || isRefusal(failure.code)) {
    // The installers go up only after the metadata check.
    const whole = plan.installers.length > 0 && failure.uploaded >= plan.first.length + plan.installers.length;
    return [picked, whole ? sent : ["done", "메타데이터만"], failed, TODO];
  }
  return [picked, failed, TODO, TODO];
}

export default function Stepper({ steps }) {
  return (
    <div className="stepper">
      {steps.map(([state, sub], index) => (
        <Fragment key={NAMES[index]}>
          {index > 0 && <div className={"line" + (state === "todo" ? "" : " done")} />}
          <div className={`step ${state}`} aria-current={state === "current" ? "step" : undefined}>
            <span className="number">
              {state === "done" ? <CheckIcon size={13} /> : state === "failed" ? <CrossIcon size={13} /> : index + 1}
            </span>
            <span>
              <div className="label">{NAMES[index]}</div>
              <div className="sub">{sub}</div>
            </span>
          </div>
        </Fragment>
      ))}
    </div>
  );
}
