import { useEffect, useState, useSyncExternalStore } from "react";
import { openModal } from "molecules/Modal";
import Toast from "molecules/Toast";
import IpcSender from "utils/IpcSender";
import { pastedImages, preparePhoto } from "utils/photoImage";

// Task photos in the renderer (#114, contract: .local/issues/270/photo-ipc.md): the upload states
// main sends (photo/states, photo/state events), a cache of the small previews, and the small
// helpers the quick add, the detail panel, the viewer, the list rows and 설정 > 사진 share.
// Images come back from main as data: URLs; nothing here is written anywhere or logged.

// At most this many photos per task (main checks it too).
export const PHOTO_LIMIT = 8;

// An IpcSender.photo request as a promise: the reply's data, or Error(code) on a refusal. Without
// the photo bridge (tests, previews without photos) it fails with PHOTO_UNAVAILABLE.
export function photoCall(name, ...args) {
  return new Promise((resolve, reject) => {
    const fn = IpcSender.photo?.[name];
    if (typeof fn !== "function") return reject(Error("PHOTO_UNAVAILABLE"));
    try {
      fn(...args, (reply = {}) => {
        if (reply.success) resolve(reply.data);
        else reject(Error(reply.data?.code || "PHOTO_ACTION_FAILED"));
      });
    } catch {
      reject(Error("PHOTO_UNAVAILABLE"));
    }
  });
}

/* ------------------------------ Upload states ------------------------------ */
// photoId → the latest state view { photoId, taskId | stageId, state, code, progress?, photo }.
// "removed" drops it; "done" stays a little while (the row with the photo may come a moment
// after the event) and goes after DONE_KEEP_MS.
const DONE_KEEP_MS = 15000;
let states = new Map();
let version = 0;
let started = false;
const listeners = new Set();
const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const changed = () => {
  version++;
  listeners.forEach((fn) => fn());
};

export function putPhotoState(view) {
  if (!view || typeof view.photoId !== "string") return;
  if (view.state === "removed") {
    if (!states.delete(view.photoId)) return;
  } else {
    const old = states.get(view.photoId);
    // A secret task's state has no photo details while locked; the ones known stay.
    const next = { ...old, ...view, photo: view.photo ?? old?.photo ?? null };
    next.progress = typeof view.progress === "number" ? view.progress : view.state === "uploading" ? old?.progress : undefined;
    states.set(view.photoId, next);
    if (view.state === "done") {
      setTimeout(() => {
        if (states.get(view.photoId)?.state === "done") {
          states.delete(view.photoId);
          changed();
        }
      }, DONE_KEEP_MS);
    }
  }
  changed();
}

// Everything queued now (after a (re)load or a secret unlock / lock).
export function refreshPhotoStates() {
  return photoCall("states").then((list) => {
    const next = new Map();
    for (const view of Array.isArray(list) ? list : []) if (view && typeof view.photoId === "string") next.set(view.photoId, view);
    for (const [id, view] of states) if (view.state === "done" && !next.has(id)) next.set(id, view);
    states = next;
    changed();
  }).catch(() => {});
}

// Listens to photo/state once for the whole window and loads the current states.
export function startPhotoStates() {
  if (started) return;
  started = true;
  try {
    IpcSender.photo?.onState?.(putPhotoState);
  } catch { /* no IPC bridge (tests, browser preview) */ }
  void refreshPhotoStates();
}

export const photoState = (photoId) => states.get(photoId) ?? null;
// The photos still on their way to a task (not in its row yet), oldest first.
export function taskQueue(taskId) {
  const out = [];
  for (const view of states.values()) if (view.taskId === taskId) out.push(view);
  return out.sort((a, b) => (a.photo?.added_at ?? 0) - (b.photo?.added_at ?? 0));
}

// Re-renders on every state change.
export function usePhotoStates() {
  useEffect(() => startPhotoStates(), []);
  return useSyncExternalStore(subscribe, () => version);
}

// How many photos a task shows: its row's and the ones still uploading for it. Re-renders only when
// the number changes (the list rows).
export function usePhotoCount(taskId, rowPhotos) {
  const rows = Array.isArray(rowPhotos) ? rowPhotos : [];
  const queued = useSyncExternalStore(subscribe, () => {
    if (!states.size) return 0;
    let n = 0;
    for (const view of states.values()) if (view.taskId === taskId && !rows.some((p) => p.id === view.photoId)) n++;
    return n;
  });
  return rows.length + queued;
}

/* ------------------------------ Images ------------------------------ */
// Previews (5–30 KB) by photoId, kept while the app runs (dropped on a secret lock); full images
// are kept by the viewer only while it is open.
const PREVIEW_CACHE_MAX = 400;
const previews = new Map();
const pending = new Map();
// Bumped by clearPhotoImages: an answer asked for before it (a secret photo's, before the lock) is
// not kept.
let imageGeneration = 0;

export function cachedPreview(photoId) {
  return previews.get(photoId) ?? null;
}

// The image of a photo: { url, variant, width, height, expired, hasLocalOriginal, missing?, offline? }.
export function loadPhotoImage(photoId, variant = "preview") {
  if (variant === "preview" && previews.has(photoId)) return Promise.resolve(previews.get(photoId));
  const key = `${variant}:${photoId}`;
  if (pending.has(key)) return pending.get(key);
  const generation = imageGeneration;
  const request = photoCall("image", photoId, { variant }).then((info) => {
    if (!info?.url) throw Error("PHOTO_NOT_FOUND");
    if (variant === "preview" && info.variant === "preview" && generation === imageGeneration) {
      previews.set(photoId, info);
      while (previews.size > PREVIEW_CACHE_MAX) previews.delete(previews.keys().next().value);
    }
    return info;
  }).finally(() => {
    if (pending.get(key) === request) pending.delete(key);
  });
  pending.set(key, request);
  return request;
}

// Drops the cached previews; the requests still out are not kept when they answer, and a new
// request does not wait for them.
export function clearPhotoImages() {
  imageGeneration += 1;
  previews.clear();
  pending.clear();
}

// The preview's data URL for a tile or a chip (null while it loads or when it cannot be had).
// `retry` changes (e.g. the upload state) ask again after a refusal.
export function usePhotoPreview(photoId, retry) {
  const [url, setUrl] = useState(() => cachedPreview(photoId)?.url ?? null);
  useEffect(() => {
    let live = true;
    const hit = cachedPreview(photoId);
    if (hit) {
      setUrl(hit.url);
      return undefined;
    }
    setUrl(null);
    if (!photoId) return undefined;
    loadPhotoImage(photoId, "preview").then((info) => live && setUrl(info.url), () => {});
    return () => { live = false; };
  }, [photoId, retry]);
  return url;
}

/* ------------------------------ Secret categories ------------------------------ */
// Main does not know the renderer's secret session: told right after a verified unlock and on lock.
// A lock also drops the cached previews; subscribers (the gallery) load again.
let secretVersion = 0;
const secretListeners = new Set();
export function setPhotoSecretSession(unlocked) {
  if (!unlocked) clearPhotoImages();
  const done = () => {
    secretVersion++;
    secretListeners.forEach((fn) => fn());
    void refreshPhotoStates();
  };
  photoCall("secretSession", unlocked === true).then(done, done);
}
export function usePhotoSecretVersion() {
  return useSyncExternalStore((fn) => {
    secretListeners.add(fn);
    return () => secretListeners.delete(fn);
  }, () => secretVersion);
}

/* ------------------------------ Tasks ------------------------------ */
// Who a photo belongs to, as the main screen shows it ({ title, color } or null): set by the main
// screen, read by the viewer opened from 설정 > 사진 (which has no task list of its own).
let taskLookup = () => null;
export function setPhotoTaskLookup(fn) {
  taskLookup = typeof fn === "function" ? fn : () => null;
}
export const photoTaskInfo = (taskId) => (taskId ? taskLookup(taskId) : null);

// "할 일로 가기": the main screen opens the task (TodoContent listens).
export const OPEN_TASK_EVENT = "thread:open-task";
export function requestOpenTask(taskId) {
  window.dispatchEvent(new CustomEvent(OPEN_TASK_EVENT, { detail: { tid: taskId } }));
}

// "설정 > 사진" links: the settings open on that page (Settings.modal listens).
export const SETTINGS_PAGE_EVENT = "thread:settings-page";
export function openSettingsPage(page) {
  window.dispatchEvent(new CustomEvent(SETTINGS_PAGE_EVENT, { detail: { page } }));
  openModal("SETTINGS");
}

/* ------------------------------ Deleting ------------------------------ */
// A photo deleted from a task (#114 photo deletion): it leaves the screens at once (a hidden
// task/photo pair, until the lists drop it), the main screen's undo notice says "사진을 삭제했습니다"
// with 되돌리기 (Ctrl Z), and the undo puts it back where it was (photo/restore). Main keeps what it
// took off for this run; the blobs stay on the server until no task has listed them for 30 days.
const HIDE_MS = 20000;
const hidden = new Map(); // "taskId/photoId" → timer
let hiddenVersion = 0;
const hiddenListeners = new Set();
const hiddenChanged = () => {
  hiddenVersion++;
  hiddenListeners.forEach((fn) => fn());
};
const pairKey = (taskId, photoId) => `${taskId}/${photoId}`;
function hidePair(taskId, photoId) {
  const key = pairKey(taskId, photoId);
  clearTimeout(hidden.get(key));
  hidden.set(key, setTimeout(() => { hidden.delete(key); hiddenChanged(); }, HIDE_MS));
}
function showPair(taskId, photoId) {
  const key = pairKey(taskId, photoId);
  clearTimeout(hidden.get(key));
  hidden.delete(key);
}
export const isPhotoHidden = (taskId, photoId) => hidden.has(pairKey(taskId, photoId));
// Re-renders when a deleted photo is hidden or shown again.
export function usePhotoHidden() {
  return useSyncExternalStore((fn) => {
    hiddenListeners.add(fn);
    return () => hiddenListeners.delete(fn);
  }, () => hiddenVersion);
}

// Bumped after deletes and undos: 설정 > 사진's numbers and 모든 사진 load again.
let changeVersion = 0;
const changeListeners = new Set();
const photosChanged = () => {
  changeVersion++;
  changeListeners.forEach((fn) => fn());
};
export function usePhotoChangeVersion() {
  return useSyncExternalStore((fn) => {
    changeListeners.add(fn);
    return () => changeListeners.delete(fn);
  }, () => changeVersion);
}

// The main screen's undo notice (TodoContent sets it): fn({ count, secret, taskId, undo, onEnd })
// shows it and returns settle(ok) for the change's answer, as useUndoNotice's show does; onEnd(used)
// runs once when its undo is over.
let noticeHandler = null;
export function setPhotoNoticeHandler(fn) {
  noticeHandler = typeof fn === "function" ? fn : null;
}
export function showPhotoNotice(info) {
  return noticeHandler ? noticeHandler(info) : null;
}

// Puts deleted photos back ([{ taskId, photoId }]).
export function restorePhotos(items) {
  const list = (items ?? []).filter((it) => it && it.taskId && it.photoId);
  if (!list.length) return Promise.resolve(null);
  for (const it of list) showPair(it.taskId, it.photoId);
  hiddenChanged();
  return photoCall("restore", list.map(({ taskId, photoId }) => ({ taskId, photoId }))).then((result) => {
    for (const it of result?.failed ?? []) hidePair(it.taskId, it.photoId);
    if (result?.failed?.length) Toast.error(photoErrorText(result.failed[0].code, "사진을 되돌리지 못했어요."));
    hiddenChanged();
    photosChanged();
    return result;
  }, (error) => {
    Toast.error(photoErrorText(error?.message, "사진을 되돌리지 못했어요."));
    photosChanged();
    return null;
  });
}

// The undo of these deletes is over: main frees their blobs on the server and here right away (the
// ones no task lists any more); 설정 > 사진's numbers load again.
export function purgePhotos(items) {
  const list = (items ?? []).filter((it) => it && it.taskId && it.photoId).map(({ taskId, photoId }) => ({ taskId, photoId }));
  if (!list.length) return Promise.resolve(null);
  return photoCall("purge", list).then((result) => { photosChanged(); return result; }, () => null);
}

// Deletes photos from their tasks ([{ taskId, photoId, secret? }]) at once, with the undo notice.
// count: how many photos the notice names (a photo several tasks list is one). Once the notice is
// over without 되돌리기 (and every delete was answered) the photos are purged. Resolves to the
// task/photo pairs deleted.
export async function deletePhotos(items, { count } = {}) {
  const list = (items ?? []).filter((it) => it && it.taskId && it.photoId);
  if (!list.length) return [];
  for (const it of list) hidePair(it.taskId, it.photoId);
  hiddenChanged();
  const deleted = [];
  let answered;
  const done = new Promise((resolve) => { answered = resolve; });
  const settle = showPhotoNotice({
    count: count ?? list.length, taskId: list[0].taskId, secret: list.some((it) => it.secret), undo: () => { void restorePhotos(deleted); },
    onEnd: (used) => { if (!used) done.then(() => purgePhotos(deleted)); },
  });
  let refused = null;
  for (const it of list) {
    try {
      await photoCall("remove", it.taskId, it.photoId);
      deleted.push({ taskId: it.taskId, photoId: it.photoId });
    } catch (error) {
      showPair(it.taskId, it.photoId);
      refused = refused ?? error?.message ?? "PHOTO_ACTION_FAILED";
    }
  }
  if (refused) {
    hiddenChanged();
    Toast.error(photoErrorText(refused, "사진을 삭제하지 못했어요."));
  }
  settle?.(deleted.length > 0);
  answered();
  // Without the main screen's notice there is no undo: purge at once.
  if (!settle) void purgePhotos(deleted);
  photosChanged();
  return deleted;
}

/* ------------------------------ Text ------------------------------ */
const KB = 1024, MB = 1024 * 1024, GB = 1024 * 1024 * 1024;
// "210KB", "1.2MB", "16.1MB", "1GB" (the mock's sizes).
export function photoSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < MB) return `${Math.max(n > 0 ? 1 : 0, Math.round(n / KB))}KB`;
  if (n < GB) return `${(n / MB).toFixed(n < 100 * MB ? 1 : 0)}MB`;
  return `${(n / GB).toFixed(1).replace(/\.0$/, "")}GB`;
}

const ERRORS = {
  PHOTO_UNSUPPORTED: "붙일 수 없는 형식의 사진이에요.",
  PHOTO_TOO_LARGE: "사진이 너무 커서 붙이지 못했어요.",
  PHOTO_LIMIT: `사진은 할 일 하나에 ${PHOTO_LIMIT}장까지 붙일 수 있어요.`,
  PHOTO_READ_ONLY: "읽기 전용 기기에서는 사진을 붙일 수 없어요.",
  SECRET_LOCKED: "비밀 카테고리 잠금을 풀어야 해요.",
  SYNC_REQUIRED: "동기화한 뒤에 다시 해 주세요.",
  VAULT_LOCKED: "보관함이 잠겨 있어요.",
  VAULT_BUSY: "잠시 뒤에 다시 해 주세요.",
  ENTITY_DELETED: "지워진 할 일이에요.",
  PHOTO_EXPIRED: "원본이 없어 미리보기만 내려받을 수 있어요.",
  PHOTO_NOT_FOUND: "사진을 찾지 못했어요.",
};
export function photoErrorText(code, fallback = "사진을 붙이지 못했어요.") {
  return ERRORS[code] ?? fallback;
}

/* ------------------------------ Pasting ------------------------------ */
// The image files of a paste, when it is a picture paste: a paste that also has text stays a text
// paste (a copied table or document often carries a picture of itself).
export function pastedPhotoFiles(clipboardData) {
  const files = pastedImages(clipboardData);
  if (!files.length) return [];
  let text = "";
  try { text = clipboardData?.getData?.("text/plain") || clipboardData?.getData?.("text") || ""; } catch { text = ""; }
  return text.trim() ? [] : files;
}

// Decodes and resizes the files (utils/photoImage). Resolves { images, refused } with the first
// refusal's code for the ones that could not be used.
export async function prepareImages(files, prepare = preparePhoto) {
  const images = [];
  let refused = null;
  for (const file of files) {
    try {
      images.push(await prepare(file));
    } catch (error) {
      refused = refused ?? (error?.message || "PHOTO_UNSUPPORTED");
    }
  }
  return { images, refused };
}
