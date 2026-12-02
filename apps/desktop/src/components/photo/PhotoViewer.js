import "./PhotoViewer.scss";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Toast from "molecules/Toast";
import { usePopupLayer } from "molecules/pickers/popupStack";
import { trapTab } from "molecules/pickers/Popover";
import { CloseIcon, DownloadIcon, NextIcon, OpenIcon, PrevIcon, TrashIcon } from "molecules/pickers/icons";
import { shortDate } from "utils/dateFormat";
import { formatClockShort } from "utils/timeDisplay";
import { useDateFormat, useTimeFormat } from "utils/timeFormat";
import { loadPhotoImage, photoCall, photoErrorText, photoSize, usePhotoPreview } from "./photoStore";

// Above the settings window (102+) and the title bar's layer, below toasts (1000) and dialogs.
export const PHOTO_LAYER_Z = 500;
// Around the picture (mock .pv-stage): the prev / next buttons (44px, 20px from the picture) and
// a margin; the mock's 2560 × 1920 photo is 880 × 660 in a 1280 × 880 window.
const NAV_ROOM = 2 * (44 + 20) + 2 * 24;
const V_ROOM = 70;

// Fits w × h into the room, never larger than the photo itself.
export function fitPhoto(width, height, roomW, roomH) {
  const w = Number(width) || 0, h = Number(height) || 0;
  if (!(w > 0 && h > 0) || !(roomW > 0 && roomH > 0)) return null;
  const scale = Math.min(1, roomW / w, roomH / h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

const isEditable = (el) => el instanceof Element && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

// The large viewer (#114 mock .pv): a dark backdrop below the title bar; on top the task's category
// dot, its name and "2 / 3", 할 일로 가기 →, then the bare icons 내려받기 and 사진 삭제 (a round
// background only on hover or focus) and ×; the picture between ‹ ›; below the file name, the date
// and time it was added, the size and W × H. ←/→ move, Esc closes (the top layer first, so over
// 모든 사진 it closes the viewer only).
// items: [{ photoId, name, size, width, height, addedAt, taskId?, title?, color?, expired?,
// hasLocalOriginal? }] in order; index: the one to start on. emptyTitle: the name when an item has
// no task (the quick add's photos). onGoTask(taskId) adds 할 일로 가기. onDelete(item) adds 사진 삭제;
// the caller drops the item from `items`, and the viewer goes on to the next one (the one before
// at the end) or closes when none is left.
// Full images are asked for while shown (the preview shows meanwhile) and dropped on close. An
// expired photo with no original here shows its preview blurred with "미리보기 내려받기"; with the
// original here the footer says "서버에는 미리보기만 · 이 PC의 원본".
export default function PhotoViewer({ items = [], index: startAt = 0, emptyTitle = "새 할 일에 붙일 사진", onClose, onGoTask, onDelete }) {
  const ref = useRef(null);
  const stageRef = useRef(null);
  const live = useRef(true);
  const count = items.length;
  // The photo shown, by id (items can change while open); its place when it leaves the list.
  const [pos, setPos] = useState(() => {
    const at0 = Math.max(0, Math.min(count - 1, startAt));
    return { id: items[at0]?.photoId ?? null, index: at0 };
  });
  const [images, setImages] = useState({}); // photoId → full image info, or { error }
  const [room, setRoom] = useState(() => ({ width: window.innerWidth - NAV_ROOM, height: window.innerHeight - 42 - 60 - 48 - V_ROOM }));
  const tf = useTimeFormat(), df = useDateFormat();
  const found = items.findIndex((it) => it.photoId === pos.id);
  const at = found >= 0 ? found : Math.max(0, Math.min(count - 1, pos.index));
  const item = items[at] ?? null;
  const id = item?.photoId ?? null;
  const preview = usePhotoPreview(id);
  usePopupLayer(ref, { onEscape: () => onClose?.(), zBase: PHOTO_LAYER_Z });

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  // The last one deleted: nothing left to show.
  const empty = count === 0;
  useEffect(() => {
    if (empty) onClose?.();
    // On becoming empty only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [empty]);
  // Focus comes in (arrow keys and Esc are the viewer's) and goes back to where it was.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
  }, []);
  // The room for the picture follows the window.
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const measure = () => {
      if (el.clientWidth && el.clientHeight) setRoom({ width: el.clientWidth - NAV_ROOM, height: el.clientHeight - V_ROOM });
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // The full image of the one shown; the next one is asked for after it. Only these two and the
  // one before stay in memory.
  useEffect(() => {
    if (!id) return;
    const keep = new Set([items[at - 1]?.photoId, id, items[at + 1]?.photoId].filter(Boolean));
    setImages((old) => {
      const next = {};
      for (const key of Object.keys(old)) if (keep.has(key)) next[key] = old[key];
      return next;
    });
    const want = (photoId) => loadPhotoImage(photoId, "full").then(
      (info) => live.current && setImages((old) => ({ ...old, [photoId]: info })),
      (error) => live.current && setImages((old) => ({ ...old, [photoId]: { error: error?.message || "PHOTO_ACTION_FAILED" } })),
    );
    const nextId = items[at + 1]?.photoId;
    want(id).then(() => { if (nextId && live.current) want(nextId); });
    // Asked for once per photo shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const latest = useRef({ items, at });
  latest.current = { items, at };
  const go = (step) => {
    const { items: list, at: now } = latest.current;
    const next = Math.max(0, Math.min(list.length - 1, now + step));
    if (list[next]) setPos({ id: list[next].photoId, index: next });
  };
  useEffect(() => {
    const onKey = (event) => {
      if (event.defaultPrevented || isEditable(event.target) || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        go(event.key === "ArrowLeft" ? -1 : 1);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // go reads the list through `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!item) return null;
  const info = images[id];
  const full = info && !info.error ? info : null;
  const expired = full ? !!full.expired : !!item.expired;
  // Unknown (undefined) until the image answers, unless the list said it.
  const hasLocal = full ? !!full.hasLocalOriginal : item.hasLocalOriginal;
  const blurred = full ? full.variant === "preview" && full.expired && !full.hasLocalOriginal : expired && hasLocal === false;
  const url = full?.url ?? preview;
  const width = item.width || full?.width, height = item.height || full?.height;
  const box = fitPhoto(width, height, room.width, room.height);
  const added = Number(item.addedAt) || null;
  const note = expired
    ? (hasLocal === true ? "서버에는 미리보기만 · 이 PC의 원본" : "")
    : full?.missing ? "서버에서 원본을 찾지 못했어요"
    : full?.offline ? "연결되면 원본을 볼 수 있어요"
    : width && height ? `${width} × ${height}` : "";

  const downloadLabel = blurred ? "미리보기 내려받기" : "내려받기";
  const download = () => {
    photoCall("download", id, { variant: blurred ? "preview" : "original" }).then(
      (result) => { if (result?.saved) Toast.info("사진을 저장했어요."); },
      (error) => Toast.error(photoErrorText(error?.message, "사진을 내려받지 못했어요.")),
    );
  };

  return createPortal(
    <div
      ref={ref}
      className="pv main-scope no-auto-hover"
      data-photo-layer=""
      role="dialog"
      aria-modal="true"
      aria-label={`사진 크게 보기: ${item.name ?? ""}`}
      tabIndex={-1}
      onKeyDown={(event) => trapTab(event, ref.current)}
    >
      <div className="pv-top">
        <div className="pv-ttl">
          {item.color && <span className="dot" style={{ background: item.color }} />}
          <b>{item.title ?? emptyTitle}</b>
          <span>{at + 1} / {count}</span>
        </div>
        {item.taskId && onGoTask && (
          <button type="button" className="pv-btn" onClick={() => onGoTask(item.taskId)}>
            할 일로 가기<OpenIcon size={15} />
          </button>
        )}
        <span className="pv-icons">
          <button type="button" className="pv-ib" aria-label={downloadLabel} data-tip={downloadLabel} onClick={download}>
            <DownloadIcon size={17} />
          </button>
          {onDelete && (
            <button type="button" className="pv-ib del" aria-label="사진 삭제" data-tip="사진 삭제" onClick={() => onDelete(item)}>
              <TrashIcon size={17} />
            </button>
          )}
        </span>
        <button type="button" className="pv-x" aria-label="닫기" data-tip="닫기 · Esc" onClick={() => onClose?.()}>
          <CloseIcon size={20} />
        </button>
      </div>
      <div className="pv-stage" ref={stageRef}>
        <button type="button" className={"pv-nav" + (at > 0 ? "" : " dis")} aria-label="이전 사진" data-tip="이전 · ←" disabled={at === 0} onClick={() => go(-1)}>
          <PrevIcon size={20} strokeWidth={2} />
        </button>
        <div className={"pv-img" + (blurred ? " exp" : "")} style={box ? { width: box.width, height: box.height } : undefined}>
          {url && <img src={url} alt={item.name ?? ""} draggable={false} />}
          {blurred && (
            <div className="pv-exp">
              <span>완료한 지 1년이 지나 원본을 지우고 미리보기만 남았어요</span>
              <small>이 PC에도 원본이 없어요</small>
            </div>
          )}
        </div>
        <button type="button" className={"pv-nav" + (at < count - 1 ? "" : " dis")} aria-label="다음 사진" data-tip="다음 · →" disabled={at >= count - 1} onClick={() => go(1)}>
          <NextIcon size={20} strokeWidth={2} />
        </button>
      </div>
      <div className="pv-cap">
        <b>{item.name}</b>
        {added && <span>{shortDate(added, Date.now(), df)} {formatClockShort(new Date(added), tf)}</span>}
        {item.size > 0 && <span>{photoSize(item.size)}</span>}
        {note && <span>{note}</span>}
      </div>
    </div>,
    document.body
  );
}
