import { useEffect, useRef, useState } from "react";
import { agentAction, agentError, useAgentHome } from "../../../components/agent/agentStore";
import { APP_NAMES, canDoText, lockNote, SENDS, secretCategories } from "../../../components/agent/connectionText";
import { releaseTicket, withCheck } from "../../../components/agent/useAgentCheck";
import { subjectParticle, topicParticle } from "../../../molecules/pickers";
import { LockIcon, ShieldIcon } from "../../../molecules/pickers/icons";
import Toast from "../../../molecules/Toast";
import { SettingsButton, SettingsRow, Toggle } from "../SettingsUI";
import StepDialog, { Callout } from "../data/StepDialog";
import CommandPart, { CommandRow, useCopy } from "./CommandPart";
import { removeCommand } from "./commands";
import { ADD_ONLY, flipRight, rightsOf, RightRows, widens } from "./RightsFields";

// The small dialogs of 설정 > 앱 연결 (#117.3 mock dlgHtml). Each closes itself when its request went
// through and stays, with a toast, when it did not.
const say = (error) => { if (error?.message !== "VAULT_LOCKED") Toast.error(agentError(error?.message)); };

function useSend() {
  const [busy, setBusy] = useState(false);
  const send = async (action) => {
    setBusy(true);
    try {
      return await action();
    } catch (error) {
      say(error);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return [busy, send];
}

// What turning it on means, before the user check. busy: main is switching it on, too late to cancel.
export function TurnOnDialog({ busy, onTurnOn, onClose }) {
  return (
    <StepDialog title="AI 앱이 할 일을 읽고 바꾸게 할까요?" className="ag-dlg" closable={!busy} onClose={onClose}
      footer={<><span /><span className="r"><SettingsButton disabled={busy} onClick={onClose}>취소</SettingsButton><SettingsButton variant="primary" disabled={busy} onClick={onTurnOn}>켜기</SettingsButton></span></>}>
      <p>연결한 AI 앱이 읽은 할 일은 <b>종단간 암호화 밖으로 나가요.</b> 내용은 그 AI 앱을 만든 회사로 전송되고, 그 회사 서버와 이 PC의 대화 기록에 남을 수 있어요.</p>
      <p>연결을 끊거나 할 일을 지워도 <b>이미 읽어 간 내용은 되돌릴 수 없어요.</b></p>
      <p>Thread 서버는 지금처럼 내용을 볼 수 없어요. 비밀 카테고리는 직접 허용하기 전에는 이름도 할 일도 전달하지 않아요.</p>
    </StepDialog>
  );
}

export function RenameDialog({ connection, onClose }) {
  const [name, setName] = useState(connection.name);
  const [busy, send] = useSend();
  const field = useRef(null);
  useEffect(() => { field.current?.setSelectionRange(name.length, name.length); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const value = name.trim();
  const save = async () => {
    if (!value || busy) return;
    if (value === connection.name || (await send(() => agentAction("update", { id: connection.id, patch: { name: value } })))) onClose();
  };
  return (
    <StepDialog title="연결 이름 바꾸기" className="ag-dlg step-dialog--narrow" onClose={onClose}
      footer={<><span /><span className="r"><SettingsButton onClick={onClose}>취소</SettingsButton><SettingsButton variant="primary" disabled={!value || busy} onClick={save}>저장</SettingsButton></span></>}>
      <input ref={field} className="step-dialog__input" aria-label="연결 이름" value={name} maxLength={40} spellCheck={false} autoComplete="off"
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void save(); }} />
      <p className="ag-hint">Thread의 연결 목록과 알림, 최근 활동에 이 이름으로 보여요.</p>
    </StepDialog>
  );
}

export function RightsDialog({ connection, ask, onClose }) {
  const [rights, setRights] = useState(() => rightsOf(connection));
  const [refused, setRefused] = useState(false);
  const [busy, send] = useSend();
  const more = widens(connection, rights);
  const flip = (key) => {
    const next = flipRight(rights, key);
    setRefused(!next);
    if (next) setRights(next);
  };
  const save = async () => {
    const update = (check) => agentAction("update", { id: connection.id, patch: rights, ...(check ? { ticket: check.ticket } : {}) });
    const spec = { purpose: "rights", connection: connection.id, why: `${connection.name}의 권한을 늘리려면 확인이 필요해요.` };
    const result = await send(() => (more ? withCheck(ask, spec, update) : update()));
    if (!result) return;
    if (more) releaseTicket(result.check.ticket);
    onClose();
  };
  return (
    <StepDialog title="권한 바꾸기" className="ag-dlg step-dialog--narrow" onClose={onClose}
      footer={<><span /><span className="r"><SettingsButton onClick={onClose}>취소</SettingsButton><SettingsButton variant="primary" disabled={busy} onClick={save}>저장</SettingsButton></span></>}>
      <p><b>{connection.name}</b>{subjectParticle(connection.name)} 할 수 있는 일이에요.</p>
      <RightRows rights={rights} onFlip={flip} />
      {refused ? <p className="ag-hint need">권한은 하나 이상 켜 두어야 해요. 모두 막으려면 연결을 끊으세요.</p> : (
        <p className="ag-hint">{rights.read ? "읽은 내용은 이 AI 앱을 만든 회사로 전송돼요." : ADD_ONLY} {more ? "새로 켠 권한이 있어서 저장할 때 본인 확인을 해요." : "줄이는 것은 본인 확인 없이 바로 저장돼요."}</p>
      )}
    </StepDialog>
  );
}

// The secret categories one AI app may see. Their names show after a user check (kept while this
// dialog is open), or while their own lock is open. Turning one off needs no check.
export function SecretDialog({ connection, ask, onClose }) {
  const home = useAgentHome();
  const [held, setHeld] = useState(null);
  const ticket = useRef(null);
  ticket.current = held?.ticket ?? null;
  useEffect(() => () => releaseTicket(ticket.current), []);
  const [busy, send] = useSend();
  const list = secretCategories(home?.categories), { grants } = connection;
  const spec = (why) => ({ purpose: "secret", connection: connection.id, why });

  const reveal = async () => {
    const check = await ask(spec("비밀 카테고리 이름을 보려면 확인이 필요해요."));
    if (check) setHeld(check);
  };
  const update = (patch, check) => agentAction("update", { id: connection.id, patch, ...(check ? { ticket: check.ticket } : {}) });
  const flip = async (id) => {
    if (grants.includes(id)) return void send(() => update({ grants: grants.filter((other) => other !== id) }));
    const result = await send(() => withCheck(ask, spec("비밀 카테고리를 허용하려면 확인이 필요해요."), (check) => update({ grants: [...grants, id] }, check), held));
    if (result) setHeld(result.check);
  };
  const named = held || home?.secretOpen;
  return (
    <StepDialog title="비밀 카테고리" className="ag-dlg" onClose={onClose} footer={<><span /><SettingsButton onClick={onClose}>닫기</SettingsButton></>}>
      <p><b>{connection.name}</b>에 보여 줄 비밀 카테고리예요. {canDoText(connection)}</p>
      <div className="ag-plist">
        {!list.length ? <SettingsRow icon={<ShieldIcon />} label="비밀 카테고리가 없어요" description="비밀 카테고리를 만들면 여기서 골라 허용할 수 있어요." />
          : named ? list.map((category) => (
            <SettingsRow key={category.id} icon={<span style={{ color: category.color || undefined }}><ShieldIcon size={15} strokeWidth={2} /></span>} label={<b data-tip={category.title}>{category.title}</b>}>
              <Toggle label={category.title} checked={grants.includes(category.id)} disabled={busy} onChange={() => flip(category.id)} />
            </SettingsRow>
          )) : (
            <SettingsRow icon={<ShieldIcon strokeWidth={2} />} label={grants.length ? `허용한 비밀 카테고리 ${grants.length}개` : "허용한 비밀 카테고리가 없어요"} description="이름은 본인 확인 뒤에 보여요.">
              {grants.length > 0 && <SettingsButton className="ag-sm" disabled={busy} onClick={() => send(() => update({ grants: [] }))}>모두 끄기</SettingsButton>}
              <SettingsButton className="ag-sm" disabled={busy} onClick={reveal}>이름 보고 고르기</SettingsButton>
            </SettingsRow>
          )}
      </div>
      <p className="ag-hint row sec"><LockIcon size={13} /><span>{lockNote("여기서")}</span></p>
      <div className="ag-plist apart">
        <SettingsRow label="비밀 카테고리 요청 받기" description="끄면 이 AI 앱이 보게 해 달라고 물어볼 수 없어요.">
          <Toggle label="비밀 카테고리 요청 받기" checked={connection.ask} disabled={busy} onChange={() => send(() => update({ ask: !connection.ask }))} />
        </SettingsRow>
      </div>
      <Callout>{SENDS}</Callout>
    </StepDialog>
  );
}

export const commandTitle = (app) => (app === "claude" || app === "codex" ? "명령 다시 보기" : "연결 방법 다시 보기");
export function CommandDialog({ connection, place, onClose }) {
  const [copied, copy] = useCopy();
  const { name, app, id, client } = connection;
  return (
    <StepDialog title={commandTitle(app)} className="ag-dlg" onClose={onClose} footer={<><span /><SettingsButton onClick={onClose}>닫기</SettingsButton></>}>
      <p><b>{name}</b>{client ? "의 연결 정보예요. 이 PC에서 AI 앱을 다시 설치했거나 등록을 지웠을 때 다시 쓰세요. 다른 PC에서는 쓸 수 없어요. 그 PC의 Thread에서 새로 연결해 주세요."
        : `${topicParticle(name)} 아직 연결 안 됐어요. 아래대로 하면 연결돼요.`}</p>
      <CommandPart app={app} id={id} place={place} copied={copied} onCopy={(key, build) => copy(key, build(id))} onCopyPlain={copy} />
    </StepDialog>
  );
}

export function CutDialog({ connection, place, onClose }) {
  const [copied, copy] = useCopy();
  const [busy, send] = useSend();
  const { name, app, id } = connection, command = removeCommand(app, place);
  const cut = async () => { if (await send(() => agentAction("cut", id))) onClose(); };
  return (
    <StepDialog title="연결을 끊을까요?" className="ag-dlg" onClose={onClose}
      footer={<><span /><span className="r"><SettingsButton onClick={onClose}>취소</SettingsButton><SettingsButton variant="danger" disabled={busy} onClick={cut}>연결 끊기</SettingsButton></span></>}>
      <p>연결을 끊으면 바로 <b>{name}</b>{topicParticle(name)} Thread의 할 일을 읽거나 바꿀 수 없어요. <b>이미 읽어 간 내용은 되돌릴 수 없어요.</b></p>
      {command ? (
        <>
          <p className="near">{APP_NAMES[app]}에 남은 등록도 지우려면 터미널에서 이 명령을 실행하세요.</p>
          <CommandRow text={command} name="지우는 명령" done={copied === "remove"} onCopy={() => copy("remove", command)} />
        </>
      ) : <p>AI 앱에 남은 등록도 지우려면 {app === "desktop" ? "Claude Desktop의 설정 파일" : "AI 앱의 설정"}에서 <b>{place.server}</b> 부분을 지우세요.</p>}
      <p className="ag-hint">최근 활동은 남아 있고, 바꾼 것도 14일 동안 되돌릴 수 있어요.</p>
    </StepDialog>
  );
}

// undoable: how many changes can still be undone, from the activity list.
export function ClearDialog({ undoable, onCleared, onClose }) {
  const [busy, send] = useSend();
  const clear = async () => { if (await send(() => agentAction("clear"))) { onCleared(); onClose(); } };
  return (
    <StepDialog title="최근 활동을 모두 지울까요?" className="ag-dlg step-dialog--narrow" onClose={onClose}
      footer={<><span /><span className="r"><SettingsButton onClick={onClose}>취소</SettingsButton><SettingsButton variant="danger" disabled={busy} onClick={clear}>모두 지우기</SettingsButton></span></>}>
      <p>기록과 바꾸기 전 내용을 이 PC에서 지워요. 할 일은 지금 모습 그대로 남아요.</p>
      {undoable > 0 && <Callout>아직 되돌릴 수 있는 기록이 {undoable}개 있어요. 지우면 더는 되돌릴 수 없어요.</Callout>}
    </StepDialog>
  );
}
