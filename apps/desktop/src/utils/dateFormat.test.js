import { dateExamples, dateFormatOptions, isOtherYear, longDate, numericDate, rangeEndDate, rangeExamples, rangeHasYear, shortDate, shortRange, shortRangeText } from "./dateFormat";

const NOW = new Date(2026, 10, 16, 13, 20).getTime();
const d = (y, m, day) => new Date(y, m - 1, day, 12).getTime();

test("options fall back to 28.03.01: dot, two digits, zero padding; 년 월 일 periods shortened", () => {
  expect(dateFormatOptions()).toEqual({ dateSep: ".", yearDigits: 2, datePad: true, dateCompact: true });
  expect(dateFormatOptions({ dateSep: "-", yearDigits: 3, datePad: "no", dateCompact: 0 })).toEqual({ dateSep: ".", yearDigits: 2, datePad: true, dateCompact: true });
  expect(dateFormatOptions({ dateSep: "/", yearDigits: 4, datePad: false })).toEqual({ dateSep: "/", yearDigits: 4, datePad: false, dateCompact: true });
  expect(dateFormatOptions({ dateSep: "ymd", dateCompact: false })).toMatchObject({ dateSep: "ymd", dateCompact: false });
});

test("년 월 일 (#113): two or four digits, never padded", () => {
  const ymd = { dateSep: "ymd" };
  expect(numericDate(d(2028, 3, 1), true, ymd)).toBe("28년 3월 1일");
  expect(numericDate(d(2028, 3, 1), true, { ...ymd, yearDigits: 4 })).toBe("2028년 3월 1일");
  expect(numericDate(d(2028, 3, 1), true, { ...ymd, datePad: true })).toBe("28년 3월 1일");
  expect(numericDate(d(2005, 3, 1), true, ymd)).toBe("05년 3월 1일");
  expect(numericDate(d(2028, 11, 18), false, ymd)).toBe("11월 18일");
  expect(shortDate(d(2026, 3, 1), NOW, ymd)).toBe("3월 1일");
  expect(shortDate(d(2027, 3, 1), NOW, ymd)).toBe("27년 3월 1일");
  expect(shortDate(d(2027, 3, 1), NOW, { ...ymd, yearDigits: 4 })).toBe("2027년 3월 1일");
});

test("년 월 일 periods (#113): the end leaves out the shared year and month unless 줄여 쓰기 is off", () => {
  const ymd = { dateSep: "ymd" }, full = { ...ymd, dateCompact: false };
  // This year.
  expect(shortRangeText(d(2026, 12, 7), d(2026, 12, 9), NOW, ymd)).toBe("12월 7일 ~ 9일");
  expect(shortRangeText(d(2026, 11, 30), d(2026, 12, 3), NOW, ymd)).toBe("11월 30일 ~ 12월 3일");
  expect(shortRangeText(d(2026, 12, 7), d(2026, 12, 9), NOW, full)).toBe("12월 7일 ~ 12월 9일");
  // Another year: the year on the start; the end shortened when it is the same year.
  expect(shortRangeText(d(2028, 3, 1), d(2028, 3, 3), NOW, ymd)).toBe("28년 3월 1일 ~ 3일");
  expect(shortRangeText(d(2028, 3, 30), d(2028, 4, 2), NOW, { ...ymd, yearDigits: 4 })).toBe("2028년 3월 30일 ~ 4월 2일");
  expect(shortRangeText(d(2028, 3, 1), d(2028, 3, 3), NOW, full)).toBe("28년 3월 1일 ~ 28년 3월 3일");
  // Over a new year: both in full with their years (#111), also with 줄여 쓰기.
  expect(shortRangeText(d(2026, 12, 28), d(2027, 1, 8), NOW, ymd)).toBe("26년 12월 28일 ~ 27년 1월 8일");
  expect(shortRange(d(2026, 11, 2), d(2027, 2, 28), NOW, full)).toEqual(["26년 11월 2일", "27년 2월 28일"]);
  // Dots and slashes are never shortened.
  expect(shortRangeText(d(2026, 12, 7), d(2026, 12, 9), NOW, { dateCompact: true })).toBe("12.07 ~ 12.09");
  expect(rangeEndDate(d(2026, 12, 7), d(2026, 12, 9), false, { dateSep: "/" })).toBe("12/09");
  expect(rangeEndDate(d(2026, 12, 7), d(2026, 12, 9), false, ymd)).toBe("9일");
});

test("separator, digits and padding", () => {
  expect(numericDate(d(2028, 3, 1), true)).toBe("28.03.01");
  expect(numericDate(d(2028, 3, 1), true, { dateSep: "/" })).toBe("28/03/01");
  expect(numericDate(d(2028, 3, 1), true, { yearDigits: 4 })).toBe("2028.03.01");
  expect(numericDate(d(2028, 3, 1), true, { datePad: false })).toBe("28.3.1");
  expect(numericDate(d(2028, 3, 1), true, { dateSep: "/", yearDigits: 4, datePad: false })).toBe("2028/3/1");
  expect(numericDate(d(2005, 3, 1), true, { datePad: false })).toBe("05.3.1");
  expect(numericDate(d(2028, 11, 18), false)).toBe("11.18");
  expect(numericDate(d(2028, 11, 18), false, { datePad: false, dateSep: "/" })).toBe("11/18");
});

test("this year has no year, another year has it", () => {
  expect(isOtherYear(d(2026, 1, 1), NOW)).toBe(false);
  expect(isOtherYear(d(2027, 1, 1), NOW)).toBe(true);
  expect(shortDate(d(2026, 11, 18), NOW)).toBe("11.18");
  expect(shortDate(d(2025, 12, 31), NOW)).toBe("25.12.31");
  expect(shortDate(d(2031, 7, 15), NOW, { yearDigits: 4 })).toBe("2031.07.15");
  expect(longDate(d(2026, 3, 1), NOW)).toBe("3월 1일");
  expect(longDate(d(2028, 3, 1), NOW)).toBe("2028년 3월 1일");
});

test("a period: the year on both ends when either is not this year", () => {
  expect(rangeHasYear(d(2026, 12, 3), d(2026, 12, 7), NOW)).toBe(false);
  expect(shortRange(d(2026, 12, 3), d(2026, 12, 7), NOW)).toEqual(["12.03", "12.07"]);
  expect(shortRangeText(d(2026, 11, 2), d(2027, 2, 28), NOW)).toBe("26.11.02 ~ 27.02.28");
  expect(shortRangeText(d(2025, 12, 30), d(2026, 1, 2), NOW)).toBe("25.12.30 ~ 26.01.02");
  expect(shortRangeText(d(2028, 3, 1), d(2028, 3, 5), NOW, { yearDigits: 4 })).toBe("2028.03.01 ~ 2028.03.05");
});

test("settings examples, as they would be with a change", () => {
  expect(dateExamples({}, NOW, { dateSep: "ymd" })).toBe("11월 18일 · 28년 3월 1일 · 26년 11월 2일 ~ 27년 2월 28일");
  expect(dateExamples({ dateSep: "ymd" }, NOW, { yearDigits: 4 })).toBe("11월 18일 · 2028년 3월 1일 · 2026년 11월 2일 ~ 2027년 2월 28일");
  // 기간 줄여 쓰기 (#113): inside a month, over two months, in another year.
  expect(rangeExamples({ dateSep: "ymd" }, NOW)).toBe("12월 7일 ~ 9일 · 11월 30일 ~ 12월 3일 · 28년 3월 1일 ~ 3일");
  expect(rangeExamples({ dateSep: "ymd", dateCompact: false }, NOW)).toBe("12월 7일 ~ 12월 9일 · 11월 30일 ~ 12월 3일 · 28년 3월 1일 ~ 28년 3월 3일");
  expect(dateExamples({}, NOW)).toBe("11.18 · 28.03.01 · 26.11.02 ~ 27.02.28");
  expect(dateExamples({}, NOW, { dateSep: "/" })).toBe("11/18 · 28/03/01 · 26/11/02 ~ 27/02/28");
  expect(dateExamples({ dateSep: "/" }, NOW, { yearDigits: 4 })).toBe("11/18 · 2028/03/01 · 2026/11/02 ~ 2027/02/28");
  expect(dateExamples({}, NOW, { datePad: false })).toBe("11.18 · 28.3.1 · 26.11.2 ~ 27.2.28");
});
