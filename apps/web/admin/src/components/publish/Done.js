// While RMS publishes, and after.
import { ExternalIcon } from "components/fragments/Icons";
import { formatDate, formatDateTime, ro } from "static/js/format";
import { publicTimestampUrl } from "static/js/tuf/api";
import { daysLeftText, describeNew, earliestExpiry } from "static/js/tuf/view";
import { NewReleaseStat, PublishOrder } from "./Result";
import { Banner, Button, CheckRow, Spinner, Stat } from "./parts";

// RMS copies and verifies everything once more, then moves the files within moments. It does not report
// the step it is at, so the rows show the order, not a measured position.
export function Publishing({ state: { result } }) {
  return (
    <div className="card">
      <div className="progress-head">
        <Spinner big />
        <b>게시하는 중</b>
        <span className="muted">서버에서 진행하므로 창을 닫아도 끝까지 진행됩니다</span>
      </div>
      <PublishOrder plan={result.plan} version={result.current.timestamp} publishing />
    </div>
  );
}

function PublicCheck({ flow, check, version }) {
  const url = publicTimestampUrl();
  const link = (
    <a className="link" href={url} target="_blank" rel="noreferrer">
      {url} <ExternalIcon />
    </a>
  );
  if (check.status === "checking") return <CheckRow state="run" name="공개 주소">{url} 확인하는 중</CheckRow>;
  if (check.status === "ok") return <CheckRow state="ok" name="공개 주소">{link} · v{check.version}</CheckRow>;
  const again = <button type="button" className="link" onClick={() => flow.checkPublic(version)}>다시 확인</button>;
  return (
    <CheckRow state="bad" name="공개 주소">
      {link} · {check.status === "different"
        ? `아직 v${check.version}입니다. 잠시 뒤에도 같으면 RMS 볼륨과 CDN 캐시를 확인하세요.`
        : "읽지 못했습니다."} {again}
    </CheckRow>
  );
}

export function Done({ flow, state: { sorted, result, outcome, publicCheck }, now }) {
  const { next, expires, servedMatches, alreadyPublished } = outcome;
  // The same repository was published first from another window or over SSH. RMS then compares it with itself;
  // what it changed is in the verification from before.
  const { current, releases, rootRotation } = alreadyPublished ? result : outcome;
  const added = describeNew(releases);
  const expiry = earliestExpiry(expires);
  return (
    <>
      <Banner kind="ok" title={alreadyPublished ? `이미 게시되어 있습니다 · 메타데이터 v${next.timestamp}` : `게시 완료 · 메타데이터 v${next.timestamp}`}
        sub={alreadyPublished
          ? "이번에 바꾼 파일은 없습니다 · 언제 누가 게시했는지는 아래 게시 기록에서 확인하세요"
          : `${formatDateTime(outcome.at)} · admin · 관리자 웹`}>
        <Button onClick={() => flow.reset()}>처음으로</Button>
      </Banner>
      <div className="grid3">
        <Stat label="게시된 버전" value={<span className="value accent">v{next.timestamp}</span>} meta={`이전 v${current.timestamp}`} />
        <NewReleaseStat releases={releases} />
        <Stat label="메타데이터 만료" value={<span className="value">{formatDate(expiry)}</span>}
          meta={`${daysLeftText(expiry, now)} · 한 달 전에 다시 서명`} />
      </div>
      <div className="card">
        <div className="card-title">게시 뒤 확인</div>
        <CheckRow state={servedMatches ? "ok" : "bad"} name="게시본 대조">
          {servedMatches
            ? `서버가 /tuf/의 timestamp.json을 다시 읽어 ${alreadyPublished ? "올린" : "방금 게시한"} 파일과 같은지 확인했습니다`
            : `/tuf/의 timestamp.json이 ${alreadyPublished ? "올린" : "방금 게시한"} 파일과 다릅니다. compose.yaml의 rms 볼륨 두 마운트가 같은 볼륨인지 확인하세요.`}
        </CheckRow>
        <PublicCheck flow={flow} check={publicCheck} version={next.timestamp} />
        <CheckRow state="wait" name="앱에서">
          설치된 앱은 15초마다 확인합니다. 한 대에서 {added ? `${added.version} 알림 · 다운로드 · 재시작을` : "업데이트 확인 오류가 없는지"}{" "}
          확인하세요.
        </CheckRow>
        <CheckRow state="wait" name="로컬">
          {sorted.name} 폴더는 다음 게시의 previous로 보관하세요.
          {rootRotation && ` 앱의 update-trust/root.json을 v${rootRotation.to}${ro(rootRotation.to)} 바꿔 커밋하세요.`}
        </CheckRow>
      </div>
    </>
  );
}
