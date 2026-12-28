import { CheckCard, SettingsRow, Toggle } from "../SettingsUI";

// What a connection may do (#117.3 mock PERMS): three tiles in the connect window, rows in 권한 바꾸기.
const RIGHTS = [
  { key: "read", label: "읽기", short: "할 일, 메모, 날짜", long: "할 일과 메모, 날짜, 카테고리를 봐요. 완료한 할 일도 볼 수 있어요." },
  { key: "write", label: "추가·수정", short: "만들고 고치고 완료", long: "할 일과 카테고리를 새로 만들고, 고치고, 완료해요." },
  { key: "delete", label: "삭제", short: "모든 기기에서 사라져요", long: "할 일과 카테고리를 지워요. 모든 기기에서 바로 사라지고, 이 PC에서 14일 동안 되돌릴 수 있어요." },
];
const NEEDS_READ = "읽기를 켜야 쓸 수 있어요";
export const ADD_ONLY = "읽기를 끄면 새로 추가하는 것만 할 수 있어요. 고치거나 완료하려면 읽기가 필요해요.";
export const rightsOf = ({ read, write, delete: del }) => ({ read: !!read, write: !!write, delete: !!del });

// One right turned over, or null when none would be left: a connection always keeps one. Without
// reading nothing can be found to delete.
export function flipRight(rights, key) {
  const next = { ...rights, [key]: !rights[key] };
  if (!next.read) next.delete = false;
  return next.read || next.write ? next : null;
}
export const widens = (from, to) => RIGHTS.some(({ key }) => to[key] && !from[key]);

export function RightTiles({ rights, disabled = false, onFlip }) {
  return (
    <div className="ag-perms">
      {RIGHTS.map(({ key, label, short }) => {
        const off = key === "delete" && !rights.read;
        return (
          <div key={key} data-tip={off ? NEEDS_READ : undefined}>
            <CheckCard checked={rights[key]} disabled={disabled || off} onChange={() => onFlip(key)}>{label}<small>{short}</small></CheckCard>
          </div>
        );
      })}
    </div>
  );
}
export function RightRows({ rights, onFlip }) {
  return (
    <div className="ag-plist">
      {RIGHTS.map(({ key, label, long }) => {
        const off = key === "delete" && !rights.read;
        return (
          <SettingsRow key={key} label={label} description={long}>
            <span data-tip={off ? NEEDS_READ : undefined}><Toggle label={label} checked={rights[key]} disabled={off} onChange={() => onFlip(key)} /></span>
          </SettingsRow>
        );
      })}
    </div>
  );
}
