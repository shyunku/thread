import { useRef, useState } from "react";
import Toast from "molecules/Toast";
import { AlertIcon, CloseIcon } from "molecules/pickers/icons";
import PhotoViewer from "../photo/PhotoViewer";
import {
  PHOTO_LIMIT, deletePhotos, isPhotoHidden, openSettingsPage, photoCall, photoErrorText, prepareImages, putPhotoState, requestOpenTask,
  taskQueue, usePhotoHidden, usePhotoPreview, usePhotoStates,
} from "../photo/photoStore";

const UPLOADING = ["queued", "uploading", "ready", "deferred"];

// The photos the detail shows for a task (#114): its row's, in their order, then the ones still on
// their way (photo/state), oldest first. tile: { id, photo, state } (state: the upload state, null
// once listed). A photo just uploaded ("done") shows as a normal tile until its row has it.
export function memoPhotoTiles(task, queue = []) {
  const rows = (Array.isArray(task?.photos) ? task.photos : []).filter((p) => p && typeof p.id === "string");
  const listed = new Set(rows.map((p) => p.id));
  const tiles = rows.map((photo) => ({ id: photo.id, photo, state: null }));
  for (const view of queue) {
    if (listed.has(view.photoId)) continue;
    tiles.push({ id: view.photoId, photo: view.photo ?? {}, state: view.state === "done" ? null : view });
  }
  return tiles;
}

// What a tile's overlay says: null (a plain photo), "up", "failed", "quota" or "limit".
export function tileKind(state) {
  if (!state) return null;
  if (UPLOADING.includes(state.state)) return "up";
  if (["failed", "quota", "limit"].includes(state.state)) return state.state;
  return null;
}

// The task's tiles, following the upload states, and the memo paste of pictures.
export function useMemoPhotos(task) {
  usePhotoStates();
  usePhotoHidden();
  // A photo just deleted is out at once (it leaves the row a moment later).
  const tiles = memoPhotoTiles(task, taskQueue(task.id)).filter((t) => !isPhotoHidden(task.id, t.id));
  const count = useRef(0);
  count.current = tiles.length;
  const preparing = useRef(0);
  // Pasted pictures onto this task: decoded here, sent to main, which encrypts and uploads them.
  const paste = async (files) => {
    const room = PHOTO_LIMIT - count.current - preparing.current;
    if (room <= 0) {
      Toast.warn(photoErrorText("PHOTO_LIMIT"));
      return;
    }
    const take = files.slice(0, room);
    if (files.length > room) Toast.warn(`${PHOTO_LIMIT}장이 넘는 ${files.length - room}장은 빼고 붙였어요.`);
    preparing.current += take.length;
    try {
      const { images, refused } = await prepareImages(take);
      if (refused) Toast.error(photoErrorText(refused));
      if (!images.length) return;
      const views = await photoCall("add", task.id, images);
      for (const view of Array.isArray(views) ? views : []) putPhotoState(view);
    } catch (error) {
      Toast.error(photoErrorText(error?.message));
    } finally {
      preparing.current -= take.length;
    }
  };
  return { tiles, paste };
}

function PhotoTile({ tile, onOpen, onRetry, onRemove }) {
  const kind = tileKind(tile.state);
  const url = usePhotoPreview(tile.id, tile.state?.state);
  const name = tile.photo?.name || "사진";
  const bad = kind === "failed" || kind === "quota" || kind === "limit";
  const progress = Math.round(Math.max(0, Math.min(1, tile.state?.progress ?? 0)) * 100);
  return (
    <div className={"rp-ph" + (bad ? " bad" : "") + (kind ? " busy" : "")} data-photo-id={tile.id}>
      {url && <img className="img" src={url} alt="" draggable={false} />}
      {kind === null ? (
        <button type="button" className="rp-ph-open" aria-label={`사진 크게 보기: ${name}`} data-tip={name} onClick={onOpen} />
      ) : (
        <span className="ov" role="status">
          {kind === "up" && (
            <>
              <span>올리는 중</span>
              <span className="pb" role="progressbar" aria-label="올리는 중" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
                <i style={{ width: `${progress}%` }} />
              </span>
            </>
          )}
          {kind === "failed" && (
            <>
              <AlertIcon size={16} />
              <span>올리지 못했어요</span>
              <button type="button" className="retry" onClick={onRetry}>다시 시도</button>
            </>
          )}
          {kind === "quota" && (<><AlertIcon size={16} /><span>공간이 모자라<br />이 PC에만 있어요</span></>)}
          {kind === "limit" && (<><AlertIcon size={16} /><span>사진이 {PHOTO_LIMIT}장을<br />넘었어요</span></>)}
        </span>
      )}
      <button type="button" className="rp-ph-x" aria-label={`사진 삭제: ${name}`} data-tip="사진 삭제" onClick={onRemove}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}

// The 3-column grid at the bottom of the memo box (#114 mock .rp-photos.in-memo): a photo opens the
// viewer over the task's photos; one still uploading shows "올리는 중" and its progress, a failed
// one "올리지 못했어요" with 다시 시도, one over the 1GB space "공간이 모자라 이 PC에만 있어요" and the
// red note under the grid (설정 > 사진 opens there). × on a tile (사진 삭제) and the viewer's trash
// delete the photo at once, with the undo notice (photoStore.deletePhotos). color: the task's
// category colour for the viewer; secret: the task is in a secret category (the notice goes when
// the lock closes).
export default function MemoPhotos({ task, tiles, color = null, secret = false }) {
  const [viewing, setViewing] = useState(null);
  usePhotoHidden();
  const shown = tiles.filter((t) => !isPhotoHidden(task.id, t.id));
  if (!shown.length && viewing === null) return null;
  const open = shown.filter((t) => tileKind(t.state) === null);
  const items = open.map((t) => ({
    photoId: t.id, name: t.photo?.name || "사진", size: t.photo?.size, width: t.photo?.width, height: t.photo?.height,
    addedAt: t.photo?.added_at, expired: !!t.photo?.expired_at, taskId: task.id, title: task.title, color,
  }));
  const quota = shown.some((t) => t.state?.state === "quota");

  const retry = (id) => photoCall("retry", id).catch((error) => Toast.error(photoErrorText(error?.message, "다시 올리지 못했어요.")));
  const remove = (photoId) => { void deletePhotos([{ taskId: task.id, photoId, secret }]); };

  return (
    <>
      {shown.length > 0 && (
        <div className="rp-photos" aria-label="사진">
          {shown.map((tile) => (
            <PhotoTile
              key={tile.id}
              tile={tile}
              onOpen={() => setViewing(tile.id)}
              onRetry={() => retry(tile.id)}
              onRemove={() => remove(tile.id)}
            />
          ))}
        </div>
      )}
      {quota && (
        <div className="rp-quota" role="alert">
          <AlertIcon size={14} />
          <span>
            사진 공간 1GB를 다 써서 올리지 못했어요.{" "}
            <button type="button" className="lnk" onClick={() => openSettingsPage("PHOTO")}>설정 &gt; 사진</button>에서 지울 사진을 고를 수 있어요.
          </span>
        </div>
      )}
      {viewing !== null && (
        <PhotoViewer
          items={items}
          index={Math.max(0, items.findIndex((it) => it.photoId === viewing))}
          onClose={() => setViewing(null)}
          onGoTask={(taskId) => { setViewing(null); requestOpenTask(taskId); }}
          onDelete={(item) => remove(item.photoId)}
        />
      )}
    </>
  );
}
