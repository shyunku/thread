import { useCallback, useEffect, useRef, useState } from "react";
import { ChevIcon, CopyIcon, TickIcon } from "../../../molecules/pickers/icons";
import Toast from "../../../molecules/Toast";
import { Badge, SettingsButton } from "../SettingsUI";
import { addCommand, entryLine, helperCommand, homeFile, removeCommand, serversLine } from "./commands";

const COPIED_MS = 1800;

// [copied, copy]: copy(key, text) puts the text on the clipboard and marks that button for a moment.
export function useCopy() {
  const [copied, setCopied] = useState(null);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      Toast.error("복사하지 못했어요. 다시 눌러 주세요.");
      return;
    }
    setCopied(key);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), COPIED_MS);
  }, []);
  return [copied, copy];
}

// Long lines break after a backslash or a space, never inside a name.
export function Breaking({ text }) {
  return text.split(/(\\+)/).map((part, i) => (i % 2 ? <span key={i}>{part}<wbr /></span> : part));
}

export function CopyButton({ name, done, onClick }) {
  const label = done ? "복사했어요" : "복사";
  return (
    <button type="button" className={"step-dialog__copy" + (done ? " done" : "")} aria-label={`${name} ${label}`} data-tip={label} onClick={onClick}>
      {done ? <TickIcon size={15} strokeWidth={2.4} /> : <CopyIcon />}
    </button>
  );
}
export function CommandRow({ text, name, done, onCopy }) {
  return <div className="ag-cmdrow"><span><Breaking text={text} /></span><CopyButton name={name} done={done} onClick={onCopy} /></div>;
}
function ValueRow({ name, text, done, onCopy }) {
  return <div className="ag-kv"><span className="k">{name}</span><span className="v"><Breaking text={text} /></span><CopyButton name={name} done={done} onClick={onCopy} /></div>;
}

function Fold({ title, start = false, children }) {
  const [open, setOpen] = useState(start);
  const ref = useRef(null), pressed = useRef(false);
  // A fold the user opened comes into view: all of it when it fits, else from its first line.
  useEffect(() => {
    const body = open && pressed.current && ref.current?.closest(".step-dialog__body");
    if (!body) return;
    const box = body.getBoundingClientRect(), own = ref.current.getBoundingClientRect();
    body.scrollTop += Math.min(own.top - box.top - 10, Math.max(0, own.bottom - box.bottom + 14));
  }, [open]);
  return (
    <div className={"ag-fold" + (open ? " open" : "")} ref={ref}>
      <button type="button" aria-expanded={open} onClick={() => { pressed.current = true; setOpen((value) => !value); }}><ChevIcon /><span>{title}</span></button>
      {open && <div className="ag-fold__b">{children}</div>}
    </div>
  );
}

const REMOVE_NOTE = "이 명령으로 먼저 지운 뒤, 위 명령을 다시 실행하세요. AI 앱의 등록만 지워요. 할 일은 그대로예요.";
const BEFORE = `{
  "mcpServers": {
    "notes": { … }
  }
}`;

// What to paste and where, per AI app: the connect window and 명령 다시 보기 (#117.3 mock cmdPart).
// copied: the key of the button pressed last. onCopy(key, build): build(id) makes the text, so that
// the connect window can make the connection first; onCopyPlain(key, text) for texts without the id.
// again: this AI app has a registration already, which has to be deleted first.
export default function CommandPart({ app, id, place, again = false, copied, onCopy, onCopyPlain }) {
  const main = (key = id) => addCommand(app, place, key);
  const head = (label, word) => (
    <div className="ag-lb">
      <span>{label}</span>
      <SettingsButton variant="primary" className="ag-sm" onClick={() => onCopy("main", main)}>{copied === "main" ? <><TickIcon size={13} strokeWidth={2.4} />복사했어요</> : word}</SettingsButton>
    </div>
  );
  const box = <div className={"ag-cmd" + (copied === "main" ? " done" : "")}><Breaking text={main()} /></div>;
  const value = (key, name, text, build) => <ValueRow name={name} text={text} done={copied === key} onCopy={() => (build ? onCopy(key, build) : onCopyPlain(key, text))} />;
  const remove = <CommandRow text={removeCommand(app, place) ?? ""} name="지우는 명령" done={copied === "remove"} onCopy={() => onCopyPlain("remove", removeCommand(app, place))} />;

  if (app === "claude") {
    return (
      <>
        {head("붙여 넣을 명령", "명령 복사")}
        {box}
        <p className="ag-hint">터미널에 붙여 넣고 Enter를 누르세요. 그다음 Claude Code에서 새 대화를 여세요.</p>
        <Fold title="터미널이 없거나, 이미 등록돼 있다고 나오면" start={again}>
          <h4>이미 등록돼 있다고 나오면</h4>
          <p>{REMOVE_NOTE}</p>
          {remove}
          <h4>터미널이 없으면 (VS Code 확장)</h4>
          <p>Claude Code 채팅 칸에 <b>/mcp</b>를 입력하고 <b>Add server</b>를 누른 뒤 아래 값을 넣으세요. 연결 방식은 인터넷 주소가 아니라 이 PC의 명령을 쓰는 쪽을, 저장할 곳은 <b>user</b>를 고르세요.</p>
          {value("name", "이름", place.server)}
          {value("command", "명령", helperCommand(place, id), (key) => helperCommand(place, key))}
        </Fold>
      </>
    );
  }
  if (app === "codex") {
    return (
      <>
        {head("붙여 넣을 명령", "명령 복사")}
        {box}
        <p className="ag-hint">터미널에 붙여 넣고 Enter를 누른 뒤 Codex를 새로 여세요. 할 일을 바꿀 때 Codex가 허락을 물을 수 있어요. 이상이 아니에요. Codex 확장과 ChatGPT PC 앱도 이 연결을 같이 써요.</p>
        <Fold title="이미 등록돼 있다고 나오면">
          <p className="only">{REMOVE_NOTE}</p>
          {remove}
        </Fold>
      </>
    );
  }
  if (app === "desktop") {
    return (
      <>
        <div className="ag-lb"><span>넣는 방법</span></div>
        <ol className="ag-steps">
          <li>Claude Desktop의 <b>설정 &gt; 데스크톱 앱 &gt; 확장 프로그램</b>에서 <b>관리</b>를 누르고 <b>구성 편집</b>을 누르세요. 설정 파일이 있는 폴더가 열려요.</li>
          <li>Claude Desktop을 완전히 끄고, 골라져 있는 파일을 메모장으로 여세요.</li>
          <li>파일이 비어 있거나 {"{ }"}만 있으면 아래 내용으로 모두 바꾸세요. 다른 내용이 있으면 바꾸지 말고 맨 아래 “파일에 이미 내용이 있으면”을 보세요.</li>
          <li>저장하고 Claude Desktop을 다시 여세요.</li>
        </ol>
        <p className="ag-hint">확장 프로그램이 안 보이면 <b>설정 &gt; 개발자 &gt; 구성 편집</b>을 찾아보세요. 메뉴 이름은 Claude Desktop 버전에 따라 달라요.</p>
        {head("설정 파일에 넣을 내용", "내용 복사")}
        {box}
        <Fold title="파일에 이미 내용이 있으면">
          <h4>“mcpServers”가 있으면</h4>
          <p>이미 “{place.server}” 부분이 있으면 먼저 지우세요. 그다음 “mcpServers” 줄 바로 아래에 이 한 줄을 넣으세요. 끝의 쉼표까지 넣어야 해요. “mcpServers”가 비어 있으면 {"{ }"} 안에 넣고, 끝의 쉼표는 빼세요.</p>
          <CommandRow text={entryLine(place, id)} name="추가할 줄" done={copied === "entry"} onCopy={() => onCopy("entry", (key) => entryLine(place, key))} />
          <h4>“mcpServers”가 없으면</h4>
          <p>맨 첫 줄의 {"{"} 바로 아래에 이 한 줄을 넣으세요.</p>
          <CommandRow text={serversLine(place, id)} name="추가할 줄" done={copied === "servers"} onCopy={() => onCopy("servers", (key) => serversLine(place, key))} />
          <h4>이렇게 바뀌면 돼요</h4>
          <div className="ag-ba">
            <div><small>넣기 전</small><pre>{BEFORE}</pre></div>
            <div><small>넣은 뒤</small><pre>{'{\n  "mcpServers": {\n'}<b>{`    "${place.server}": { … },`}</b>{'\n    "notes": { … }\n  }\n}'}</pre></div>
          </div>
        </Fold>
      </>
    );
  }
  return (
    <>
      <div className="ag-lb"><span>AI 앱에 넣을 값</span><Badge>설정 방법만 안내</Badge></div>
      <p className="ag-hint first">Thread에서 직접 확인하지 않은 앱이에요. 연결 방법만 알려 드려요. 메뉴 이름과 되는 기능은 앱마다 달라요.</p>
      {value("name", "이름", place.server)}
      {value("file", "실행할 파일", place.helper)}
      {value("id", "파일 뒤의 값", id, (key) => key)}
      <div className="ag-lb"><span>넣는 곳</span></div>
      <p className="ag-hint first">AI 앱의 설정에서 도구나 서버를 추가하는 곳에 넣거나, 설정 파일에 직접 적으세요.</p>
      <div className="ag-files">
        <span>Cursor</span><code><Breaking text={homeFile(place, ".cursor\\mcp.json")} /></code>
        <span>Gemini CLI</span><code><Breaking text={homeFile(place, ".gemini\\settings.json")} /></code>
      </div>
    </>
  );
}
