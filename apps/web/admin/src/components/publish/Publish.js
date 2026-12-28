// "Publish": uploads a locally signed TUF repository, lets RMS verify it against the published one and
// publishes it (#68). The work itself is in static/js/tuf/flow.js.
import { useEffect, useRef, useState } from "react";
import { formatDate } from "static/js/format";
import { droppedFolder } from "static/js/tuf/folder";
import { earliestExpiry, newestVersion } from "static/js/tuf/view";
import { Done, Publishing } from "./Done";
import Entry from "./Entry";
import { Failed, StoppedReason } from "./Failed";
import { Picked, Stopped, Uploading } from "./Folder";
import History from "./History";
import { ConfirmDialog, Result, Verifying } from "./Result";
import Stepper, { stepsOf } from "./Stepper";

function CurrentBox({ published, justNow }) {
  const { status, data, at } = published;
  if (status === "none")
    return (
      <div className="current-box">
        <div>
          <div className="label">현재 게시본</div>
          <div className="none">없음</div>
        </div>
        <div className="meta">/tuf/metadata/root.json이<br />서버에 없습니다</div>
      </div>
    );
  if (!data)
    return (
      <div className="current-box">
        <div>
          <div className="label">현재 게시본</div>
          <div className="version">?</div>
        </div>
        <div className="meta">{status === "loading" ? "불러오는 중" : "불러오지 못했습니다"}</div>
      </div>
    );
  const when = status === "error" ? "다시 불러오지 못함" : justNow ? "방금 게시" : at && `${formatDate(at)} 게시`;
  return (
    <div className="current-box">
      <div>
        <div className="label">현재 게시본</div>
        <div className="version">v{data.versions.timestamp}</div>
      </div>
      <div className="meta">
        최신 {newestVersion(data.releases) ?? "없음"} · root v{data.versions.root}
        <br />
        만료 {formatDate(earliestExpiry(data.expires))}{when && ` · ${when}`}
      </div>
    </div>
  );
}

// A folder can be dropped anywhere on the page. Elsewhere a drop does nothing, instead of the browser
// opening the file and leaving the page.
function useFolderDrop(flow) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const accepts = () => flow.state.screen === "entry" && !flow.state.reading &&
      !["none", "error"].includes(flow.state.published.status);
    const hasFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes("Files");
    const over = (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (accepts()) setDragging(true);
      else event.dataTransfer.dropEffect = "none";
    };
    const leave = (event) => {
      if (!event.relatedTarget) setDragging(false);
    };
    const drop = (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      if (accepts()) flow.pickEntry(droppedFolder(event.dataTransfer));
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [flow]);
  return dragging;
}

export default function Publish({ flow, onSignIn }) {
  const [state, setState] = useState(flow.state);
  const [confirming, setConfirming] = useState(false);
  const page = useRef(null);
  const dragging = useFolderDrop(flow);
  const { screen } = state;

  useEffect(() => {
    setState(flow.state);
    const unsubscribe = flow.subscribe(setState);
    flow.load();
    return unsubscribe;
  }, [flow]);
  useEffect(() => {
    const scroller = page.current.parentElement;
    if (scroller) scroller.scrollTop = 0;
    setConfirming(false);
  }, [screen]);

  const now = flow.now();
  const shared = { flow, state, now, onSignIn };
  return (
    <div className="publish" ref={page}>
      <div className="page-head">
        <div>
          <h2>업데이트 게시</h2>
          <p>
            이 PC에서 오프라인 키로 서명한 TUF 저장소(repo-N)를 올리면 서버가 현재 게시본 기준으로 검증한 뒤 게시합니다. 서명
            키는 올리지 않습니다.
          </p>
        </div>
        <div className="right">
          <CurrentBox published={state.published} justNow={screen === "done" && !state.outcome.alreadyPublished} />
        </div>
      </div>
      <Stepper steps={stepsOf(state, now)} />
      <div className="stack">
        {screen === "entry" && <Entry {...shared} dragging={dragging} />}
        {screen === "stopped" && (
          <>
            <StoppedReason {...shared} />
            {state.sorted.forbidden.length > 0 && <Stopped {...shared} />}
          </>
        )}
        {screen === "picked" && <Picked {...shared} />}
        {screen === "upload" && <Uploading {...shared} />}
        {screen === "verifying" && <Verifying {...shared} />}
        {screen === "result" && <Result {...shared} onPublish={() => setConfirming(true)} />}
        {screen === "failed" && <Failed {...shared} />}
        {screen === "publishing" && <Publishing {...shared} />}
        {screen === "done" && <Done {...shared} />}
        {(screen === "entry" || screen === "done") && <History {...shared} />}
      </div>
      {confirming && screen === "result" && (
        <ConfirmDialog result={state.result} onClose={() => setConfirming(false)} onConfirm={() => flow.publish()} />
      )}
    </div>
  );
}
