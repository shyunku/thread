// Text helpers for the Publish screen. Dates are shown in the browser's time zone.
const pad = (value) => String(value).padStart(2, "0");

export function formatSize(bytes) {
  const units = ["B", "kB", "MB", "GB"];
  let index = 0;
  let value = bytes;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${index ? value.toFixed(1) : value} ${units[index]}`;
}

export function formatDate(time) {
  const date = new Date(time);
  if (time == null || Number.isNaN(date.getTime())) return "?";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatDateTime(time) {
  const date = new Date(time);
  if (time == null || Number.isNaN(date.getTime())) return "?";
  return `${formatDate(time)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const DAY = 24 * 60 * 60 * 1000;
export const daysUntil = (time, now) => Math.round((Date.parse(time) - now) / DAY);

// Korean particles after a number or version ("v32를", "2.8.0을"), by how its last digit is read.
const lastDigit = (value) => Number(String(value).match(/(\d)\D*$/)?.[1] ?? 0);
const endsInVowel = (value) => [2, 4, 5, 9].includes(lastDigit(value));
export const eul = (value) => (endsInVowel(value) ? "를" : "을");
export const eun = (value) => (endsInVowel(value) ? "는" : "은");
export const gwa = (value) => (endsInVowel(value) ? "와" : "과");
export const ro = (value) => (endsInVowel(value) || [1, 7, 8].includes(lastDigit(value)) ? "로" : "으로");
