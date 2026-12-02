import "./UndoNotice.scss";
import { createPortal } from "react-dom";
import { objectParticle } from "molecules/pickers";
import { SparkIcon, TickIcon, TrashIcon } from "molecules/pickers/icons";

const VERB = { done: "완료했어요", del: "지웠어요", add: "추가했어요" };
const ICON = {
  done: <TickIcon size={14} strokeWidth={2.4} />,
  del: <TrashIcon size={15} />,
  // The quick add's AI mode added it without asking (#114.5).
  add: <SparkIcon size={15} />,
  // A task photo deleted (#114).
  photo: <TrashIcon size={15} />,
};
// Names past 22 characters end in … (the particle still follows the whole name).
const NAME_MAX = 22;
// Counted by characters, so an emoji is never cut in half.
export const shortName = (name) => {
  const chars = Array.from(name);
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX - 1).join("").trimEnd()}…` : name;
};

// The undo notice (#107.11, mock .undo-toast): top center below the title bar, "'<name>'을
// 완료했어요" with 되돌리기 (Ctrl+Z) and a bar that drains over the 5 s it stays. It lives in
// body, over the panels and below popups and dialogs. `notice` comes from useUndoNotice.
export default function UndoNotice({ notice, onUndo }) {
  if (!notice) return null;
  const { kind, name, canUndo, leaving, count = 1, over } = notice;
  // Photos (#114): "사진을 삭제했습니다", several "사진 N장을 삭제했습니다".
  const message = kind === "photo"
    ? (count > 1 ? `사진 ${count}장을 삭제했습니다` : "사진을 삭제했습니다")
    : count > 1 ? <>할 일 {count}개를&nbsp;{VERB[kind]}</> : <>'<b className="un-nm">{shortName(name)}</b>'{objectParticle(name)}&nbsp;{VERB[kind]}</>;
  return createPortal(
    <div key={notice.seq} className={`main-scope no-auto-hover undo-notice ${leaving ? "out" : "in"}${over ? " over" : ""}`} role="status" aria-live="polite">
      <span className={`un-i ${kind}`}>{ICON[kind]}</span>
      <span className="un-msg">{message}</span>
      {canUndo && (
        <button type="button" className="un-btn" aria-label="되돌리기" aria-keyshortcuts="Control+Z" onClick={onUndo} disabled={leaving}>
          되돌리기<kbd>Ctrl Z</kbd>
        </button>
      )}
      <i className="un-bar" aria-hidden="true" />
    </div>,
    document.body
  );
}
