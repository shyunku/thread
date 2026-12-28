// The picked folder: before the upload, stopped, and while it goes up.
import { FolderIcon, CheckIcon } from "components/fragments/Icons";
import { formatSize } from "static/js/format";
import { stoppedFilesLabel, stoppedLabel } from "static/js/tuf/failures";
import { groupSkipped } from "static/js/tuf/plan";
import { uploadProgress } from "static/js/tuf/view";
import { Button, Spinner } from "./parts";

const OUTSIDE_ROWS = 5;

const refusedText = (item, { others, unlisted }) =>
  others.includes(item) ? "게시할 수 없는 파일" : unlisted.includes(item) ? "서명 목록에 없음" : item.size ? "너무 큼" : "빈 파일";

function FileTable({ sorted, plan, status = () => "올림" }) {
  const ready = sorted.leftOut.filter((file) => file.reason === "ready");
  const outside = sorted.leftOut.filter((file) => file.reason === "outside");
  return (
    <table className="tbl">
      <thead>
        <tr>
          <th>파일</th>
          <th className="right">크기</th>
          <th style={{ width: 230 }}>처리</th>
        </tr>
      </thead>
      <tbody>
        {sorted.forbidden.map((file) => (
          <tr className="bad" key={file.path}>
            <td className="mono">{file.path}</td>
            <td className="right">{formatSize(file.size)}</td>
            <td>{stoppedLabel(file.kind)}: 멈춤 (보내지 않음)</td>
          </tr>
        ))}
        {plan.refused.map((item) => (
          <tr className="bad" key={item.path}>
            <td className="mono">{item.path}</td>
            <td className="right">{formatSize(item.size)}</td>
            <td>{refusedText(item, plan)}: 보내지 않음</td>
          </tr>
        ))}
        {plan.upload.map((item) => (
          <tr key={item.path}>
            <td className="first mono">
              {item.path}
              {item.isNew && <> <span className="tag accent">새 릴리스</span></>}
            </td>
            <td className="right">{formatSize(item.size)}</td>
            <td>{status(item)}</td>
          </tr>
        ))}
        {groupSkipped(plan.skipped).map((group) => (
          <tr className="dim" key={group.path}>
            <td className="mono">{group.path}</td>
            <td className="right">{formatSize(group.bytes)}</td>
            <td>건너뜀: 게시본과 해시 같음</td>
          </tr>
        ))}
        {ready.map((file) => (
          <tr className="dim" key={file.path}>
            <td className="mono">{file.path}</td>
            <td className="right">{formatSize(file.size)}</td>
            <td>뺌: 로컬 확인 표시</td>
          </tr>
        ))}
        {outside.slice(0, OUTSIDE_ROWS).map((file) => (
          <tr className="dim" key={file.path}>
            <td className="mono">{file.path}</td>
            <td className="right">{formatSize(file.size)}</td>
            <td>뺌: metadata/ · targets/ 밖</td>
          </tr>
        ))}
        {outside.length > OUTSIDE_ROWS && (
          <tr className="dim">
            <td>그 밖의 파일 {outside.length - OUTSIDE_ROWS}개</td>
            <td className="right">{formatSize(outside.slice(OUTSIDE_ROWS).reduce((sum, file) => sum + file.size, 0))}</td>
            <td>뺌: metadata/ · targets/ 밖</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

const Count = ({ kind = "", value, children }) => (
  <div className={`count ${kind}`.trim()}>
    <b>{value}개</b>
    <span>{children}</span>
  </div>
);

function leftOutText(leftOut) {
  if (!leftOut.length) return "없음";
  const first = (leftOut.find((file) => file.reason === "ready") ?? leftOut[0]).path;
  return leftOut.length > 1 ? `${first} 외 ${leftOut.length - 1}개` : first;
}

const FolderCard = ({ flow, sorted, counts, children }) => (
  <div className="card picked">
    <div className="head">
      <FolderIcon />
      <b>{sorted.name}</b>
      <span className="muted">
        폴더 안 파일 {sorted.count}개 · {formatSize(sorted.bytes)}
      </span>
      <Button onClick={() => flow.reset()}>다른 폴더</Button>
    </div>
    <div className="counts">{counts}</div>
    {children}
  </div>
);

export function Picked({ flow, state: { sorted, plan } }) {
  return (
    <FolderCard flow={flow} sorted={sorted} counts={<>
      <Count value={plan.upload.length}>올릴 파일 · {formatSize(plan.bytes)}</Count>
      <Count kind="skip" value={plan.skipped.length}>건너뜀 · {formatSize(plan.skippedBytes)} · 게시본과 같음</Count>
      <Count kind="left-out" value={sorted.leftOut.length}>뺀 파일 · {leftOutText(sorted.leftOut)}</Count>
    </>}>
      <FileTable sorted={sorted} plan={plan} />
      <div className="card-foot">
        <Button kind="primary" onClick={() => flow.upload()}>올리고 검증하기</Button>
        <span className="note">
          메타데이터와 파일 목록을 먼저 보내 서명 · 버전을 확인한 뒤 설치 파일을 올립니다. 게시는 검증을 통과한 뒤 따로 누릅니다.
        </span>
      </div>
    </FolderCard>
  );
}

// Below the reason: what was found in the folder. Nothing was sent.
export function Stopped({ flow, state: { sorted, plan } }) {
  return (
    <FolderCard flow={flow} sorted={sorted} counts={<>
      <Count kind="bad" value={sorted.forbidden.length}>{stoppedFilesLabel(sorted.forbidden)} · 아무것도 보내지 않음</Count>
      <Count kind="skip" value={plan.upload.length}>올릴 수 있던 파일 · {formatSize(plan.bytes)}</Count>
      <Count kind="skip" value={plan.skipped.length}>건너뜀 · {formatSize(plan.skippedBytes)}</Count>
    </>}>
      <FileTable sorted={sorted} plan={plan} />
    </FolderCard>
  );
}

const Phase = ({ icon, title, children }) => (
  <div className="phase">
    {icon}
    <span>
      <b>{title}</b>
      <span className="desc">{children}</span>
    </span>
  </div>
);

export function Uploading({ flow, state, now }) {
  const { sorted, plan, upload, published } = state;
  const checking = upload.phase === "metadata";
  const { percent, sent, total, left, file, retry } = uploadProgress(upload, plan, now);
  const { chunkSize } = upload;
  const version = published.data?.versions.timestamp;
  const chunks = plan.installers.length ? Math.ceil(plan.installers[0].size / chunkSize) : 0;
  const installerBytes = plan.installers.reduce((sum, item) => sum + item.size, 0);
  const status = (item) => {
    const { state: step, sent: bytes = 0, chunk, chunks: count } = upload.files[item.path] ?? {};
    if (step === "done") return <span className="done-text">완료</span>;
    if (step === "sending" && count > 1)
      return (
        <>
          <span className="bar mini"><i style={{ width: `${(bytes / item.size) * 100}%` }} /></span>
          <span className="run-text">조각 {chunk} / {count}</span>
        </>
      );
    if (step === "sending") return <span className="run-text">올리는 중</span>;
    return <span className="muted">{checking && !plan.first.includes(item) ? "대기 (메타데이터 확인 뒤)" : "대기"}</span>;
  };
  return (
    <div className="card">
      <div className="progress-head">
        <b>올리는 중</b>
        <span className="percent">{percent}%</span>
        <span>{formatSize(sent)} / {formatSize(total)}</span>
        <span className="muted">{retry ? `연결이 끊겨 다시 시도하는 중 (${retry}번째)` : left}</span>
        <Button onClick={() => flow.cancel()}>취소</Button>
      </div>
      <div className="bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="올리는 중">
        <i style={{ width: `${percent}%` }} />
      </div>
      <div className="phases">
        <Phase title="메타데이터 · 파일 목록 확인"
          icon={checking ? <Spinner /> : <span className="dot ok"><CheckIcon /></span>}>
          {checking ? "서명 · 버전 · 만료 · 목록을 먼저 봅니다" : "서명 · 버전 · 만료 · 목록 이상 없음"}
        </Phase>
        <Phase title="설치 파일 올리기" icon={checking ? <span className="dot">2</span> : <Spinner />}>
          {plan.installers.length
            ? `${chunkSize / 1024 / 1024} MiB 조각 ${file?.chunk ?? 0} / ${file?.chunks ?? chunks} · ${formatSize(installerBytes)}`
            : "새 설치 파일 없음"}
        </Phase>
      </div>
      <FileTable sorted={sorted} plan={plan} status={status} />
      <div className="card-foot">
        <span className="note">
          서버의 임시 영역에만 저장합니다. 게시를 누르기 전까지 게시본{version !== undefined && `(v${version})`}은 바뀌지 않습니다.
          창을 닫거나 취소하면 업로드를 멈추고 임시 파일을 지웁니다.
        </span>
      </div>
    </div>
  );
}
