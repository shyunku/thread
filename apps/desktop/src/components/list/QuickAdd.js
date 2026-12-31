import "./QuickAdd.scss";
import { useEffect, useMemo, useRef, useState } from "react";
import Task from "objects/Task";
import Toast from "molecules/Toast";
import { CategoryPicker, DatePicker, RepeatPicker, openPopupCount } from "molecules/pickers";
import { AlertIcon, CalendarIcon, CloseIcon, PlusIcon, RepeatIcon, ShieldIcon, SparkIcon, StarIcon } from "molecules/pickers/icons";
import PhotoViewer from "../photo/PhotoViewer";
import AiConfirm from "../ai/AiConfirm";
import AiNotice from "../ai/AiNotice";
import { aiCall, aiFailure, aiView, loadAiSettings, nameOf, openAiSettings, PROVIDER_NAMES, saveAiSettings, useAiSettings } from "../ai/aiStore";
import { aiDrafts, entriesOf } from "../ai/aiTasks";
import {
  PHOTO_LIMIT, openSettingsPage, pastedPhotoFiles, photoCall, photoErrorText, photoSize, photoState, prepareImages, putPhotoState,
  showPhotoNotice, usePhotoPreview, usePhotoStates,
} from "../photo/photoStore";
import { categoryColor } from "utils/categoryColors";
import { TODO_MENU_TYPE } from "utils/menuFilters";
import { periodChipText } from "utils/periodDisplay";
import { endOfDay, normalRepeat, repeatName } from "utils/repeatRule";
import { periodOffset } from "utils/taskPeriod";
import { dueMs, formatDueChip } from "utils/timeDisplay";
import { useDateFormat, useTimeFormat } from "utils/timeFormat";

// What the chips start with, from the screen (#102): 오늘 and 다음 7일 → today; 진행 중 → a period
// over today, so the new task is on it (#122); calendar / timeline → the picked day (`day`); a
// category screen → that category (a secret one only while unlocked); 중요 → starred, unless the star cannot be stored yet (canStar false: no sync
// status yet). A day means its end (no time). No period to start with elsewhere (start, #109).
export function quickAddDefaults({ menuType, category, secretUnlocked = false, day = null, now = Date.now(), canStar = true } = {}) {
  const picked = day !== null && day !== undefined ? endOfDay(day) : null;
  const own = category && category.default === false && category.id != null && (!category.secret || secretUnlocked);
  const runningMenu = menuType === TODO_MENU_TYPE.RUNNING;
  const todayMenu = runningMenu || menuType === TODO_MENU_TYPE.TODAY || menuType === TODO_MENU_TYPE.NEXT_7_DAYS;
  const due = picked ?? (todayMenu ? endOfDay(now) : null);
  return {
    due,
    start: runningMenu && due === endOfDay(now) ? new Date(now).setHours(0, 0, 0, 0) : null,
    repeat: null,
    categoryIds: own ? [category.id] : [],
    important: canStar && menuType === TODO_MENU_TYPE.IMPORTANT,
  };
}

// The new task. Everything goes in the one addTask entity (task/addTask takes the due, the repeat
// with its anchor, the period's start (#109), the categories and the star together); a repeat
// and a start need a due. stageIds: the pasted photos (#114), staged in main; main puts them into
// the new row ({ stage }), the ones still uploading once they are up.
export function buildQuickTask(title, draft, stageIds = []) {
  const due = dueMs(draft.due);
  const task = new Task(title, due === null ? null : new Date(due));
  const start = due === null ? null : dueMs(draft.start);
  // A start not before the end cannot be a period: the end stays and the start is left out.
  const offset = start === null || start >= due ? 0 : periodOffset(start, due);
  task.startOffset = offset;
  task.startDate = offset ? due - offset : null;
  task.repeatPeriod = due === null ? null : normalRepeat(draft.repeat);
  for (const cid of draft.categoryIds ?? []) task.categories[cid] = true;
  task.important = !!draft.important;
  if (stageIds.length) task.photos = stageIds.map((stage) => ({ stage }));
  return task;
}

// A pasted photo above the input (#114 mock .qpc.file): 20px thumbnail, the file name, its size and
// × (사진 빼기). Pressing it opens the viewer. The open button and the × are siblings in the chip's
// box (no button inside a button).
function PhotoChip({ id, onOpen, onRemove }) {
  const view = photoState(id);
  const url = usePhotoPreview(id, view?.state);
  const name = view?.photo?.name ?? "사진";
  return (
    <span className="qpc">
      <button type="button" className="qpc-open" aria-label={`사진 크게 보기: ${name}`} onClick={onOpen}>
        <span className="th">{url && <img src={url} alt="" draggable={false} />}</span>
        <span className="nm">{name}</span>
        {view?.photo?.size > 0 && <span className="sz">{photoSize(view.photo.size)}</span>}
      </button>
      {onRemove && (
        <button type="button" className="x" aria-label={`사진 빼기: ${name}`} data-tip="사진 빼기" onClick={onRemove}>
          <CloseIcon size={11} />
        </button>
      )}
    </span>
  );
}

const composing = (event) => event.nativeEvent?.isComposing || event.keyCode === 229;
const isModalOpen = () => !!document.querySelector(".modal.active");
// A task title: at most 500 UTF-16 units (the field's own limit outside AI mode, which allows a
// longer note), never ending in half an emoji.
export const TITLE_MAX = 500;
export function cutTitle(text) {
  const cut = text.slice(0, TITLE_MAX);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

// The AI mode (#114.5): { on, phase: "idle" | "wait" | "fail" | "confirm", code, failAt, request,
// result }, kept in the bar's store with the title so it stays across the views.
const AI_OFF = Object.freeze({ on: false, phase: "idle", code: null, failAt: 0, request: null, result: null });
// The request being waited for (any bar): its answer is used only while it is still this one
// (Esc, turning the mode off or another request drops it).
const aiRun = { current: null };
let aiSeq = 0;
// The light around the field keeps its place when the bar is drawn again (one lap = 7 s).
const lapDelay = () => `${-Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) % 7000)}ms`;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// New defaults on the same screen: each chip still at the old default takes the new one; chips
// the user changed stay (another picked day moves only an untouched date). The date chip is the
// due and the start together (#109): a period the user picked never follows by its end alone.
const followDefaults = (draft, was, next) => {
  const out = { ...draft };
  for (const key of Object.keys(next)) if (same(draft[key], was?.[key])) out[key] = next[key];
  if (!same(draft.due ?? null, was?.due ?? null) || !same(draft.start ?? null, was?.start ?? null)) {
    out.due = draft.due;
    out.start = draft.start;
  }
  return out;
};
// The bar's state { title, draft, base (the defaults the draft follows), screenKey } brought up to
// the screen and defaults it is drawn with: a new screen starts the chips over (the title stays),
// new defaults move only the chips still at the old ones.
const reconcile = (state, screenKey, defaults) => {
  if (!state) return { title: "", draft: defaults, base: defaults, screenKey };
  if (state.screenKey !== screenKey) return { ...state, draft: defaults, base: defaults, screenKey };
  if (!same(state.base, defaults)) return { ...state, draft: followDefaults(state.draft, state.base, defaults), base: defaults };
  return state;
};

// The quick-add bar at the bottom of a view (#102 mock quickAdd): "+", the title field (Enter
// adds; Ctrl+N focuses it) and the chips 날짜 / 반복 / 카테고리 / 중요, whose pickers open above
// the bar. The title is taken as typed (no dates read from it); a period picked in the date
// picker shows as one chip, "11/20 ~ 11/23" (#109). A set date or category chip has a × on hover that takes it out (the date also over
// the screen's default). After adding, the chips go back to `defaults` (see quickAddDefaults).
// contextKey: the screen (menu, category); a new one starts the chips over. When only the
// defaults move (today's date at midnight, another picked day), untouched chips follow them and
// changed ones stay.
// Without it every change of `defaults` starts over.
// store: [state, setState] kept by the screen, so the list, calendar and timeline bars share what
// was typed and chosen (#107); each view's defaults still move the untouched chips. Without it the
// bar keeps its own.
// categories: the ones that can be chosen [{ id, title, color, secret }];
// onAdd(task); onCreateCategory(name, color) → Promise<id> (the picker's 새 카테고리).
// canStar false hides 중요 (the star would be dropped).
// Photos (#114): a picture pasted into the field (Ctrl V; a paste with text stays a text paste) is
// staged in main and shows as a chip on the box's first line, above the input; up to PHOTO_LIMIT.
// × discards it; adding puts the staged ones into the new task. They stay with the title in the
// store (state.photos: stage ids) across views and screens.
// AI mode (#114.5 mock quickAdd): the "✦ AI" chip first in the chips row (Ctrl J anywhere) turns
// it on, the first time after a notice of what is sent where. Then Enter (or ✦) sends the text and
// the photos to the company of 설정 > AI through main; while it reads, the field is read-only and
// Esc stops it (the text stays). The answer opens the add-confirm window (AiConfirm), or with 추가
// 전에 확인 off adds at once through onAddMany with the undo notice. A failure glows red, shakes
// once and keeps its reason above the field until the field is edited. Chips the user changed
// win over the AI for every task (aiTasks.aiDrafts). Photos pasted in AI mode are staged without
// uploading; they go into the (first) task when 설정 > 사진 "AI가 읽은 사진도 붙이기" is on, else
// they are discarded once added.
// onAddMany(entries, { stageIds, attach, notice }): entries [{ task, subtasks }].
export default function QuickAdd({ defaults, contextKey, categories = [], onAdd, onAddMany, onCreateCategory, timeFormat, canStar = true, store }) {
  const prefTf = useTimeFormat(), df = useDateFormat();
  const tf = timeFormat === "24" || timeFormat === "12" ? timeFormat : prefTf;
  const own = useState(null);
  const [stored, setStored] = store ?? own;
  const [open, setOpen] = useState(null); // { kind: "date" | "repeat" | "cat", el }
  const [viewing, setViewing] = useState(null); // the chip whose photo the viewer shows
  const barRef = useRef(null);
  const inputRef = useRef(null);
  const screenKey = contextKey ?? JSON.stringify(defaults);
  // Drawn with the state brought up to this screen and its defaults; the store follows.
  const state = reconcile(stored, screenKey, defaults);
  useEffect(() => {
    if (state !== stored) setStored(state);
  });
  const { title, draft } = state;
  const photos = state.photos ?? [];
  const ai = state.ai ?? AI_OFF;
  const update = (change) => setStored((s) => change(reconcile(s, screenKey, defaults)));
  // An AI state change; a function gets the current one and may return it unchanged.
  const setAi = (change) => setStored((s) => {
    const base = s ?? reconcile(null, screenKey, defaults);
    const cur = base.ai ?? AI_OFF;
    const next = typeof change === "function" ? change(cur) : { ...cur, ...change };
    return next === cur ? base : { ...base, ai: next };
  });
  // Editing the field takes a failure's reason away.
  const setTitle = (text) => update((s) => ({ ...s, title: text, ...(s.ai?.phase === "fail" && { ai: { ...s.ai, phase: "idle", code: null } }) }));
  const setDraft = (next) => update((s) => ({ ...s, draft: typeof next === "function" ? next(s.draft) : next }));
  // Photo changes leave the screen's chips alone (a paste may finish after a screen change).
  const setPhotos = (change) => setStored((s) => {
    const base = s ?? reconcile(null, screenKey, defaults);
    return { ...base, photos: change(base.photos ?? []) };
  });
  usePhotoStates();
  const photosRef = useRef(photos);
  photosRef.current = photos;
  const preparing = useRef(0);

  // Pasted pictures: decoded here (utils/photoImage), staged in main, then shown as chips. Like
  // editing the text, a paste takes a failure's reason away.
  const pastePhotos = async (files) => {
    setAi((cur) => (cur.phase === "fail" ? { ...cur, phase: "idle", code: null } : cur));
    const room = PHOTO_LIMIT - photosRef.current.length - preparing.current;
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
      // In AI mode they are only read for now (uploaded once they go into a task).
      const views = await photoCall("stage", images, aiOnRef.current ? { defer: true } : {});
      const ids = [];
      for (const view of Array.isArray(views) ? views : []) {
        putPhotoState(view);
        ids.push(view.stageId ?? view.photoId);
      }
      setPhotos((list) => [...list, ...ids.filter((id) => !list.includes(id))]);
    } catch (error) {
      Toast.error(photoErrorText(error?.message));
    } finally {
      preparing.current -= take.length;
    }
  };
  // 사진 삭제 in the viewer (#114): the chip goes with the undo notice ("사진을 삭제했습니다"), which
  // can put it back where it was; the staged photo is discarded once the notice is over without it
  // (right away when there is no notice).
  const deleteChip = (id) => {
    const index = photosRef.current.indexOf(id);
    if (index < 0 || latest.current.ai?.phase === "wait") return;
    setPhotos((list) => list.filter((x) => x !== id));
    const discard = () => photoCall("discard", [id]).catch(() => {});
    const settle = showPhotoNotice({
      count: 1, taskId: null, secret: false,
      onEnd: (used) => { if (!used) discard(); },
      undo: () => {
        setPhotos((list) => {
          if (list.includes(id)) return list;
          if (list.length >= PHOTO_LIMIT) {
            photoCall("discard", [id]).catch(() => {});
            Toast.warn(photoErrorText("PHOTO_LIMIT"));
            return list;
          }
          const next = [...list];
          next.splice(Math.min(index, next.length), 0, id);
          return next;
        });
      },
    });
    if (settle) settle(true);
    else discard();
  };
  const dropPhoto = (id) => {
    if (ai.phase === "wait") return;
    setPhotos((list) => list.filter((x) => x !== id));
    if (ai.phase === "fail") setAi({ phase: "idle", code: null });
    photoCall("discard", [id]).catch(() => {});
    inputRef.current?.focus();
  };

  useEffect(() => {
    const onKey = (event) => {
      // By the key's place, so it works with the Korean layout too (key "ㅜ").
      const isN = event.code === "KeyN" || String(event.key).toLowerCase() === "n";
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || !isN) return;
      if (event.defaultPrevented || openPopupCount() > 0) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ------------------------------ AI mode (#114.5) ------------------------------ */
  const aiSettings = useAiSettings();
  const [notice, setNotice] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [lap] = useState(lapDelay);
  const aiOnRef = useRef(ai.on);
  aiOnRef.current = ai.on;
  const latest = useRef({});

  const turnAi = (on) => {
    if (!on && aiRun.current) {
      aiCall("cancel", aiRun.current).catch(() => {});
      aiRun.current = null;
    }
    setAi(on ? { on: true, phase: "idle", code: null, result: null } : { ...AI_OFF });
    inputRef.current?.focus();
  };
  // The chip and Ctrl J. The first time, the notice asks before it is on.
  const toggleAi = () => {
    const cur = latest.current.ai;
    if (cur.phase === "confirm") return;
    if (!cur.on && !aiView().noticeSeen) { setNotice(true); return; }
    turnAi(!cur.on);
  };
  const toggleRef = useRef(toggleAi);
  toggleRef.current = toggleAi;
  useEffect(() => {
    const onKey = (event) => {
      const isJ = event.code === "KeyJ" || String(event.key).toLowerCase() === "j";
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || !isJ) return;
      if (event.defaultPrevented || event.repeat || openPopupCount() > 0 || isModalOpen()) return;
      event.preventDefault();
      toggleRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Esc while it reads: the request stops, the text stays.
  const cancelAi = () => {
    if (aiRun.current) aiCall("cancel", aiRun.current).catch(() => {});
    aiRun.current = null;
    setAi((cur) => (cur.phase === "wait" ? { ...cur, phase: "idle", request: null } : cur));
    inputRef.current?.focus();
  };
  const cancelRef = useRef(cancelAi);
  cancelRef.current = cancelAi;
  const waiting = ai.on && ai.phase === "wait";
  useEffect(() => {
    if (!waiting) return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || openPopupCount() > 0 || isModalOpen()) return;
      event.preventDefault();
      cancelRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [waiting]);

  // A failure shakes the bar once (0.44 s); a new failure shakes it again.
  useEffect(() => {
    if (!ai.failAt || ai.phase !== "fail") return undefined;
    setShaking(true);
    const timer = setTimeout(() => setShaking(false), 440);
    return () => clearTimeout(timer);
  }, [ai.failAt, ai.phase]);

  // After an AI add: the text and the chips start over; of the photos only the request's go (a
  // paste that finished while the AI read stays for the next one).
  const clearBar = (used) => update((s) => ({ ...s, title: "", draft: defaults, photos: (s.photos ?? []).filter((id) => !used.includes(id)) }));
  // The request's photos still in the bar (one deleted from the viewer meanwhile is not added).
  const stillThere = (ids) => ids.filter((id) => latest.current.photos.includes(id));
  // The AI's tasks into the list. Photos go into the (first) task or are discarded (onAddMany).
  const addAiEntries = (entries, stageIds, attach, withNotice) => {
    if (!entries.length) return;
    onAddMany?.(entries, { stageIds, attach, notice: withNotice });
  };
  const aiAdd = async () => {
    const now = latest.current;
    const text = now.title.trim(), stageIds = [...now.photos];
    if (!text && !stageIds.length) { inputRef.current?.focus(); return; }
    if (now.ai.phase === "wait") return;
    const id = `q${Date.now().toString(36)}${++aiSeq}`;
    // The chips as they are now, against the screen's defaults they started from (aiDrafts).
    const chips = { draft: now.chipDraft, base: now.base ?? now.defaults };
    aiRun.current = id;
    setAi({ phase: "wait", code: null, request: id, result: null });
    const fresh = loadAiSettings();
    const fail = (error) => {
      const code = error?.message || "AI_FAILED";
      setAi(code === "AI_CANCELLED" ? { phase: "idle", request: null } : { phase: "fail", code, failAt: Date.now(), request: null });
    };
    let result, settings;
    try {
      result = await aiCall("extract", { text, stageIds }, id);
      if (aiRun.current !== id) return;
      settings = await fresh;
    } catch (error) {
      if (aiRun.current !== id) return;
      aiRun.current = null;
      fail(error);
      return;
    }
    if (aiRun.current !== id) return;
    aiRun.current = null;
    // From here on this request settles whatever happens (a failure shows as one).
    try {
      const drafts = aiDrafts(result?.tasks, chips, latest.current.categories.map((c) => c.id));
      if (!drafts.length) throw Error("AI_NO_TASK");
      const attach = settings?.attachPhotos === true;
      if (settings?.confirm !== false) {
        const name = (PROVIDER_NAMES[result.provider] ?? nameOf(settings)).name;
        setAi({ phase: "confirm", request: null, result: { drafts, photos: stageIds, attach, source: [name, result.model].filter(Boolean).join(" · ") } });
        return;
      }
      setAi({ phase: "idle", request: null, result: null });
      addAiEntries(entriesOf(drafts, buildQuickTask, latest.current.canStar), stillThere(stageIds), attach, true);
      clearBar(stageIds);
    } catch (error) {
      fail(error);
    }
  };
  const confirmAdd = (drafts, never) => {
    const result = latest.current.ai.result;
    if (!result) return;
    addAiEntries(entriesOf(drafts, buildQuickTask, latest.current.canStar), stillThere(result.photos), result.attach, false);
    if (never) saveAiSettings({ confirm: false }).catch(() => Toast.error("설정을 저장하지 못했어요."));
    setAi({ phase: "idle", result: null });
    clearBar(result.photos);
    inputRef.current?.focus();
  };
  const confirmCancel = () => {
    setAi({ phase: "idle", result: null });
    inputRef.current?.focus();
  };
  // 설정 > 사진 from the confirm window: it closes first (the text and the photos stay, so Enter
  // asks again), then the settings open where they can be seen.
  const confirmPhotoSettings = () => {
    confirmCancel();
    openSettingsPage("PHOTO");
  };
  // The confirm window's edits, kept with the result in the store: a bar drawn again (a search, a
  // locked category screen and back) opens them as they were.
  const confirmEdit = (list) => setAi((cur) => (cur.phase === "confirm" && cur.result ? { ...cur, result: { ...cur.result, drafts: list } } : cur));

  const byId = useMemo(() => Object.fromEntries(categories.map((c) => [c.id, c])), [categories]);
  const chosen = (draft.categoryIds ?? []).map((id) => byId[id]).filter(Boolean);
  const due = dueMs(draft.due);
  const start = due === null ? null : dueMs(draft.start);
  const repeat = due === null ? null : normalRepeat(draft.repeat);
  const dateText = due === null ? "" : start !== null ? periodChipText(start, due, tf, Date.now(), df) : formatDueChip(due, tf, Date.now(), df);

  // The handlers above read the bar as it is now (they run from key listeners and after awaits).
  latest.current = {
    ai, title, draft, base: state.base, photos, categories, canStar, defaults,
    chipDraft: { ...draft, important: canStar && !!draft.important, categoryIds: chosen.map((c) => c.id) },
  };

  const add = () => {
    if (ai.on) { void aiAdd(); return; }
    const text = cutTitle(title.trim()).trim();
    if (!text) return;
    onAdd?.(buildQuickTask(text, { ...draft, important: canStar && draft.important, categoryIds: chosen.map((c) => c.id) }, photos));
    update((s) => ({ ...s, title: "", draft: defaults, photos: [] }));
  };

  // el: the chip's button (focus returns to it); box: the chip as drawn (with its ×).
  const toggle = (kind) => (event) => {
    const el = event.currentTarget;
    const box = el.closest(".qa-chip") ?? el;
    // Where the chip sits in the bar: choosing a category re-renders the chips and can replace
    // this one, and a detached chip measures as 0, which threw the picker to the left edge (#106).
    // Measured without the press scale (.qa-chip:active, still easing back on click): its
    // centre with the layout width. The scaled left put the picker 1px off after the first
    // pick, which detaches the plain 카테고리 chip (#107).
    const bar = barRef.current?.getBoundingClientRect(), at = box.getBoundingClientRect();
    const width = box.offsetWidth || at.width, left = (at.left + at.right) / 2 - width / 2;
    const dx = bar ? left - bar.left : 0;
    setOpen((current) => (current?.kind === kind && current.el === el ? null : { kind, el, box, dx, width }));
  };
  const close = () => setOpen(null);
  // ×: the date chip goes to no date (and no repeat, which needs one); a category chip leaves.
  const clearDue = () => {
    close();
    setDraft((d) => ({ ...d, due: null, start: null, repeat: null }));
    inputRef.current?.focus();
  };
  const dropCategory = (id) => {
    close();
    setDraft((d) => ({ ...d, categoryIds: (d.categoryIds ?? []).filter((x) => x !== id) }));
    inputRef.current?.focus();
  };
  // Above the bar (mock: bottom = the bar's top + 8): the date picker at the bar's left edge, the
  // repeat and category pickers at their chip.
  // The chip is measured like in toggle (centre and layout width), so the picker sits in the same
  // place while the chip is still easing back from its press and after a pick replaces it (#107:
  // it moved 2px left on the first pick or unpick).
  const anchor = open && {
    getBoundingClientRect() {
      const rect = open.box.isConnected ? open.box.getBoundingClientRect() : null;
      const liveWidth = rect && (open.box.offsetWidth || rect.width);
      const live = rect && { left: (rect.left + rect.right) / 2 - liveWidth / 2, width: liveWidth, top: rect.top };
      const bar = barRef.current?.getBoundingClientRect() ?? live;
      const width = live?.width ?? open.width;
      const left = open.kind === "date" ? bar.left : live ? live.left : bar.left + open.dx;
      return { left, right: left + width, top: bar.top, bottom: bar.top, width, height: 0 };
    },
  };
  const pickerProps = open && { anchor, placement: "top-start", gap: 8, ignoreOutside: [open.box], returnFocus: open.el };

  const chip = (on) => "qa-chip" + (on ? " on" : "");
  const viewerItems = viewing === null ? [] : photos.map((id) => {
    const photo = photoState(id)?.photo ?? {};
    return { photoId: id, name: photo.name ?? "사진", size: photo.size, width: photo.width, height: photo.height, addedAt: photo.added_at };
  });
  const failing = ai.on && ai.phase === "fail";
  const failure = failing ? aiFailure(ai.code) : null;
  const barClass = ["tc-quick", ai.on && "ai", waiting && "waiting", failing && "fail", failing && shaking && "shake"].filter(Boolean).join(" ");
  const aiTip = `${ai.on ? "AI 모드 끄기" : "AI 모드 켜기"} · Ctrl J`;
  const names = nameOf(aiSettings);
  return (
    <div className={barClass} ref={barRef} style={ai.on ? { "--qa-d": lap } : undefined}>
      {/* The light around the field (AI mode): it travels round, stops while the AI reads (an
          even border, a light scanning the field) and goes while a failure glows red. */}
      {ai.on && !failing && (
        <>
          <i className="qa-glow" aria-hidden="true"><b /></i>
          <i className="qa-ring" aria-hidden="true" />
          {waiting && <i className="qa-scan" aria-hidden="true" />}
        </>
      )}
      {photos.length > 0 && (
        <div className="qa-phline" aria-label="붙인 사진">
          {photos.map((id) => (
            <PhotoChip key={id} id={id} onOpen={() => setViewing(id)} onRemove={waiting ? null : () => dropPhoto(id)} />
          ))}
        </div>
      )}
      <div className="qa-in">
        {ai.on ? (
          <button type="button" className="qa-plus ai" aria-label="AI로 해석해서 추가" data-tip="AI로 해석해서 추가 · Enter" disabled={waiting}
            onClick={() => (title.trim() || photos.length ? add() : inputRef.current?.focus())}>
            <SparkIcon size={17} />
          </button>
        ) : (
          <button type="button" className="qa-plus" aria-label="할 일 추가" data-tip="할 일 추가" onClick={() => (title.trim() ? add() : inputRef.current?.focus())}>
            <PlusIcon />
          </button>
        )}
        <input
          ref={inputRef}
          type="text"
          data-quick-add=""
          aria-label="새 할 일"
          placeholder={ai.on ? "말하듯 적거나 사진을 붙여 넣으세요" : "할 일 추가"}
          value={title}
          maxLength={ai.on ? 2000 : 500}
          readOnly={waiting}
          aria-busy={waiting || undefined}
          aria-invalid={failing || undefined}
          onChange={(e) => setTitle(e.target.value)}
          onPaste={(e) => {
            const files = pastedPhotoFiles(e.clipboardData);
            if (!files.length) return;
            e.preventDefault();
            if (!waiting) void pastePhotos(files);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && waiting) { e.preventDefault(); cancelAi(); return; }
            if (e.key !== "Enter" || composing(e)) return;
            e.preventDefault();
            add();
          }}
        />
        {waiting ? (
          <span className="qa-waittx" role="status">해석하는 중…<span className="c"><kbd>Esc</kbd> 취소</span></span>
        ) : (
          <kbd className="qa-kbd" data-tip={ai.on ? "AI 모드 켜고 끄기" : undefined}>{ai.on ? "Ctrl J" : "Ctrl N"}</kbd>
        )}
      </div>
      <div className="qa-chips">
        <button type="button" className={"qa-chip qa-aitog" + (ai.on ? " on" : "")} aria-pressed={ai.on} aria-label="AI 모드" aria-keyshortcuts="Control+J"
          data-tip={aiTip} disabled={ai.phase === "confirm"} onClick={toggleAi}>
          <SparkIcon size={13} /><span>AI</span>
        </button>
        {due !== null ? (
          <span className="qa-chip on has-x">
            <button type="button" className="qa-hit" aria-label={`${start !== null ? "기간" : "기한"} ${dateText}`} onClick={toggle("date")}>
              <CalendarIcon /><span>{dateText}</span>
            </button>
            <button type="button" className="qa-x" aria-label="날짜 빼기" data-tip="날짜 빼기" onClick={clearDue}><CloseIcon /></button>
          </span>
        ) : (
          <button type="button" className={chip(false)} aria-label="기한 정하기" onClick={toggle("date")}>
            <CalendarIcon /><span>날짜</span>
          </button>
        )}
        <button type="button" className={chip(!!repeat)} aria-label={repeat ? `반복 ${repeatName(repeat, due)}` : "반복 정하기"} onClick={toggle("repeat")}>
          <RepeatIcon /><span>{repeat ? repeatName(repeat, due) : "반복"}</span>
        </button>
        {chosen.length ? chosen.map((c) => (
          <span key={c.id} className="qa-chip on has-x">
            <button type="button" className="qa-hit" aria-label={`카테고리 ${c.title}`} onClick={toggle("cat")}>
              {c.secret
                ? <span className="qa-shield" style={{ color: categoryColor(c) }}><ShieldIcon size={12} /></span>
                : <span className="qa-dot" style={{ background: categoryColor(c) }} />}
              <span className="qa-lb">{c.title}</span>
            </button>
            <button type="button" className="qa-x" aria-label={`카테고리 빼기: ${c.title}`} data-tip="카테고리 빼기" onClick={() => dropCategory(c.id)}><CloseIcon /></button>
          </span>
        )) : (
          <button type="button" className={chip(false)} aria-label="카테고리 고르기" onClick={toggle("cat")}>
            <span className="qa-dot" style={{ background: "var(--muted)" }} /><span>카테고리</span>
          </button>
        )}
        {canStar && (
          <button type="button" className={chip(!!draft.important)} aria-pressed={!!draft.important} aria-label="중요" onClick={() => setDraft((d) => ({ ...d, important: !d.important }))}>
            <StarIcon filled={!!draft.important} size={13} /><span>중요</span>
          </button>
        )}
      </div>
      {open?.kind === "date" && (
        <DatePicker
          {...pickerProps}
          value={due}
          start={start}
          timeFormat={tf}
          onChange={(ms, from) => { setDraft((d) => ({ ...d, due: ms, start: from ?? null })); close(); }}
          onCancel={close}
        />
      )}
      {open?.kind === "repeat" && (
        <RepeatPicker
          {...pickerProps}
          value={repeat}
          base={due}
          timeFormat={tf}
          // A repeat needs a due: without a date, today's end of day becomes it, with the start this
          // screen gives today (진행 중, #122).
          onSelect={(period) => setDraft((d) => {
            if (!period || dueMs(d.due) !== null) return { ...d, repeat: period };
            const today = endOfDay(Date.now());
            return { ...d, repeat: period, due: today, start: defaults.due === today ? defaults.start : null };
          })}
          onClose={close}
        />
      )}
      {open?.kind === "cat" && (
        <CategoryPicker
          {...pickerProps}
          categories={categories}
          selectedIds={chosen.map((c) => c.id)}
          onToggle={(id) => setDraft((d) => {
            const ids = d.categoryIds ?? [];
            return { ...d, categoryIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] };
          })}
          onCreate={onCreateCategory}
          onClose={close}
        />
      )}
      {failure && (
        <div className="qa-tip" role="alert">
          <AlertIcon size={14} />
          <span>{failure.text}</span>
          {failure.settings && <button type="button" className="lnk" onClick={openAiSettings}>설정 &gt; AI</button>}
        </div>
      )}
      {viewing !== null && (
        <PhotoViewer
          items={viewerItems}
          index={Math.max(0, photos.indexOf(viewing))}
          onClose={() => setViewing(null)}
          onDelete={waiting ? undefined : (item) => deleteChip(item.photoId)}
        />
      )}
      {notice && (
        <AiNotice
          corp={names.corp}
          name={names.name}
          onCancel={() => { setNotice(false); inputRef.current?.focus(); }}
          onSettings={() => { setNotice(false); openAiSettings(); }}
          onOn={() => {
            setNotice(false);
            saveAiSettings({ noticeSeen: true }).catch(() => {});
            turnAi(true);
          }}
        />
      )}
      {ai.on && ai.phase === "confirm" && ai.result && (
        <AiConfirm
          drafts={ai.result.drafts}
          photos={ai.result.photos.filter((id) => photos.includes(id))}
          attachPhotos={ai.result.attach}
          source={ai.result.source}
          categories={categories}
          onCreateCategory={onCreateCategory}
          timeFormat={tf}
          canStar={canStar}
          onAdd={confirmAdd}
          onCancel={confirmCancel}
          onChange={confirmEdit}
          onPhotoSettings={confirmPhotoSettings}
        />
      )}
    </div>
  );
}
