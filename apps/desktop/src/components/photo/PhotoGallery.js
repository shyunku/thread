import "./PhotoGallery.scss";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePopupLayer } from "molecules/pickers/popupStack";
import { trapTab } from "molecules/pickers/Popover";
import { CheckIcon, CloseIcon, LockIcon, ShieldIcon, TickIcon, TrashIcon } from "molecules/pickers/icons";
import { shortDate } from "utils/dateFormat";
import { useDateFormat } from "utils/timeFormat";
import PhotoViewer, { PHOTO_LAYER_Z } from "./PhotoViewer";
import {
  deletePhotos, isPhotoHidden, photoCall, photoSize, photoTaskInfo, usePhotoChangeVersion, usePhotoHidden, usePhotoPreview,
  usePhotoSecretVersion,
} from "./photoStore";

const LOCKED_PICK = "비밀 카테고리 사진은 열어야 고를 수 있어요";
const LOCKED_VIEW = "비밀 카테고리 사진은 열어야 볼 수 있어요";
const SORTS = [["new", "최신순"], ["size", "크기 순"]];

// A gallery item's tooltip (#114 mock galCell): the task, the date, and why it looks as it does.
export function galleryTip(item, dateText) {
  const secret = item.secret ? " · 비밀 카테고리라 파일로 두지 않아요" : "";
  const expired = item.expired ? (item.hasLocalOriginal ? " · 서버에는 미리보기만, 원본은 이 PC에" : " · 미리보기만 남았어요") : "";
  return `${item.title || "제목 없는 할 일"} · ${dateText}${secret}${expired}`;
}

// 최신순 (main's order) or 크기 순 (largest first, then newest).
export function sortGallery(photos, sort) {
  if (sort !== "size") return photos;
  return [...photos].sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0) || (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0));
}

// The task/photo pairs deleting a gallery photo takes off: every task that lists it.
const pairsOf = (item) => (Array.isArray(item.taskIds) && item.taskIds.length ? item.taskIds : [item.taskId])
  .filter(Boolean).map((taskId) => ({ taskId, photoId: item.photoId, secret: !!item.secret }));

// One photo of the grid; its preview is asked for once it comes near the view. A locked secret
// photo is only its place (no image or task while the secret categories are locked).
function GalleryTile({ item, dateFormat, selecting, picked, showSize, onPress }) {
  const ref = useRef(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !ref.current) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setNear(true);
        observer.disconnect();
      }
    }, { rootMargin: "320px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near]);
  const locked = !!item.locked;
  const url = usePhotoPreview(near && !locked ? item.photoId : null);
  const date = Number(item.addedAt) ? shortDate(Number(item.addedAt), Date.now(), dateFormat) : "";
  const title = locked ? "비밀 카테고리" : item.title || "제목 없는 할 일";
  const tip = locked ? (selecting ? LOCKED_PICK : LOCKED_VIEW) : galleryTip(item, date);
  const mark = selecting
    ? (locked ? <span className="gw-lock"><LockIcon size={12} /></span> : <span className={"gw-ck" + (picked ? " on" : "")}><CheckIcon /></span>)
    : locked ? <span className="gw-lock"><LockIcon size={12} /></span>
    : item.secret ? <span className="gal-sh"><ShieldIcon size={12} strokeWidth={2} /></span> : null;
  const label = locked ? tip : selecting ? `${title} 사진 고르기` : `${title} 사진 크게 보기`;
  return (
    <button
      ref={ref}
      type="button"
      className={"gw-ph" + (picked ? " sel" : "") + (locked ? " locked" : "")}
      data-photo-id={item.photoId}
      data-tip={tip}
      aria-label={label}
      aria-pressed={selecting && !locked ? picked : undefined}
      aria-disabled={locked || undefined}
      onClick={() => { if (!locked) onPress(); }}
    >
      <span className={"gw-th" + (item.expired && !locked ? " exp" : "")}>
        {url && <img className="img" src={url} alt="" draggable={false} />}
        {locked && <span className="gw-place"><ShieldIcon size={26} /></span>}
        {item.expired && !locked && (
          <span className={"gal-tag" + (item.hasLocalOriginal ? " here" : "")}>
            {item.hasLocalOriginal ? <><TickIcon size={10} strokeWidth={2.4} />이 PC에 원본</> : "미리보기만"}
          </span>
        )}
        {mark}
      </span>
      <span className="gw-cap">
        <b>{title}</b>
        <small>{date}{showSize && item.size > 0 ? ` · ${photoSize(item.size)}` : ""}</small>
      </span>
    </button>
  );
}

// 설정 > 사진 > 모든 사진 보기 (#114 mock .gw.modal): a large window over the settings (1040 × 720),
// "모든 사진 N장", 최신순 | 크기 순, 고르기 and ×; every photo with its task's name and the date under
// it. A secret category's photo has the shield; while the secret categories are locked it is only a
// locked place. An expired one is dimmed with "✓ 이 PC에 원본" or "미리보기만". A photo opens the
// viewer over the whole list (its trash deletes it); Esc closes the viewer, then this window, then
// the settings.
// 고르기 (#114 photo deletion): "삭제할 사진 고르기"; a checkbox on each photo (a locked one cannot be
// picked), the picked ones in blue, sizes under all; below "N장 선택 · <size>", "삭제한 사진은 할 일에서도
// 빠져요." (and, with a preview-only one picked, "미리보기만 남은 사진은 작아서 공간이 거의 늘지
// 않아요.") and a red 삭제 that deletes at once with the undo notice. 취소 or Esc leaves it.
// onGoTask(taskId): 할 일로 가기 in the viewer.
export default function PhotoGallery({ onClose, onGoTask }) {
  const ref = useRef(null);
  const boxRef = useRef(null);
  const [list, setList] = useState(null); // null while loading, [] or { error }
  const [viewing, setViewing] = useState(null); // photoId
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [sort, setSort] = useState("new");
  const secret = usePhotoSecretVersion();
  const changed = usePhotoChangeVersion();
  usePhotoHidden();
  const dateFormat = useDateFormat();
  const leaveSelect = () => { setSelecting(false); setPicked(new Set()); };
  usePopupLayer(ref, { onEscape: () => (selecting ? leaveSelect() : onClose?.()), zBase: PHOTO_LAYER_Z });

  useEffect(() => {
    let live = true;
    photoCall("gallery").then(
      (data) => live && setList(Array.isArray(data?.photos) ? data.photos : []),
      (error) => live && setList((old) => (Array.isArray(old) && changed ? old : { error: error?.message || "PHOTO_ACTION_FAILED" })),
    );
    return () => { live = false; };
    // `changed` only says when to load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secret, changed]);
  // A secret lock while open: the list loads again with their places only; the viewer closes.
  useEffect(() => { setViewing(null); setPicked(new Set()); }, [secret]);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    boxRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
  }, []);

  // Deleted ones leave at once (they leave main's list a moment later).
  const photos = sortGallery((Array.isArray(list) ? list : []).filter((item) => item.locked || !pairsOf(item).some((p) => isPhotoHidden(p.taskId, p.photoId))), sort);
  const items = photos.filter((item) => !item.locked).map((item) => {
    const task = photoTaskInfo(item.taskId);
    return {
      photoId: item.photoId, name: item.name, size: item.size, width: item.width, height: item.height, addedAt: item.addedAt,
      taskId: item.taskId, title: item.title || task?.title || "제목 없는 할 일", color: task?.color ?? null,
      expired: !!item.expired, hasLocalOriginal: !!item.hasLocalOriginal, source: item,
    };
  });
  const chosen = photos.filter((item) => picked.has(item.photoId) && !item.locked);
  const chosenSize = chosen.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
  // The server keeps only a small preview of an expired photo: deleting it frees little.
  const anyPreviewOnly = chosen.some((item) => item.expired);

  const toggle = (id) => setPicked((old) => {
    const next = new Set(old);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const remove = (rows) => {
    const pairs = rows.flatMap(pairsOf);
    if (!pairs.length) return;
    void deletePhotos(pairs, { count: rows.length });
  };
  const removePicked = () => {
    remove(chosen);
    setPicked(new Set());
  };

  return createPortal(
    <div
      ref={ref}
      className="gw-scrim main-scope no-auto-hover"
      data-photo-layer=""
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
    >
      <div
        ref={boxRef}
        className={"gw" + (selecting ? " selecting" : "")}
        role="dialog"
        aria-modal="true"
        aria-label={selecting ? "삭제할 사진 고르기" : "모든 사진"}
        tabIndex={-1}
        onKeyDown={(event) => trapTab(event, boxRef.current)}
      >
        <div className="gw-h">
          <b>{selecting ? "삭제할 사진 고르기" : "모든 사진"}</b>
          {Array.isArray(list) && <span>{photos.length}장</span>}
          <span className="gw-sp" />
          <div className="gw-sort" role="radiogroup" aria-label="정렬">
            {SORTS.map(([value, label]) => (
              <button key={value} type="button" role="radio" aria-checked={sort === value} className={sort === value ? "on" : ""} onClick={() => setSort(value)}>
                {label}
              </button>
            ))}
          </div>
          {selecting
            ? <button type="button" className="settings-button settings-button--ghost gw-pick" onClick={leaveSelect}>취소</button>
            : <button type="button" className="settings-button gw-pick" disabled={!items.length} onClick={() => setSelecting(true)}>고르기</button>}
          <button type="button" className="gw-x" aria-label="닫기" data-tip="닫기 · Esc" onClick={() => onClose?.()}>
            <CloseIcon size={18} />
          </button>
        </div>
        <div className="gw-body">
          {list?.error ? (
            <div className="gal-none" role="alert">사진을 불러오지 못했어요. 잠시 뒤에 다시 열어 주세요.</div>
          ) : Array.isArray(list) && !photos.length ? (
            <div className="gal-none">아직 붙인 사진이 없어요. 할 일 추가 칸이나 메모에 사진을 붙여 넣어 보세요.</div>
          ) : (
            <div className="gw-grid">
              {photos.map((item) => (
                <GalleryTile
                  key={item.photoId}
                  item={item}
                  dateFormat={dateFormat}
                  selecting={selecting}
                  picked={selecting && picked.has(item.photoId)}
                  showSize={selecting || sort === "size"}
                  onPress={() => (selecting ? toggle(item.photoId) : setViewing(item.photoId))}
                />
              ))}
            </div>
          )}
        </div>
        {selecting && (
          <div className="gw-foot">
            <span className="gw-n"><b>{chosen.length}장 선택</b>{chosen.length ? ` · ${photoSize(chosenSize)}` : ""}</span>
            <span className="gw-note">
              삭제한 사진은 할 일에서도 빠져요.{anyPreviewOnly ? " 미리보기만 남은 사진은 작아서 공간이 거의 늘지 않아요." : ""}
            </span>
            <button type="button" className="settings-button settings-button--danger gw-del" disabled={!chosen.length} onClick={removePicked}>
              <TrashIcon size={14} />삭제
            </button>
          </div>
        )}
      </div>
      {viewing !== null && (
        <PhotoViewer
          items={items}
          index={Math.max(0, items.findIndex((it) => it.photoId === viewing))}
          onClose={() => setViewing(null)}
          onGoTask={onGoTask}
          onDelete={(item) => remove([item.source])}
        />
      )}
    </div>,
    document.body
  );
}
