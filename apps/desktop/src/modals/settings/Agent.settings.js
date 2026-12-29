import "../../components/agent/agent.scss";
import "./Data.settings.scss";
import "./Agent.settings.scss";
import { useEffect, useRef, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import {
  ACTIVITY_STEP, agentAction, agentError, loadAgentView, reloadActivity, useAgentActivity, useAgentView,
} from "../../components/agent/agentStore";
import ResultDialog from "../../components/agent/ResultDialog";
import useAgentCheck, { releaseTicket } from "../../components/agent/useAgentCheck";
import { requestUnlock } from "../../components/LockScreen";
import useClock from "../../hooks/UseClock";
import { subjectParticle } from "../../molecules/pickers";
import { AlertIcon, LockIcon, PlugIcon } from "../../molecules/pickers/icons";
import Toast from "../../molecules/Toast";
import { prefsSelector, setPrefs } from "../../store/prefsSlice";
import { formatClock } from "../../utils/timeDisplay";
import { useTimeFormat } from "../../utils/timeFormat";
import ActivityList from "./agent/ActivityList";
import AddDialog, { CONNECT_WHY } from "./agent/AddDialog";
import { ClearDialog, CommandDialog, CutDialog, RenameDialog, RightsDialog, SecretDialog, TurnOnDialog } from "./agent/ConnectionDialogs";
import ConnectionList from "./agent/ConnectionList";
import { useModalOpen } from "./Photo.settings";
import { SettingsButton, SettingsCard, SettingsPage, SettingsRow, Skeleton, Toggle } from "./SettingsUI";

const TITLE = "MCP";
const SWITCH = "AI 앱이 할 일을 읽고 바꾸게 하기";
const ON_WHY = "AI 앱이 할 일을 읽고 바꾸게 하려면 확인이 필요해요.";
const OF_ONE = { rename: RenameDialog, rights: RightsDialog, secret: SecretDialog, command: CommandDialog, cut: CutDialog };

function Notice({ tone, children, action }) {
  return <div className={`ag-callout ${tone}`} role="status"><AlertIcon size={16} /><span>{children}</span>{action}</div>;
}

// The settings window stays open over the lock screen: nothing of the connections is left in it.
function Locked({ modalRef }) {
  const unlock = () => { if (!requestUnlock()) modalRef?.current?.close(); };
  return (
    <div className="ag-cover">
      <span className="i" aria-hidden="true"><LockIcon size={20} /></span>
      <b>Thread가 잠겨 있어요</b>
      <p>잠금을 풀면 연결과 최근 활동이 다시 보여요. 잠겨 있는 동안에는 AI 앱도 할 일을 볼 수 없어요.</p>
      <SettingsButton variant="primary" className="ag-sm" onClick={unlock}>잠금 풀기</SettingsButton>
    </div>
  );
}

// 설정 > MCP (#117.3 mock agentPage): AI apps on this PC that may read and change tasks, what each
// may do, and what they did. Whatever gives them more asks for the user check first.
const SettingAgent = ({ modalRef }) => {
  const view = useAgentView();
  const { on, connections, locked, loaded, problem } = view;
  const pageRef = useRef(null);
  const open = useModalOpen(pageRef);
  const openRef = useRef(open);
  openRef.current = open;
  const [ask, checkElement] = useAgentCheck();
  const [dialog, setDialog] = useState(null); // { type, id?, check?, ids? }
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false); // the view could not be asked for
  const [limit, setLimit] = useState(ACTIVITY_STEP);
  // The list is asked for here: it also says whether there is anything to show while the switch is off,
  // and how many changes the clear question is about.
  const { agentChangesOnly: changesOnly } = useSelector(prefsSelector), dispatch = useDispatch();
  const activity = useAgentActivity({ limit, changesOnly, active: open && loaded });
  const now = useClock((time) => Math.floor(time / 10000) * 10000);
  const timeFormat = useTimeFormat();
  const close = () => setDialog(null);

  const load = () => { setFailed(false); void loadAgentView().then((next) => setFailed(!next.loaded)); };
  // Closed settings start again from the first page of the list.
  useEffect(() => { if (open) load(); else { close(); setLimit(ACTIVITY_STEP); } }, [open]);
  useEffect(() => { if (locked) close(); }, [locked]);

  const turnOff = async () => {
    setBusy(true);
    try { await agentAction("toggle", { on: false }); } catch (error) { Toast.error(agentError(error?.message)); } finally { setBusy(false); }
  };
  const turnOn = async () => {
    const check = await ask({ purpose: "on", why: ON_WHY });
    if (!check) return;
    setBusy(true);
    let keep = false;
    try {
      const next = await agentAction("toggle", { on: true, ticket: check.ticket });
      // The same check covers the first connection. Not over a lock or closed settings: the window
      // would be there when they are opened again, with a ticket that is no longer good.
      keep = openRef.current && !next.problem && !next.locked && !next.connections.length;
      setDialog(keep ? { type: "add", check } : null);
    } catch (error) {
      if (error?.message !== "VAULT_LOCKED") Toast.error(agentError(error?.message, "켜지 못했어요. 다시 해 주세요."));
    } finally {
      if (!keep) releaseTicket(check.ticket);
      setBusy(false);
    }
  };
  const add = async () => {
    const check = await ask({ purpose: "connect", why: CONNECT_WHY });
    if (check) setDialog({ type: "add", check });
  };

  if (locked) return <SettingsPage title={TITLE}><div className="agent-settings" ref={pageRef}><Locked modalRef={modalRef} /></div></SettingsPage>;

  const when = "Thread가 켜져 있고 Thread 잠금이 풀려 있을 때만 동작해요. PC 화면을 잠그면 함께 멈춰요.";
  const count = connections.length, limited = on ? connections.filter((connection) => connection.limited > now) : [], full = on ? connections.filter((connection) => connection.full) : [];
  const fullName = full.length === 1 && count > 1 ? full[0].name : null;
  const One = OF_ONE[dialog?.type], one = One && connections.find((connection) => connection.id === dialog.id);
  return (
    <SettingsPage title={TITLE} description="이 PC의 AI 앱이 Thread의 할 일을 읽고 바꿀 수 있게 해요.">
      <div className="agent-settings" ref={pageRef}>
        <SettingsCard>
          <SettingsRow icon={<PlugIcon size={17} />} label={SWITCH}
            description={failed && !loaded ? "상태를 불러오지 못했어요." : loaded && !on && count ? `꺼져 있어요. 연결 ${count}개는 남아 있고, 다시 켜면 바로 쓸 수 있어요.` : when}>
            {loaded ? <Toggle label={SWITCH} checked={on} disabled={busy} onChange={() => (on ? turnOff() : setDialog({ type: "on" }))} />
              : failed ? <SettingsButton onClick={load}>다시 시도</SettingsButton> : <Skeleton width={38} height={22} />}
          </SettingsRow>
        </SettingsCard>
        {loaded && !on && !count && <p className="ag-lead">Claude Code나 Codex에 “내일 할 일에 회의 준비를 넣어 줘”처럼 말하면 Thread에 바로 들어가요. 비밀 카테고리는 직접 허용하기 전에는 보이지 않아요.</p>}
        {on && <p className="settings-note">연결한 AI 앱이 읽은 할 일은 그 앱을 만든 회사로 전송돼요.</p>}
        {on && problem && <Notice tone="danger" action={<SettingsButton className="ag-sm" disabled={busy} onClick={turnOn}>다시 시도</SettingsButton>}>{agentError(problem)}</Notice>}
        {limited.map(({ id, name, read, limited: until }) => (
          <Notice key={id} tone="warn">{name}{subjectParticle(name)} 10분 동안 할 일을 너무 많이 바꾸거나 지워서, 한도를 넘는 요청은 잠시 막았어요. {formatClock(new Date(until), timeFormat)}부터 다시 할 수 있어요. {read ? "읽기와 한도 안의 변경은" : "한도 안의 변경은"} 계속돼요.</Notice>
        ))}
        {full.length > 0 && (
          <Notice tone="danger" action={<SettingsButton className="ag-sm" onClick={() => setDialog({ type: "clear" })}>기록 지우기</SettingsButton>}>
            기록 공간이 가득 차서 {fullName ? `${fullName}${subjectParticle(fullName)}` : "AI 앱이"} 할 일을 바꿀 수 없어요. 기록을 지우면 다시 바꿀 수 있어요.
          </Notice>
        )}
        {loaded && (on || count > 0) && <ConnectionList connections={connections} on={on} now={now} onAdd={add} onOpen={(type, id) => setDialog({ type, id })} />}
        {/* What was changed can be undone for 14 days, also after the last connection was cut and this is off. */}
        {loaded && (on || count > 0 || activity.items.length > 0 || activity.hidden > 0) && (
          <ActivityList list={activity} limit={limit} onLimit={setLimit} changesOnly={changesOnly} onChangesOnly={(next) => dispatch(setPrefs({ agentChangesOnly: next }))} active={open} now={now} onResult={(ids) => setDialog({ type: "result", ids })} onClear={() => setDialog({ type: "clear" })} />
        )}
      </div>
      {dialog?.type === "on" && <TurnOnDialog busy={busy} onTurnOn={turnOn} onClose={close} />}
      {dialog?.type === "add" && <AddDialog key={dialog.check.newId} check={dialog.check} ask={ask} onClose={close} />}
      {one && <One key={one.id} connection={one} place={view} ask={ask} onClose={close} />}
      {dialog?.type === "clear" && <ClearDialog undoable={activity.undoable} onCleared={reloadActivity} onClose={close} />}
      {dialog?.type === "result" && <ResultDialog ids={dialog.ids} onClose={close} />}
      {checkElement}
    </SettingsPage>
  );
};

export default SettingAgent;
