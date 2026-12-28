import { useRef, useState } from "react";
import { IoEllipsisHorizontal, IoUnlinkOutline } from "react-icons/io5";
import { agoText } from "../../../components/agent/activityText";
import { MAX_CONNECTIONS } from "../../../components/agent/agentStore";
import { AppIcon, rightsText } from "../../../components/agent/connectionText";
import { Popover } from "../../../molecules/pickers";
import { CopyIcon, EyeIcon, PencilIcon, ShieldIcon, SlidersIcon } from "../../../molecules/pickers/icons";
import { Badge, SettingsButton, SettingsCard, SettingsRow, SettingsSection } from "../SettingsUI";
import { commandTitle } from "./ConnectionDialogs";

const TOO_MANY = `연결은 ${MAX_CONNECTIONS}개까지 만들 수 있어요`;

// The ⋯ menu of a connection, drawn over the settings window so that the last row has one too.
function ConnectionMenu({ connection, onPick }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const items = [
    { type: "rename", icon: <PencilIcon />, label: "이름 바꾸기" },
    { type: "rights", icon: <SlidersIcon size={15} />, label: "권한 바꾸기" },
    { type: "secret", icon: <ShieldIcon size={15} />, label: "비밀 카테고리" },
    { type: "command", icon: <CopyIcon size={15} />, label: commandTitle(connection.app) },
    { type: "cut", icon: <IoUnlinkOutline />, label: "연결 끊기", danger: true },
  ];
  const onKeyDown = (event) => {
    const list = [...event.currentTarget.querySelectorAll('[role="menuitem"]')], at = list.indexOf(document.activeElement);
    const to = { ArrowDown: (at + 1) % list.length, ArrowUp: (at < 1 ? list.length : at) - 1, Home: 0, End: list.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    list[to].focus();
  };
  return (
    <>
      <button type="button" ref={button} className={"device-menu__more" + (open ? " device-menu__more--on" : "")} aria-label={`${connection.name} 더 보기`}
        aria-haspopup="menu" aria-expanded={open} data-tip={open ? undefined : "더 보기"} onClick={() => setOpen((value) => !value)}>
        <IoEllipsisHorizontal aria-hidden="true" />
      </button>
      {open && (
        <Popover anchor={button} placement="bottom-end" gap={4} role="menu" label={connection.name} className="ag-menu" onClose={() => setOpen(false)} onKeyDown={onKeyDown}>
          {items.map(({ type, icon, label, danger }) => (
            <button key={type} type="button" role="menuitem" tabIndex={-1} className={danger ? "danger" : undefined} onClick={() => { setOpen(false); onPick(type); }}>{icon}{label}</button>
          ))}
        </Popover>
      )}
    </>
  );
}

// The connected AI apps (#117.3 mock connSection). onOpen(type, id) opens a dialog of one of them.
export default function ConnectionList({ connections, on, now, onAdd, onOpen }) {
  const full = connections.length >= MAX_CONNECTIONS;
  if (!connections.length) {
    return (
      <SettingsSection title="연결">
        <div className="ag-empty">
          <span><b>아직 연결한 AI 앱이 없어요</b>Claude Code, Codex 같은 AI 앱을 하나씩 연결해요.</span>
          {on && <SettingsButton variant="primary" onClick={onAdd}>연결 추가</SettingsButton>}
        </div>
      </SettingsSection>
    );
  }
  const add = on && (
    <span data-tip={full ? TOO_MANY : undefined}><SettingsButton className="ag-sm" disabled={full} onClick={onAdd}>+ 연결 추가</SettingsButton></span>
  );
  return (
    <SettingsSection title={`연결 ${connections.length}개`} action={add}>
      <SettingsCard className="ag-conns">
        {connections.map((connection) => {
          const { id, name, app, grants, client, lastUsedAt, limited } = connection;
          return (
            <SettingsRow key={id} icon={<AppIcon app={app} size={16} />} label={<b data-tip={name}>{name}</b>}
              description={rightsText(connection) + (lastUsedAt ? ` · 마지막 사용 ${agoText(lastUsedAt, now)}` : "")}>
              {limited > now && <Badge tone="warning">바꾸기 잠시 막음</Badge>}
              {grants.length > 0 && (
                <button type="button" className="ag-sec" data-tip="이 AI 앱이 볼 수 있는 비밀 카테고리예요" onClick={() => onOpen("secret", id)}>
                  <EyeIcon size={14} /><span>비밀 <span className="wide">카테고리 </span>{grants.length}개 허용 중</span>
                </button>
              )}
              {!client && <Badge>아직 연결 안 됨</Badge>}
              <ConnectionMenu connection={connection} onPick={(type) => onOpen(type, id)} />
            </SettingsRow>
          );
        })}
      </SettingsCard>
    </SettingsSection>
  );
}
