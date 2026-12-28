import { useEffect, useRef, useState } from "react";
import { APP_NAMES, AppIcon } from "../../../components/agent/connectionText";
import { agentAction, agentError, agentView, useAgentView } from "../../../components/agent/agentStore";
import { releaseTicket, withCheck } from "../../../components/agent/useAgentCheck";
import { subjectParticle } from "../../../molecules/pickers";
import { AlertIcon, ShieldIcon, TickIcon } from "../../../molecules/pickers/icons";
import Toast from "../../../molecules/Toast";
import { SettingsButton } from "../SettingsUI";
import StepDialog, { Callout } from "../data/StepDialog";
import CommandPart, { useCopy } from "./CommandPart";
import { ADD_ONLY, flipRight, rightsOf, RightTiles, widens } from "./RightsFields";

export const CONNECT_WHY = "AI 앱을 새로 연결하려면 확인이 필요해요.";
const APPS = ["claude", "codex", "desktop", "other"];
const COPY_AGAIN = "시간이 지나서 명령이 바뀌었어요. 다시 복사해 주세요.";
// What to say to the AI app, by what it may do.
const SAY = (rights) => (!rights.read ? ["내일 할 일에 우유 사기 넣어 줘"] : rights.write ? ["오늘 할 일 보여 줘", "밀린 일 전부 내일로 옮겨 줘"] : ["오늘 할 일 보여 줘", "이번 주에 끝낸 일 알려 줘"]);

// AI 앱 연결 (#117.3 mock addDialog, one screen): the AI app, its rights and what to paste there. The
// connection exists from the first copy of anything that holds its id; closing before that leaves
// nothing behind. check: the ticket of the user check, with the id main chose for this window.
export default function AddDialog({ check, ask, onClose }) {
  const view = useAgentView();
  const [held, setHeld] = useState(check);
  const [app, setApp] = useState("claude");
  const [rights, setRights] = useState({ read: true, write: true, delete: false });
  const [refused, setRefused] = useState(false); // the last right cannot be turned off
  const [copied, copy] = useCopy();
  const queue = useRef(Promise.resolve());
  const latest = useRef({ held: check, made: null });
  const id = held.newId;
  const own = view.connections.find((connection) => connection.id === id);
  const joined = !!own?.client;
  if (own) latest.current.made = id;
  // Read when it runs, not when it was asked for: what is on the screen counts.
  latest.current.app = app;
  latest.current.rights = rights;
  latest.current.joined = joined;
  // Once the AI app is here, what main has counts: a choice made at that moment may not be in it.
  const shown = joined ? rightsOf(own) : rights, kind = joined ? own.app : app;
  useEffect(() => () => releaseTicket(latest.current.held?.ticket), []);

  const failed = (error) => {
    if (error?.message !== "VAULT_LOCKED") Toast.error(agentError(error?.message));
    return null;
  };
  // Makes the connection, or changes it while the AI app has not come yet. Resolves to its id, null when
  // it could not. After a while main asks for the user check again, and then the id is a new one: the
  // connection of the old id goes, unless the AI app came with it while the user was asked. That one
  // stays, and the new one goes.
  const connect = () => {
    const run = queue.current.then(async () => {
      const now = latest.current;
      const result = await withCheck(ask, { purpose: "connect", why: CONNECT_WHY }, ({ ticket }) => agentAction("connect", { ticket, app: now.app, ...now.rights }), now.held);
      if (!result) return null;
      if (result.check !== now.held) {
        const old = now.made, before = old && agentView().connections.find((connection) => connection.id === old);
        if (before?.client) {
          releaseTicket(result.check.ticket);
          await agentAction("cut", result.check.newId).catch(() => {});
          return old;
        }
        now.held = result.check;
        setHeld(result.check);
        if (old) {
          await agentAction("cut", old).catch(() => {});
          // Made while the old one still had it, main gave this one the name with a number.
          if (before && before.app === now.app) await agentAction("update", { id: result.check.newId, patch: { name: before.name } }).catch(() => {});
        }
      }
      now.made = result.check.newId;
      return now.made;
    }).catch(failed);
    queue.current = run;
    return run;
  };

  // What was copied or registered before does not work any more.
  const changedId = (made) => { if (made && made !== id) Toast.warn(COPY_AGAIN); };

  const pickApp = (next) => {
    if (next === app) return;
    setApp(next);
    latest.current.app = next;
    if (latest.current.made) void connect();
  };
  const flip = async (key) => {
    const next = flipRight(shown, key);
    setRefused(!next);
    if (!next) return;
    if (!joined) {
      setRights(next);
      latest.current.rights = next;
      if (latest.current.made) void connect().then(changedId);
      return;
    }
    // The AI app uses it already: a change of its rights, with the check for more of them.
    try {
      if (widens(shown, next)) {
        const spec = { purpose: "rights", connection: id, why: `${own.name}의 권한을 늘리려면 확인이 필요해요.` };
        const result = await withCheck(ask, spec, ({ ticket }) => agentAction("update", { id, patch: next, ticket }));
        if (!result) return;
        releaseTicket(result.check.ticket);
      } else await agentAction("update", { id, patch: next });
      setRights(next);
    } catch (error) {
      failed(error);
    }
  };
  const copyWithId = async (key, build) => {
    const made = latest.current.joined ? id : await connect();
    if (made) await copy(key, build(made));
  };
  // The command selected and copied by hand counts too.
  const onCopyEvent = () => {
    if (latest.current.made === id || !String(document.getSelection() ?? "").includes(id)) return;
    void connect().then(changedId);
  };

  // Two registrations of one AI app share a name there. Codex puts the new one in the place of the old
  // one; Claude Code refuses it and Claude Desktop keeps using the old one, until that is deleted.
  const same = kind !== "other" && view.connections.find((connection) => connection.app === kind && connection.id !== id);
  const later = "전에 만든 연결은 “연결됐어요”가 나온 뒤에 끊어 주세요.";
  const sameText = !joined && {
    claude: `전에 만든 등록을 먼저 지워야 새 연결을 쓸 수 있어요. 지우는 명령은 아래에 있어요. ${later}`,
    desktop: `설정 파일에 전에 넣은 “${view.server}” 부분을 먼저 지워야 새 연결을 쓸 수 있어요. ${later}`,
  }[app];
  const sameNote = same && <Callout tone="info">이미 연결한 <b>{same.name}</b>{subjectParticle(same.name)} 있어요. {sameText || "새로 등록하면 전에 만든 연결은 쓰이지 않으니 연결 목록에서 끊어 주세요."}</Callout>;
  const rightsPart = (
    <>
      <div className="ag-lb"><span>권한</span></div>
      <RightTiles rights={shown} onFlip={flip} />
      {refused ? <p className="ag-hint need">권한은 하나 이상 켜 두어야 해요.</p> : (
        <p className="ag-hint row"><AlertIcon size={13} /><span>
          {shown.read ? "읽은 내용은 이 AI 앱을 만든 회사로 전송돼요. 완료한 할 일도 읽을 수 있어요." : ADD_ONLY}
          {shown.delete && " 지운 것은 이 PC에서 14일 동안 되돌릴 수 있어요."}
        </span></p>
      )}
      <p className="ag-hint row sec"><ShieldIcon size={13} strokeWidth={2} /><span>비밀 카테고리는 이름도 할 일도 보이지 않아요. AI가 요청하면 그때 골라서 허용해요.</span></p>
    </>
  );
  return (
    <StepDialog title="AI 앱 연결" className="ag-dlg add-dlg" onClose={onClose}
      footer={(
        <>
          <span className={"l" + (joined ? " ok" : "")} role="status">
            {joined ? <TickIcon size={16} strokeWidth={2.4} /> : <i className="step-dialog__spinner" aria-hidden="true" />}
            <span>{joined ? `연결됐어요 · ${own.client.name}` : "기다리는 중 · 연결되면 바로 알려 드려요"}</span>
          </span>
          <span className="r">
            <SettingsButton variant={joined ? "primary" : "default"} onClick={onClose}>{joined ? "완료" : own ? "나중에 하기" : "취소"}</SettingsButton>
          </span>
        </>
      )}>
      <div className="add-dlg__body" onCopy={onCopyEvent}>
        {joined ? (
          <>
            {/* Once connected, what to say takes the place of the choice and the command. */}
            <div className="ag-done"><TickIcon size={20} strokeWidth={2.4} /><div>
              <b>이제 {kind === "other" ? "AI 앱" : APP_NAMES[kind]}에 이렇게 말해 보세요</b>
              {SAY(shown).map((text) => <span key={text}>“{text}”</span>)}
            </div></div>
            {sameNote}
            {rightsPart}
          </>
        ) : (
          <>
            <div className="ag-lb"><span>AI 앱</span></div>
            <div className="ag-apps" role="radiogroup" aria-label="AI 앱">
              {APPS.map((key) => (
                <button key={key} type="button" role="radio" aria-checked={app === key} className={"ag-app" + (app === key ? " on" : "")} onClick={() => pickApp(key)}>
                  <AppIcon app={key} size={20} /><span>{APP_NAMES[key]}</span>
                </button>
              ))}
            </div>
            {rightsPart}
            {sameNote}
            <CommandPart key={app} app={app} id={id} place={view} again={!!same} copied={copied} onCopy={copyWithId} onCopyPlain={copy} />
          </>
        )}
      </div>
    </StepDialog>
  );
}
