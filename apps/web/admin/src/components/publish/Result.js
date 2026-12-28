// The verification: running, passed, and the question before publishing.
import { useState } from "react";
import Dialog from "components/fragments/Dialog";
import { FoldIcon } from "components/fragments/Icons";
import { eul, eun, formatDate, formatDateTime, formatSize, ro } from "static/js/format";
import { CHECKS } from "static/js/tuf/failures";
import { changedKeysText, describeNew, earliestExpiry, expiryRows, foldText, passedChecks, publishOrder, typedVersionFor,
  versionsText } from "static/js/tuf/view";
import { Banner, Button, CheckRow, KeyValue, Spinner, Stat, WarnBox } from "./parts";

export function Verifying({ state: { plan, published } }) {
  const bytes = plan.installers.reduce((sum, item) => sum + item.size, 0);
  const version = published.data?.versions.timestamp;
  return (
    <div className="card">
      <div className="progress-head">
        <Spinner big />
        <b>서버에서 검증하는 중</b>
        <span className="muted">보통 몇 초 걸립니다. 게시본{version === undefined ? "은" : `(v${version})${eun(version)}`} 그대로입니다.</span>
      </div>
      {CHECKS.map(([id, name]) =>
        id === "hash" ? (
          <CheckRow key={id} state="run" name={name}>
            {plan.installers.length ? `올린 설치 파일 ${formatSize(bytes)}의` : "올린 파일의"} sha256을 targets.json과 대조하는 중
          </CheckRow>
        ) : (
          <CheckRow key={id} state="ok" name={name}>이상 없음</CheckRow>
        ))}
    </div>
  );
}

export const CheckList = ({ rows, note }) => (
  <div className="card">
    <div className="card-title">
      검사 {rows.length}가지 <span className="muted">{note}</span>
    </div>
    {rows.map(({ id, name, state, text }) => (
      <CheckRow key={id} state={state} name={name}>{text}</CheckRow>
    ))}
  </div>
);

export function NewReleaseStat({ releases, withSize }) {
  const added = describeNew(releases);
  if (!added)
    return <Stat label="새 릴리스" value={<span className="value none">없음</span>} meta="만료 갱신 · 키 교체만" />;
  return (
    <Stat label="새 릴리스"
      value={<span className="value accent">
        {added.version}
        {added.others > 0 && <span className="same">외 {added.others}개</span>}
        {withSize && added.mandatory && <span className="tag bad">필수</span>}
      </span>}
      meta={`${added.platforms} · ${withSize ? `${added.size} · ` : ""}${added.mandatory ? "필수" : "선택"} 업데이트`} />
  );
}

const Warnings = ({ result, now }) => {
  const added = describeNew(result.releases);
  const { rootRotation, warnings } = result;
  return (
    <>
      {rootRotation && (
        <WarnBox title={`root가 v${rootRotation.from} → v${rootRotation.to}${ro(rootRotation.to)} 바뀝니다.`}>
          {changedKeysText(rootRotation)}. 게시한 뒤 apps/desktop/public/resources/update-trust/root.json을 v{rootRotation.to}{ro(rootRotation.to)} 바꿔 커밋해야
          다음 빌드가 됩니다. 이전 trust 폴더는 게시를 확인한 뒤에 지우세요.
        </WarnBox>
      )}
      {added?.mandatory && (
        <WarnBox title={`${added.mandatoryVersion}${eun(added.mandatoryVersion)} 필수 업데이트입니다.`}>
          {added.mandatoryVersion}보다 낮은 앱은 {added.mandatoryVersion} 이상으로 올려야 계속 쓸 수 있고, 다음 저장소에서도 필수로
          남습니다.
        </WarnBox>
      )}
      {warnings.length > 0 && (
        <WarnBox title="한 달 안에 만료됩니다.">
          {warnings.map(({ role, expires }) => `${role} ${formatDate(expires)}`).join(" · ")}. 만료되면 설치된 앱이 업데이트를 확인하지
          못합니다. 새 만료일로 다시 서명하는 것이 좋습니다.
        </WarnBox>
      )}
    </>
  );
};

function Releases({ releases }) {
  const [open, setOpen] = useState(false);
  const added = releases.filter((row) => row.status === "new");
  const live = releases.filter((row) => row.status !== "new");
  const row = ({ path, platform, arch, version, mandatory, length, status }) => (
    <tr key={path}>
      <td><span className="tag ok">{platform}</span></td>
      <td>{arch}</td>
      <td className="strong wrap">{version}</td>
      <td>{mandatory ? <span className="tag bad">필수</span> : "아니오"}</td>
      <td className="right">{formatSize(length)}</td>
      <td>{status === "new" ? <span className="tag accent">새로 추가</span> : <span className="tag">게시됨</span>}</td>
    </tr>
  );
  return (
    <div className="card">
      <div className="card-title">
        릴리스 <span className="muted">releases.json · {releases.length}개</span>
      </div>
      <table className="tbl">
        <thead>
          <tr>
            <th style={{ width: 90 }}>플랫폼</th>
            <th style={{ width: 90 }}>아키텍처</th>
            <th>버전</th>
            <th>필수</th>
            <th className="right">크기</th>
            <th style={{ width: 140 }}>상태</th>
          </tr>
        </thead>
        <tbody>
          {added.map(row)}
          {live.length > 0 && (
            <tr className="fold">
              <td colSpan={6}>
                <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
                  <FoldIcon open={open} />
                  {open ? "게시된 릴리스 접기" : foldText(live)}
                </button>
              </td>
            </tr>
          )}
          {open && live.map(row)}
        </tbody>
      </table>
    </div>
  );
}

const Order = ({ number, last, title, muted, path, state }) => (
  <div className="order">
    <span className={"number" + (last ? " last" : "")}>{number}</span>
    <span className="text">
      <b>{title}</b>
      {muted && <> <span className="muted">{muted}</span></>}
      {path && <span className="path">{path}</span>}
    </span>
    {state && <span className={"state" + (state === "넣는 중" ? " run" : "")}>{state}</span>}
  </div>
);

export function PublishOrder({ plan, version, publishing }) {
  const { installers, metadata } = publishOrder(plan);
  const state = (text) => (publishing ? text : undefined);
  return (
    <>
      <Order number={1} title="설치 파일" path={installers ?? "새 설치 파일 없음"}
        state={state(installers ? "넣는 중" : "없음")} />
      <Order number={2} title="메타데이터" path={metadata} state={state(installers ? "대기" : "넣는 중")} />
      <Order number={3} last title="timestamp.json" state={state("대기")}
        muted={publishing ? null : "마지막에 바꿔야 앱이 새 버전을 보기 시작합니다"} />
      <div className="note" style={{ marginTop: publishing ? 8 : 6 }}>
        {publishing ? "" : "중간에 "}실패하면 바꾼 파일을 되돌려 v{version}{eul(version)} 그대로 둡니다.
      </div>
    </>
  );
}

export function Result({ flow, state, now, onPublish }) {
  const { sorted, plan, result, published } = state;
  const { current, next, rootRotation, expires, releases } = result;
  return (
    <>
      <Banner kind="ok" title="검증 통과 · 게시할 수 있습니다"
        sub={`${sorted.name} · ${formatDateTime(result.at)} 검증 · 올린 파일 ${result.plan.length}개는 서버 임시 영역에 있습니다`}>
        <Button kind="primary" onClick={onPublish}>v{next.timestamp} 게시하기</Button>
        <Button kind="danger" onClick={() => flow.reset()}>취소하고 지우기</Button>
      </Banner>
      <Warnings result={result} now={now} />
      <div className="grid3">
        <Stat label="메타데이터 버전" meta={versionsText(next)}
          value={<span className="value accent">
            <span className="was">v{current.timestamp}</span><span className="arrow">→</span>v{next.timestamp}
          </span>} />
        {rootRotation ? (
          <Stat label="root" meta={`이전 root v${rootRotation.from} 서명 확인 · 만료 ${formatDate(expires.root)}`}
            value={<span className="value warn">
              <span className="was">v{rootRotation.from}</span><span className="arrow">→</span>v{rootRotation.to}
            </span>} />
        ) : (
          <Stat label="root" meta={`만료 ${formatDate(expires.root)}`}
            value={<span className="value">v{next.root} <span className="same">그대로</span></span>} />
        )}
        <NewReleaseStat releases={releases} withSize />
      </div>
      <div className="grid2">
        <CheckList rows={passedChecks(result, plan, now)} note="모두 통과" />
        <div className="stack">
          <div className="card">
            <div className="card-title">만료</div>
            <table className="tbl">
              <thead>
                <tr><th>메타데이터</th><th>지금 게시본</th><th>새 저장소</th></tr>
              </thead>
              <tbody>
                {expiryRows(result, published.data?.expires).map((row) => (
                  <tr key={row.role}>
                    <td className="first">{row.role}</td>
                    <td>{row.live}</td>
                    <td className="strong">{row.next}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card">
            <div className="card-title">게시 순서</div>
            <PublishOrder plan={result.plan} version={current.timestamp} />
          </div>
        </div>
      </div>
      <Releases releases={releases} />
    </>
  );
}

export function ConfirmDialog({ result, onClose, onConfirm }) {
  const [typed, setTyped] = useState("");
  const { current, next, rootRotation, expires, releases } = result;
  const added = describeNew(releases);
  const expected = typedVersionFor(result);
  const allowed = expected === null || typed.trim() === expected;
  const version = next.timestamp;
  return (
    <Dialog title={`v${version}${eul(version)} 게시할까요?`} onClose={onClose}>
      <KeyValue name="메타데이터">v{current.timestamp} → <b>v{version}</b></KeyValue>
      <KeyValue name="새 릴리스">
        {added ? (
          <>
            <b>{added.version}</b>{added.others > 0 && ` 외 ${added.others}개`} ({added.platforms} · {added.size}){" "}
            {added.mandatory ? <span className="tag bad">필수</span> : "· 선택 업데이트"}
          </>
        ) : "없음 (만료 갱신 · 키 교체만)"}
      </KeyValue>
      <KeyValue name="root">{rootRotation ? <><b>v{rootRotation.from} → v{rootRotation.to}</b> ({changedKeysText(rootRotation)})</> : `v${next.root} 그대로`}</KeyValue>
      <KeyValue name="만료">{formatDate(earliestExpiry(expires))}</KeyValue>
      {rootRotation && (
        <WarnBox title="root를 바꿉니다.">
          게시한 뒤 앱에 든 update-trust/root.json을 v{rootRotation.to}{ro(rootRotation.to)} 바꿔 커밋하세요.
        </WarnBox>
      )}
      {added?.mandatory && (
        <WarnBox title={`${added.mandatoryVersion}${eul(added.mandatoryVersion)} 필수로 게시합니다.`}>
          낮은 버전 앱은 올려야 계속 쓸 수 있고 되돌릴 수 없습니다.
        </WarnBox>
      )}
      <p>
        설치 파일 → 메타데이터 → timestamp.json 순서로 넣습니다. 설치된 앱은 15초 안에 새 버전을 확인합니다. 게시를 되돌리려면
        새로 서명한 저장소를 다시 올려야 합니다.
      </p>
      {expected !== null && (
        <div className="typed">
          <label htmlFor="publish-version">확인을 위해 메타데이터 버전 {expected}{eul(expected)} 입력하세요</label>
          <input id="publish-version" className={"field" + (allowed ? " match" : "")} value={typed} placeholder={expected}
            spellCheck={false} autoComplete="off" autoFocus onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && allowed) onConfirm(); }} />
        </div>
      )}
      <div className="actions">
        <Button kind="ghost" onClick={onClose}>취소</Button>
        <Button kind={expected === null ? "primary" : "danger"} disabled={!allowed} onClick={onConfirm}>v{version} 게시</Button>
      </div>
    </Dialog>
  );
}
