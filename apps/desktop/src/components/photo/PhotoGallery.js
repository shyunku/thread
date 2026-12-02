import "./PhotoGallery.scss";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePopupLayer } from "molecules/pickers/popupStack";
import { trapTab } from "molecules/pickers/Popover";
import { CloseIcon, ShieldIcon, TickIcon } from "molecules/pickers/icons";
import { shortDate } from "utils/dateFormat";
import { useDateFormat } from "utils/timeFormat";
import PhotoViewer, { PHOTO_LAYER_Z } from "./PhotoViewer";
import { photoCall, photoTaskInfo, usePhotoPreview, usePhotoSecretVersion } from "./photoStore";

// A gallery item's tooltip (#114 mock galCell): the task, the date, and why it looks as it does.
export function galleryTip(item, dateText) {
  const secret = item.secret ? " · 비밀 카테고리라 파일로 두지 않아요" : "";
  const expired = item.expired ? (item.hasLocalOriginal ? " · 서버에는 미리보기만, 원본은 이 PC에" : " · 미리보기만 남았어요") : "";
  return `${item.title || "제목 없는 할 일"} · ${dateText}${secret}${expired}`;
}

// One photo of the grid; its preview is asked for once it comes near the view.
function GalleryTile({ item, dateFormat, onOpen }) {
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
  const url = usePhotoPreview(near ? item.photoId : null);
  const date = Number(item.addedAt) ? shortDate(Number(item.addedAt), Date.now(), dateFormat) : "";
  return (
    <button ref={ref} type="button" className="gw-ph" data-tip={galleryTip(item, date)} aria-label={`${item.title || "제목 없는 할 일"} 사진 크게 보기`} onClick={onOpen}>
      <span className={"gw-th" + (item.expired ? " exp" : "")}>
        {url && <img className="img" src={url} alt="" draggable={false} />}
        {item.secret && <span className="gal-sh"><ShieldIcon size={12} strokeWidth={2} /></span>}
        {item.expired && (
          <span className={"gal-tag" + (item.hasLocalOriginal ? " here" : "")}>
            {item.hasLocalOriginal ? <><TickIcon size={10} strokeWidth={2.4} />이 PC에 원본</> : "미리보기만"}
          </span>
        )}
      </span>
      <span className="gw-cap">
        <b>{item.title || "제목 없는 할 일"}</b>
        <small>{date}</small>
      </span>
    </button>
  );
}

// 설정 > 사진 > 모든 사진 보기 (#114 mock .gw.modal): a large window over the settings (1040 × 720),
// "모든 사진 N장 · 최신순" and ×, every photo newest first with its task's name and the date under it.
// A secret category's photo has the shield (main lists them only while the secret categories are
// unlocked); an expired one is dimmed with "✓ 이 PC에 원본" or "미리보기만". A photo opens the viewer
// over the whole list; Esc closes the viewer, then this window, then the settings.
// onGoTask(taskId): 할 일로 가기 in the viewer.
export default function PhotoGallery({ onClose, onGoTask }) {
  const ref = useRef(null);
  const boxRef = useRef(null);
  const [list, setList] = useState(null); // null while loading, [] or { error }
  const [viewing, setViewing] = useState(null);
  const secret = usePhotoSecretVersion();
  const dateFormat = useDateFormat();
  usePopupLayer(ref, { onEscape: () => onClose?.(), zBase: PHOTO_LAYER_Z });

  useEffect(() => {
    let live = true;
    photoCall("gallery").then(
      (data) => live && setList(Array.isArray(data?.photos) ? data.photos : []),
      (error) => live && setList({ error: error?.message || "PHOTO_ACTION_FAILED" }),
    );
    return () => { live = false; };
  }, [secret]);
  // A secret lock while open: the list loads again without them; the viewer closes.
  useEffect(() => setViewing(null), [secret]);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    boxRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
  }, []);

  const photos = Array.isArray(list) ? list : [];
  const items = photos.map((item) => {
    const task = photoTaskInfo(item.taskId);
    return {
      photoId: item.photoId, name: item.name, size: item.size, width: item.width, height: item.height, addedAt: item.addedAt,
      taskId: item.taskId, title: item.title || task?.title || "제목 없는 할 일", color: task?.color ?? null,
      expired: !!item.expired, hasLocalOriginal: !!item.hasLocalOriginal,
    };
  });

  return createPortal(
    <div
      ref={ref}
      className="gw-scrim main-scope no-auto-hover"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
    >
      <div
        ref={boxRef}
        className="gw"
        role="dialog"
        aria-modal="true"
        aria-label="모든 사진"
        tabIndex={-1}
        onKeyDown={(event) => trapTab(event, boxRef.current)}
      >
        <div className="gw-h">
          <b>모든 사진</b>
          {Array.isArray(list) && <span>{photos.length}장 · 최신순</span>}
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
              {photos.map((item, index) => (
                <GalleryTile key={item.photoId} item={item} dateFormat={dateFormat} onOpen={() => setViewing(index)} />
              ))}
            </div>
          )}
        </div>
      </div>
      {viewing !== null && items[viewing] && (
        <PhotoViewer items={items} index={viewing} onClose={() => setViewing(null)} onGoTask={onGoTask} />
      )}
    </div>,
    document.body
  );
}
