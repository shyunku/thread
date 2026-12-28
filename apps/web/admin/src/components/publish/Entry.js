import { useRef } from "react";
import { UploadIcon } from "components/fragments/Icons";
import { filesFromInput } from "static/js/tuf/folder";
import { describeFailure } from "static/js/tuf/failures";
import { Button, WarnBox } from "./parts";

const Rule = ({ name, plain, tag, children }) => (
  <div className="rule">
    <span className={"key" + (plain ? " plain" : "")}>{name}</span>
    <span className="value">{children}</span>
    {tag === "stop" && <span className="tag bad">멈춤</span>}
    {tag === "out" && <span className="tag warn">뺌</span>}
  </div>
);

const Rules = () => (
  <div className="card rules">
    <div className="card-title">올라가는 것</div>
    <Rule name="metadata/">root.json · N.root.json · targets.json · snapshot.json · timestamp.json</Rule>
    <Rule name="targets/">releases.json · win/x64/&lt;버전&gt;/installer.exe</Rule>
    <Rule name="">이미 게시된 설치 파일과 해시가 같은 파일은 다시 올리지 않습니다.</Rule>
    <div className="gap" />
    <div className="card-title">받지 않는 것</div>
    <Rule name="*.pem, *.key" tag="stop">개인키. 폴더 어디에 있든 아무것도 보내지 않고 멈춤</Rule>
    <Rule name="*passphrase*.json" tag="stop">키 비밀번호 파일 (release-passphrases.json 등)</Rule>
    <Rule name="plan-N.json, .env" tag="stop">릴리스 계획 · 환경 변수 파일</Rule>
    <Rule name="READY" tag="out">로컬 확인 표시. 빼고 올림</Rule>
    <Rule name="그 밖의 위치" plain tag="out">metadata/ · targets/ 밖의 파일은 빼고 올림</Rule>
  </div>
);

function PublishedNotice({ flow, published, onSignIn }) {
  if (published.status === "none")
    return (
      <WarnBox title="서버에 게시된 저장소가 없습니다.">
        이 화면은 이미 게시된 root를 기준으로만 검증하므로 첫 게시는 하지 않습니다. docs/production.md 6.4 절차(SSH)로 먼저
        게시하세요.
      </WarnBox>
    );
  if (published.status !== "error") return null;
  const { title, fix, signIn } = describeFailure(published.failure);
  return (
    <WarnBox title={`${title}.`} action={signIn
      ? <Button onClick={onSignIn}>다시 로그인</Button>
      : <Button onClick={() => flow.load()}>다시 불러오기</Button>}>
      {signIn ? "다시 로그인하면 이어서 쓸 수 있습니다." : `게시본을 알아야 폴더를 비교할 수 있습니다. ${fix}`}
    </WarnBox>
  );
}

export default function Entry({ flow, state, dragging, onSignIn }) {
  const input = useRef(null);
  const { published, reading, notice } = state;
  const off = published.status === "none" || published.status === "error";
  const title = reading ? "폴더를 확인하는 중" : dragging ? "놓으면 폴더 안 파일을 먼저 확인합니다" : "repo-N 폴더를 여기에 끌어 놓으세요";
  const onChange = (event) => {
    // Copied before the reset: the list belongs to the input. The reset lets the same folder be picked again.
    const files = [...event.target.files];
    event.target.value = "";
    if (files.length) flow.pick(async () => filesFromInput(files));
  };
  return (
    <>
      <PublishedNotice flow={flow} published={published} onSignIn={onSignIn} />
      <div className="entry">
        <div className={"dropzone" + (dragging ? " over" : "") + (off ? " off" : "")}
          onClick={off || reading ? undefined : () => input.current.click()}>
          <UploadIcon />
          <div className="title">{title}</div>
          {notice ? (
            <div className="sub bad" role="alert">{notice}</div>
          ) : (
            <div className="sub">.local\release\repo-N 폴더를 통째로 고르면 됩니다. 파일은 아직 올라가지 않습니다.</div>
          )}
          <Button kind="primary" disabled={off || reading}>폴더 선택</Button>
          <input ref={input} type="file" webkitdirectory="" multiple hidden onChange={onChange}
            onClick={(event) => event.stopPropagation()} aria-label="repo-N 폴더" />
        </div>
        <Rules />
      </div>
    </>
  );
}
