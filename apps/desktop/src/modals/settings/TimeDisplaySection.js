import { useId, useState } from "react";
import { IoRepeat, IoStar, IoStarOutline } from "react-icons/io5";
import useClock from "hooks/UseClock";
import { dateExamples, rangeExamples } from "utils/dateFormat";
import { periodLeft, periodText } from "utils/periodDisplay";
import { formatTaskTimes, timeDisplayExamples, timeDisplayOptions } from "utils/timeDisplay";
import { Toggle } from "./SettingsUI";
import "./TimeDisplaySection.scss";

const DUE_CHOICES = [
  { value: "group", label: "묶음 맞춤", tag: "새 기본값" },
  { value: "simple", label: "간단히" },
  { value: "auto", label: "자동" },
  { value: "exact", label: "정확히" },
  { value: "full", label: "자세히" },
];
const REMAIN_CHOICES = [
  { value: "simple", label: "간단히" },
  { value: "normal", label: "보통" },
  { value: "detailed", label: "자세히" },
  { value: "all", label: "모두" },
];
// Numeric dates (#111) and 년 월 일 (#113).
const SEP_CHOICES = [{ value: ".", label: "점" }, { value: "/", label: "빗금" }, { value: "ymd", label: "년 월 일" }];
const DIGIT_CHOICES = [{ value: 2, label: "두 자리" }, { value: 4, label: "네 자리" }];

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

// Synthetic tasks for the preview, due relative to when the page opened.
function previewTasks(base) {
  return [
    { id: "report", title: "주간 보고서 제출", due: base - (3 * HOUR + 40 * MINUTE + 2 * SECOND),
      category: { title: "업무", color: "#6294ff" } },
    { id: "review", title: "분기 회고 자료 정리", due: base + 2 * HOUR + 59 * MINUTE + 55 * SECOND,
      category: { title: "업무", color: "#6294ff" }, important: true, subtasks: "2/3" },
    { id: "workout", title: "운동 30분", due: base + DAY + 4 * HOUR + 12 * MINUTE + 8 * SECOND,
      category: { title: "생활", color: "#44c98b" }, repeat: "매일" },
    // A period over a new year shows the date setting (#111).
    { id: "trip", title: "겨울 가족 여행", start: new Date(new Date(base).getFullYear() + 1, 11, 30).getTime(),
      due: new Date(new Date(base).getFullYear() + 2, 0, 2, 23, 59, 59).getTime(), category: { title: "생활", color: "#44c98b" } },
  ];
}

// A list row reduced to what the setting changes: the right column, due on top and the
// remaining time below; a period as the list writes it.
const PreviewRow = ({ task, options }) => {
  const period = task.start ? { dueDate: task.due, startOffset: task.due - task.start } : null;
  // useClock needs primitive results, so each part is read on its own.
  const due = useClock((now) => (period ? periodText(period, options.timeFormat, now, options) : formatTaskTimes(task.due, now, options).due));
  const remain = useClock((now) => (period
    ? (options.showRemain ? periodLeft(period, now, options.remainFormat)?.text ?? null : null)
    : formatTaskTimes(task.due, now, options).remain));
  const overdue = useClock((now) => task.due < now);
  return (
    <div className="time-preview__row">
      <span className="time-preview__check" />
      <div className="time-preview__text">
        <div className="time-preview__title">{task.title}</div>
        <div className="time-preview__meta">
          <span><i className="time-preview__dot" style={{ background: task.category.color }} />{task.category.title}</span>
          {task.repeat && <span><IoRepeat />{task.repeat}</span>}
          {task.subtasks && <span>{task.subtasks}</span>}
        </div>
      </div>
      <div className="time-preview__times">
        <span className={"time-preview__due" + (overdue ? " overdue" : "")}>{due}</span>
        {remain && <span className={"time-preview__remain" + (overdue ? " overdue" : "")}>{remain}</span>}
      </div>
      <span className={"time-preview__star" + (task.important ? " on" : "")}>
        {task.important ? <IoStar /> : <IoStarOutline />}
      </span>
    </div>
  );
};

const ChoiceGroup = ({ label, choices, current, examples, onPick }) => {
  const id = useId();
  return (
    <div className="time-display__choices" role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <button key={choice.value} type="button" role="radio" aria-checked={current === choice.value}
          aria-label={choice.label} aria-describedby={`${id}-${choice.value}`}
          className={"time-display__choice" + (current === choice.value ? " time-display__choice--on" : "")}
          onClick={() => onPick(choice.value)}>
          <span className="time-display__radio" aria-hidden="true" />
          <span className="time-display__name">
            {choice.label}
            {choice.tag && <em className="time-display__tag">{choice.tag}</em>}
          </span>
          <span className="time-display__examples" id={`${id}-${choice.value}`}>
            {examples(choice.value)}
          </span>
        </button>
      ))}
    </div>
  );
};

// 기간 (#113, only under 년 월 일): 줄여 쓰기 leaves out of a period's end the year and month it
// shares with its start, with examples under it.
const PeriodRow = ({ options, today, set }) => (
  <div className="time-display__period">
    <div className="time-display__label time-display__label--switch">
      기간<span className="time-display__note">끝 날짜에서 시작과 같은 해 · 달을 빼요</span>
      <span className="time-display__switch">
        <Toggle label="기간 줄여 쓰기" checked={options.dateCompact} onChange={(value) => set({ dateCompact: value })} />
        <span aria-hidden="true">줄여 쓰기</span>
      </span>
    </div>
    <div className="time-display__hint">{rangeExamples(options, today)}</div>
  </div>
);

// 설정 > 일반 > 시간 표시 (#101, #102): how the task list's right column words the due and the
// remaining time, and whether the remaining time shows (also in the list's view menu); the look of
// dates (#111: separator, year digits, zero padding; #113: 년 월 일 and its 기간 줄여 쓰기, no padding).
const TimeDisplaySection = ({ prefs, set }) => {
  const options = timeDisplayOptions(prefs);
  const { showRemain, remainFormat, dueFormat, timeFormat, dateSep, yearDigits, datePad } = options;
  const ymd = dateSep === "ymd";
  const [preview] = useState(() => previewTasks(Date.now()));
  // Examples depend only on today's date.
  const today = useClock((now) => new Date(now).setHours(0, 0, 0, 0));

  return (
    <div className="time-display">
      <div className="settings-row__text">
        <div className="settings-row__label">시간 표시</div>
        <div className="settings-row__desc">할 일 목록 오른쪽 칸 위에는 기한, 아래에는 남은 시간을 연하게 보여 줘요. 숫자로 쓰는 날짜의 모양도 여기서 정해요.</div>
      </div>
      <div className="time-display__label">미리 보기</div>
      <div className="time-display__preview time-preview" aria-hidden="true">
        {preview.map((task) => <PreviewRow key={task.id} task={task} options={options} />)}
      </div>
      <div className="time-display__label">기한</div>
      <ChoiceGroup label="기한 표시 방식" choices={DUE_CHOICES} current={dueFormat}
        examples={(value) => timeDisplayExamples("due", value, today, timeFormat, options)} onPick={(value) => set({ dueFormat: value })} />
      <div className="time-display__label time-display__label--switch">
        남은 시간
        <span className="time-display__switch">
          <Toggle label="남은 시간 보이기" checked={showRemain} onChange={(value) => set({ showRemain: value })} />
          <span aria-hidden="true">보이기</span>
        </span>
      </div>
      <ChoiceGroup label="남은 시간 표시 방식" choices={REMAIN_CHOICES} current={remainFormat}
        examples={(value) => timeDisplayExamples("remain", value, today)} onPick={(value) => set({ remainFormat: value })} />
      <div className="time-display__label">날짜 구분 기호</div>
      <ChoiceGroup label="날짜 구분 기호" choices={SEP_CHOICES} current={dateSep}
        examples={(value) => dateExamples(options, today, { dateSep: value })} onPick={(value) => set({ dateSep: value })} />
      {ymd && <PeriodRow options={options} today={today} set={set} />}
      <div className="time-display__label">
        연도 자릿수<span className="time-display__note">올해가 아닌 날짜에만 붙어요</span>
      </div>
      <ChoiceGroup label="연도 자릿수" choices={DIGIT_CHOICES} current={yearDigits}
        examples={(value) => dateExamples(options, today, { yearDigits: value })} onPick={(value) => set({ yearDigits: value })} />
      <div className={"time-display__label time-display__label--switch" + (ymd ? " time-display__label--off" : "")}>
        한 자리 수 앞에 0
        {ymd && <span className="time-display__note">년 월 일에는 쓰지 않아요</span>}
        <span className="time-display__switch">
          <Toggle label="한 자리 수 앞에 0 채우기" checked={datePad} disabled={ymd} onChange={(value) => set({ datePad: value })} />
          <span aria-hidden="true">채우기</span>
        </span>
      </div>
      <div className="time-display__hint">{dateExamples(options, today)}</div>
    </div>
  );
};

export default TimeDisplaySection;
