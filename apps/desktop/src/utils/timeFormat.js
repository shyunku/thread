import { useMemo } from "react";
import { useDispatch, useSelector } from "react-redux";
import { prefsSelector, setPrefs } from "store/prefsSlice";
import { dateFormatOptions } from "./dateFormat";

// Converts a 12-hour moment pattern ("a h:mm", "A h시") to 24-hour when requested.
export function withTimeFormat(pattern, timeFormat) {
  if (timeFormat !== "24") return pattern;
  return pattern.replace(/[aA] h:/g, "HH:").replace(/[aA] h/g, "H");
}

// 설정 > 일반 > 시각 형식 ("12" | "24").
export function useTimeFormat() {
  return useSelector(prefsSelector).timeFormat === "24" ? "24" : "12";
}

// The date picker's own 12h / 24h (#113): [the one its toggle chose ("12" | "24") or null, set].
// Choosing it there keeps it for the picker only; 시각 형식 stays as it is.
export function usePickerTimeFormat() {
  const value = useSelector(prefsSelector).pickerTimeFormat;
  const dispatch = useDispatch();
  return [value === "12" || value === "24" ? value : null, (next) => dispatch(setPrefs({ pickerTimeFormat: next }))];
}

// 설정 > 일반 > 주 시작 요일 (0 = Sunday, 1 = Monday).
export function useWeekStart() {
  return useSelector(prefsSelector).weekStart === 1 ? 1 : 0;
}

// 설정 > 일반 > 시간 표시's dates (#111, #113): { dateSep, yearDigits, datePad, dateCompact }.
export function useDateFormat() {
  const { dateSep, yearDigits, datePad, dateCompact } = useSelector(prefsSelector);
  return useMemo(() => dateFormatOptions({ dateSep, yearDigits, datePad, dateCompact }), [dateSep, yearDigits, datePad, dateCompact]);
}
