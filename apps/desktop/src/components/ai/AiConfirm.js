import "./AiConfirm.scss";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CategoryPicker, DatePicker, POPOVER_Z, RepeatPicker, openPopupCount, stopEvents, trapTab, usePopupLayer } from "molecules/pickers";
import {
  CalendarIcon, CheckIcon, CloseIcon, MemoIcon, PencilIcon, PlusIcon, RepeatIcon, ShieldIcon, SparkIcon, StarIcon, SubtaskIcon, UpIcon,
} from "molecules/pickers/icons";
import { openSettingsPage, usePhotoPreview } from "../photo/photoStore";
import { categoryColor } from "utils/categoryColors";
import { endOfDay, normalRepeat, repeatName } from "utils/repeatRule";
import { dueMs } from "utils/timeDisplay";
import { useDateFormat, useTimeFormat } from "utils/timeFormat";
import { aiDateText } from "./aiTasks";

const MEMO_MAX = 10000;
const composing = (event) => event.nativeEvent?.isComposing || event.keyCode === 229;
const isCtrlEnter = (event) => event.key === "Enter" && (event.ctrlKey || event.metaKey) && !composing(event);

function Thumb({ id }) {
  const url = usePhotoPreview(id);
  return <span className="th">{url && <img src={url} alt="" draggable={false} />}</span>;
}

// A memo box that grows with its text (#114 mock .aic-memo).
function MemoBox({ value, onChange, autoFocus }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  return (
    <div className="aic-mwrap">
      <textarea
        ref={ref}
        className="aic-memo"
        rows={1}
        value={value}
        maxLength={MEMO_MAX}
        placeholder="메모를 적어 두세요"
        aria-label="메모"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="aic-mn">{value.length.toLocaleString("en-US")} / 10,000</span>
    </div>
  );
}

// The add-confirm window of the quick add's AI mode (#114.5 mock confirmHtml): centred over the
// main window below the title bar, everything editable before adding. One task opens as its
// editor; several are rows with checkboxes, one of them open at a time. Chips: 날짜 (the app's
// DatePicker; × takes it out), 반복 (RepeatPicker), the categories (CategoryPicker, secret ones
// only while unlocked as the pickers offer them), 하위 할 일 and 메모 folded with a one-line
// preview. The photo line says whether the read photos go into the task (설정 > 사진 "AI가 읽은
// 사진도 붙이기"); with several tasks they go into the first included one.
// Ctrl Enter (anywhere) and Enter in a title add; Esc, 취소, × and a press on the backdrop cancel
// (with a picker open, Esc and that press close only the picker).
// onAdd(drafts, never): the edited drafts and "다시 보지 않기". onChange(drafts): every edit, so the
// caller can keep them (a window drawn again starts from `drafts`). onPhotoSettings(): 설정 > 사진
// (the caller closes the window first; without it the window closes itself and opens the settings).
export default function AiConfirm({ drafts, photos = [], attachPhotos = false, source = "", categories = [], onCreateCategory, timeFormat, canStar = true, onAdd, onCancel, onChange, onPhotoSettings }) {
  const prefTf = useTimeFormat(), df = useDateFormat();
  const tf = timeFormat === "24" || timeFormat === "12" ? timeFormat : prefTf;
  const [list, setList] = useState(() => drafts.map((d) => ({ ...d, subtasks: [...d.subtasks], categoryIds: [...d.categoryIds] })));
  const many = list.length > 1;
  const [open, setOpen] = useState(() => (many ? null : 0)); // the expanded row
  const [fold, setFold] = useState({}); // key → { subs, memo } open sections
  const [never, setNever] = useState(false);
  const [pick, setPick] = useState(null); // { kind, index, el }
  const [focusSub, setFocusSub] = useState(null); // { key, index } to focus after a render
  const [focusMemo, setFocusMemo] = useState(null);
  const wrapRef = useRef(null);
  const boxRef = useRef(null);
  const titleRef = useRef(null);
  const [now] = useState(() => Date.now());
  usePopupLayer(wrapRef, { onEscape: () => onCancel?.(), zBase: POPOVER_Z });
  const pickRef = useRef(null);
  pickRef.current = pick;
  // Every edit goes back to the caller.
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    changeRef.current?.(list);
  }, [list]);
  const byId = useMemo(() => Object.fromEntries(categories.map((c) => [c.id, c])), [categories]);

  // The open row's title takes focus (the one task at once; a row of several when it opens).
  useLayoutEffect(() => {
    (titleRef.current || boxRef.current)?.focus({ preventScroll: true });
  }, [open]);

  const edit = (index, change) => setList((all) => all.map((d, i) => (i === index ? { ...d, ...(typeof change === "function" ? change(d) : change) } : d)));
  const picked = list.filter((d) => d.on && d.title.trim()).length;
  const canAdd = picked > 0;
  const add = () => { if (canAdd) onAdd?.(list, never); };
  const openFold = (key, part, value) => setFold((f) => ({ ...f, [key]: { ...f[key], [part]: value } }));
  const toggle = (kind, index) => (event) => {
    const el = event.currentTarget.closest(".qa-chip") ?? event.currentTarget;
    setPick((p) => (p?.kind === kind && p.index === index ? null : { kind, index, el }));
  };
  const closePick = () => setPick(null);

  const dateChip = (d, i) => (d.due !== null ? (
    <span className={"qa-chip on has-x" + (pick?.kind === "date" && pick.index === i ? " open" : "")}>
      <button type="button" className="qa-hit" aria-label={`날짜 ${aiDateText(d.due, d.start, tf, df, now)}`} data-tip="날짜 · 시간 · 기간 고르기" onClick={toggle("date", i)}>
        <CalendarIcon /><span>{aiDateText(d.due, d.start, tf, df, now)}</span>
      </button>
      <button type="button" className="qa-x" aria-label="날짜 빼기" data-tip="날짜 빼기" onClick={() => { closePick(); edit(i, { due: null, start: null, repeat: null }); }}><CloseIcon /></button>
    </span>
  ) : (
    <button type="button" className={"qa-chip" + (pick?.kind === "date" && pick.index === i ? " open" : "")} aria-label="날짜 정하기" onClick={toggle("date", i)}>
      <CalendarIcon /><span>날짜</span>
    </button>
  ));
  const repeatChip = (d, i) => {
    const repeat = d.due === null ? null : normalRepeat(d.repeat);
    return (
      <button type="button" className={"qa-chip" + (repeat ? " on" : "") + (pick?.kind === "repeat" && pick.index === i ? " open" : "")} aria-label={repeat ? `반복 ${repeatName(repeat, d.due)}` : "반복 정하기"} onClick={toggle("repeat", i)}>
        <RepeatIcon /><span>{repeat ? repeatName(repeat, d.due) : "반복"}</span>
      </button>
    );
  };
  const categoryChips = (d, i) => {
    const chosen = d.categoryIds.map((id) => byId[id]).filter(Boolean);
    const isOpen = pick?.kind === "cat" && pick.index === i ? " open" : "";
    if (!chosen.length) {
      return (
        <button type="button" className={"qa-chip" + isOpen} aria-label="카테고리 고르기" onClick={toggle("cat", i)}>
          <span className="qa-dot" style={{ background: "var(--muted)" }} /><span>카테고리</span>
        </button>
      );
    }
    return chosen.map((c) => (
      <span key={c.id} className={"qa-chip on has-x" + isOpen}>
        <button type="button" className="qa-hit" aria-label={`카테고리 ${c.title}`} data-tip="카테고리 고르기 · 더하거나 빼기" onClick={toggle("cat", i)}>
          {c.secret
            ? <span className="qa-shield" style={{ color: categoryColor(c) }}><ShieldIcon size={12} /></span>
            : <span className="qa-dot" style={{ background: categoryColor(c) }} />}
          <span className="qa-lb">{c.title}</span>
        </button>
        <button type="button" className="qa-x" aria-label={`카테고리 빼기: ${c.title}`} data-tip="카테고리 빼기" onClick={() => { closePick(); edit(i, (x) => ({ categoryIds: x.categoryIds.filter((id) => id !== c.id) })); }}><CloseIcon /></button>
      </span>
    ));
  };

  const subtaskList = (d, i) => (
    <div className="aic-subs">
      {d.subtasks.map((s, j) => (
        <div className="aic-sub" key={j}>
          <i className="b" aria-hidden="true" />
          <input
            className="aic-si"
            value={s}
            maxLength={200}
            placeholder="하위 할 일"
            aria-label="하위 할 일"
            spellCheck={false}
            autoComplete="off"
            ref={(el) => {
              if (el && focusSub?.key === d.key && focusSub.index === j) { el.focus({ preventScroll: true }); setFocusSub(null); }
            }}
            onChange={(e) => edit(i, (x) => ({ subtasks: x.subtasks.map((v, k) => (k === j ? e.target.value : v)) }))}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || composing(e) || e.ctrlKey || e.metaKey) return;
              e.preventDefault();
              edit(i, (x) => ({ subtasks: [...x.subtasks.slice(0, j + 1), "", ...x.subtasks.slice(j + 1)] }));
              setFocusSub({ key: d.key, index: j + 1 });
            }}
          />
          <button type="button" className="aic-sx" aria-label="하위 할 일 빼기" data-tip="빼기" onClick={() => edit(i, (x) => ({ subtasks: x.subtasks.filter((_, k) => k !== j) }))}>
            <CloseIcon size={12} />
          </button>
        </div>
      ))}
      <button type="button" className="aic-sub add" onClick={() => { edit(i, (x) => ({ subtasks: [...x.subtasks, ""] })); setFocusSub({ key: d.key, index: d.subtasks.length }); }}>
        <PlusIcon size={13} /><span>하위 할 일 추가</span>
      </button>
    </div>
  );
  // 하위 할 일 and 메모 below the chips: a one-line preview, or the open editor.
  const more = (d, i) => {
    const f = fold[d.key] ?? {};
    const subs = f.subs ? (
      <>
        <div className="aic-bh">하위 할 일<button type="button" className="aic-up" aria-label="하위 할 일 접기" data-tip="접기" onClick={() => openFold(d.key, "subs", false)}><UpIcon /></button></div>
        {subtaskList(d, i)}
      </>
    ) : d.subtasks.some((s) => s.trim()) ? (
      <button type="button" className="aic-prev" onClick={() => openFold(d.key, "subs", true)}><SubtaskIcon /><span>{d.subtasks.filter((s) => s.trim()).join(" · ")}</span></button>
    ) : null;
    const memo = f.memo ? (
      <>
        <div className="aic-bh">메모<button type="button" className="aic-up" aria-label="메모 접기" data-tip="접기" onClick={() => openFold(d.key, "memo", false)}><UpIcon /></button></div>
        <MemoBox value={d.memo} autoFocus={focusMemo === d.key} onChange={(memo) => edit(i, { memo })} />
      </>
    ) : d.memo.trim() ? (
      <button type="button" className="aic-prev" onClick={() => { openFold(d.key, "memo", true); setFocusMemo(d.key); }}><MemoIcon /><span>{d.memo.replace(/\s+/g, " ").trim()}</span></button>
    ) : null;
    return subs || memo ? <div className="aic-more">{subs}{memo}</div> : null;
  };
  const foldChips = (d, i) => {
    const n = d.subtasks.filter((s) => s.trim()).length, f = fold[d.key] ?? {};
    return (
      <>
        <button type="button" className={"qa-chip" + (n ? " on" : "")} aria-expanded={!!f.subs} onClick={() => {
          const next = !f.subs;
          openFold(d.key, "subs", next);
          if (next && !d.subtasks.length) { edit(i, { subtasks: [""] }); setFocusSub({ key: d.key, index: 0 }); }
        }}>
          <SubtaskIcon /><span>{n ? `하위 할 일 ${n}` : "하위 할 일"}</span>
        </button>
        <button type="button" className={"qa-chip" + (d.memo.trim() ? " on" : "")} aria-expanded={!!f.memo} onClick={() => {
          const next = !f.memo;
          openFold(d.key, "memo", next);
          setFocusMemo(next ? d.key : null);
        }}>
          <MemoIcon /><span>메모</span>
        </button>
      </>
    );
  };
  const check = (d, i) => (
    <button
      type="button"
      className={"pk-cbx" + (d.on ? " on" : "")}
      role="checkbox"
      aria-checked={d.on}
      aria-label={d.on ? `이 할 일 빼기: ${d.title}` : `다시 넣기: ${d.title}`}
      data-tip={d.on ? "이 할 일 빼기" : "다시 넣기"}
      onClick={(e) => { e.stopPropagation(); edit(i, { on: !d.on }); }}
    >
      <CheckIcon />
    </button>
  );
  const editor = (d, i) => (
    <div className={"aic-row ed" + (many ? " many" : "") + (d.on ? "" : " off")} key={d.key}>
      <div className="aic-eh">
        {many && check(d, i)}
        <input
          ref={i === (open ?? -1) ? titleRef : undefined}
          className="aic-ti"
          value={d.title}
          maxLength={500}
          placeholder="할 일 이름"
          aria-label="할 일 이름"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => edit(i, { title: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || composing(e) || e.ctrlKey || e.metaKey) return;
            e.preventDefault();
            add();
          }}
        />
        {canStar && (
          <button type="button" className={"st" + (d.important ? " on" : "")} aria-pressed={d.important} aria-label="중요" data-tip="중요" onClick={() => edit(i, { important: !d.important })}>
            <StarIcon filled={d.important} size={18} />
          </button>
        )}
        {many && <button type="button" className="aic-up" aria-label="접기" data-tip="접기" onClick={() => { closePick(); setOpen(null); }}><UpIcon /></button>}
      </div>
      <div className="aic-chips">
        {dateChip(d, i)}
        {repeatChip(d, i)}
        {categoryChips(d, i)}
        {foldChips(d, i)}
      </div>
      {more(d, i)}
    </div>
  );
  const meta = (d) => {
    const cats = d.categoryIds.map((id) => byId[id]).filter(Boolean);
    const n = d.subtasks.filter((s) => s.trim()).length;
    const repeat = d.due === null ? null : normalRepeat(d.repeat);
    return (
      <>
        {d.due !== null ? <span><CalendarIcon size={12} />{aiDateText(d.due, d.start, tf, df, now)}</span> : <span className="mut">날짜 없음</span>}
        {repeat && <span><RepeatIcon size={12} />{repeatName(repeat, d.due)}</span>}
        {cats.map((c) => (
          <span key={c.id}>
            {c.secret ? <span className="sh" style={{ color: categoryColor(c) }}><ShieldIcon size={11} /></span> : <span className="dot" style={{ background: categoryColor(c) }} />}
            {c.title}
          </span>
        ))}
        {n > 0 && <span><SubtaskIcon size={12} />하위 {n}</span>}
        {d.memo.trim() && <span><MemoIcon size={12} />메모</span>}
        {canStar && d.important && <span className="imp"><StarIcon filled size={12} />중요</span>}
      </>
    );
  };
  // A collapsed row: its checkbox and, beside it, the button that opens its editor (the text and
  // the pencil). A press anywhere else on the row opens it too.
  const openRow = (i) => { closePick(); setOpen(i); };
  const collapsed = (d, i) => (
    <div className={"aic-row" + (d.on ? "" : " off")} key={d.key}
      onClick={(e) => { if (!e.target.closest?.(".pk-cbx, .aic-open")) openRow(i); }}>
      {check(d, i)}
      <button type="button" className="aic-open" aria-label={`고치기: ${d.title}`} onClick={() => openRow(i)}>
        <span className="aic-tx"><span className="aic-t">{d.title || "할 일 이름"}</span><span className="aic-meta">{meta(d)}</span></span>
        <span className="aic-pen" aria-hidden="true"><PencilIcon /></span>
      </button>
    </div>
  );

  const target = pick ? list[pick.index] : null;
  const pickerProps = pick && { anchor: pick.el, placement: "bottom-start", gap: 6, ignoreOutside: [pick.el], returnFocus: pick.el };
  const photoText = attachPhotos
    ? many ? `사진 ${photos.length}장도 첫 할 일에 붙여요` : `사진 ${photos.length}장도 할 일에 붙여요`
    : `사진 ${photos.length}장은 읽기만 하고 붙이지 않아요`;

  return createPortal(
    <div
      ref={wrapRef}
      className="main-scope no-auto-hover aic-scrim"
      data-blocks-search=""
      {...stopEvents({ onMouseDown: (e) => {
        if (e.target !== e.currentTarget) return;
        // A picker open: this press closes it (the picker sees it as outside), not the window.
        if (pickRef.current || openPopupCount() > 1) return;
        onCancel?.();
      } })}
    >
      <div
        ref={boxRef}
        className={"tp-pop aic" + (many ? "" : " aic-one")}
        role="dialog"
        aria-modal="true"
        aria-label={many ? `할 일 ${list.length}개를 찾았어요` : "이렇게 추가할까요?"}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (isCtrlEnter(e)) { e.preventDefault(); add(); return; }
          trapTab(e, boxRef.current);
        }}
      >
        <div className="aic-h">
          <span className="ic"><SparkIcon size={16} /></span>
          <b>{many ? `할 일 ${list.length}개를 찾았어요` : "이렇게 추가할까요?"}</b>
          <span className="aic-src">{source}</span>
          <button type="button" className="aic-x" aria-label="닫기" data-tip="취소 · Esc" onClick={() => onCancel?.()}><CloseIcon size={16} /></button>
        </div>
        <div className="aic-list">
          {list.map((d, i) => (!many || open === i ? editor(d, i) : collapsed(d, i)))}
        </div>
        {photos.length > 0 && (
          <div className="aic-phl">
            {photos.slice(0, 3).map((id) => <Thumb key={id} id={id} />)}
            <span>{photoText}</span>
            <button type="button" className="lnk" onClick={() => {
              if (onPhotoSettings) onPhotoSettings();
              else { onCancel?.(); openSettingsPage("PHOTO"); }
            }}>설정 &gt; 사진</button>
          </div>
        )}
        <div className="aic-f">
          <button type="button" className="aic-never" role="checkbox" aria-checked={never} onClick={() => setNever((v) => !v)}>
            <span className={"pk-cbx" + (never ? " on" : "")}><CheckIcon /></span>다시 보지 않기
          </button>
          <span className="sp" />
          <button type="button" className="dp-btn" onClick={() => onCancel?.()}>취소</button>
          <button type="button" className="dp-btn pri" disabled={!canAdd} aria-keyshortcuts="Control+Enter" onClick={add}>
            {many ? `${picked}개 추가` : "추가"}<kbd>Ctrl Enter</kbd>
          </button>
        </div>
      </div>
      {pick?.kind === "date" && target && (
        <DatePicker
          {...pickerProps}
          value={target.due}
          start={target.start}
          timeFormat={tf}
          onChange={(ms, from) => { edit(pick.index, (x) => ({ due: ms, start: from ?? null, repeat: ms === null ? null : x.repeat })); closePick(); }}
          onCancel={closePick}
        />
      )}
      {pick?.kind === "repeat" && target && (
        <RepeatPicker
          {...pickerProps}
          value={target.due === null ? null : normalRepeat(target.repeat)}
          base={target.due}
          timeFormat={tf}
          // A repeat needs a due: without a date, today's end of day becomes it.
          onSelect={(period) => edit(pick.index, (x) => ({ repeat: period, due: period && dueMs(x.due) === null ? endOfDay(Date.now()) : x.due }))}
          onClose={closePick}
        />
      )}
      {pick?.kind === "cat" && target && (
        <CategoryPicker
          {...pickerProps}
          categories={categories}
          selectedIds={target.categoryIds}
          onToggle={(id) => edit(pick.index, (x) => ({ categoryIds: x.categoryIds.includes(id) ? x.categoryIds.filter((c) => c !== id) : [...x.categoryIds, id] }))}
          onCreate={onCreateCategory}
          onClose={closePick}
        />
      )}
    </div>,
    document.body
  );
}
