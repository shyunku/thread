// Why nothing was published, how to fix it, and how far the verification got.
import { eun, formatDateTime } from "static/js/format";
import { describeFailure, describeStop } from "static/js/tuf/failures";
import { failedChecks } from "static/js/tuf/view";
import { CheckList } from "./Result";
import { Banner, Button, KeyValue } from "./parts";

const Reason = ({ described }) => (
  <div className="card why">
    <div className="card-title">이유</div>
    <div className="why-title">{described.title}</div>
    <KeyValue name="코드"><span className="code bad">{described.code}</span></KeyValue>
    {described.file && <KeyValue name="파일"><span className="path">{described.file}</span></KeyValue>}
    {described.details.map(([name, value]) => <KeyValue key={name} name={name}>{value}</KeyValue>)}
    <div className="fix">
      <b>고치는 법</b>
      {described.fix}
    </div>
  </div>
);

const unchanged = (published) => {
  const version = published.data?.versions.timestamp;
  return version === undefined ? "게시본은 그대로입니다" : `게시본 v${version}${eun(version)} 그대로입니다`;
};

export function StoppedReason({ flow, state: { sorted, published } }) {
  return (
    <>
      <Banner kind="bad" title="올리기 전에 멈췄습니다" sub={`아무 파일도 서버로 보내지 않았습니다 · ${unchanged(published)}`}>
        <Button kind="primary" onClick={() => flow.reset()}>다른 폴더 고르기</Button>
      </Banner>
      <Reason described={describeStop(sorted)} />
    </>
  );
}

function bannerText({ failure, plan, published }, described) {
  const { stage, uploaded, partial, cleaned, keepsUpload } = failure;
  if (failure.code === "PUBLISH_UNKNOWN") return ["게시 결과를 확인하지 못했습니다", "서버에서는 끝났을 수도 있습니다"];
  if (described.damaged) return ["게시 실패 · 게시본을 확인하세요", "파일을 옮기던 중이라 게시본이 섞였을 수 있습니다"];
  const files = keepsUpload ? "올린 파일은 서버 임시 영역에 남아 있습니다"
    : !uploaded && !partial ? "서버에 남은 파일은 없습니다"
    // null while the server is being told to delete the upload.
    : cleaned === null ? "올린 파일을 지우고 있습니다"
    : cleaned === false ? "올린 파일은 24시간 뒤 서버가 지웁니다"
    : partial ? "올리던 파일은 모두 지웠습니다"
    : plan.installers.length && uploaded <= plan.first.length
      ? `먼저 올린 작은 파일 ${uploaded}개는 지웠고 설치 파일은 올리지 않았습니다`
      : `올린 파일 ${uploaded}개는 지웠습니다`;
  const sub = `${unchanged(published)} · ${files}`;
  if (stage === "publish") return ["게시 실패 · 게시본은 그대로입니다", sub];
  if (stage === "verify" || described.check) return ["검증 실패 · 게시하지 않았습니다", sub];
  return ["올리기를 멈췄습니다 · 게시하지 않았습니다", sub];
}

export function Failed({ flow, state, onSignIn }) {
  const { failure, sorted, staged, plan, published } = state;
  const context = { published: published.data, publishedAt: published.at, staged, sorted, plan, now: failure.at, path: failure.path,
    metadataChecked: failure.metadataChecked };
  const described = describeFailure(failure, context);
  const [title, sub] = bannerText(state, described);
  const other = (kind) => <Button kind={kind} onClick={() => flow.reset()}>다른 폴더 고르기</Button>;
  let actions = other("primary");
  if (failure.code === "PUBLISH_UNKNOWN")
    actions = (
      <>
        {described.signIn && <Button kind="primary" onClick={onSignIn}>다시 로그인</Button>}
        <Button kind={described.signIn ? "" : "primary"} onClick={() => flow.checkOutcome()}>결과 다시 확인</Button>
      </>
    );
  else if (described.signIn) actions = <Button kind="primary" onClick={onSignIn}>다시 로그인</Button>;
  else if (failure.keepsUpload)
    actions = <><Button kind="primary" onClick={() => flow.verifyAgain()}>다시 검증하기</Button>{other("")}</>;
  else if (described.again)
    actions = <><Button kind="primary" onClick={() => flow.upload()}>다시 올리기</Button>{other("")}</>;
  return (
    <>
      <Banner kind="bad" title={title} sub={sub}>{actions}</Banner>
      {described.check ? (
        <div className="grid2">
          <Reason described={described} />
          <CheckList rows={failedChecks(described, { ...context, now: failure.at })} note="처음 막힌 곳에서 멈춤" />
        </div>
      ) : (
        <Reason described={{ ...described, details: [...described.details, ["시각", formatDateTime(failure.at)]] }} />
      )}
    </>
  );
}
