// Development-only #/__app-preview: the main window filled with synthetic tasks,
// used for website screenshots. No account, keys, files or main process involved.
import { useEffect, useMemo, useState } from "react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import TopBar from "../components/TopBar";
import { TooltipLayer } from "../components/Tooltip";
import HomeLayout from "../layouts/Home.layout";
import Home from "../pages/Home";
import { fromSyncV2View } from "../utils/syncV2View";
import Prompt from "../molecules/Prompt";
import Toast from "../molecules/Toast";
import UndoNotice from "../components/UndoNotice";
import { openSettingsPage } from "../components/photo/photoStore";
import ModalRouter from "../routers/ModalRouter";
import { installPhotoPreviewIpc, photoPreviewView } from "./photoPreview";
import { installAiPreviewIpc } from "./aiPreview";
import { agentPreviewView, agentSceneSettings, installAgentPreviewIpc, playAgentScene } from "./agentPreview";
import ApplicationGate from "../components/ApplicationGate";

const DAY = 86400000;

function at(days, hour, minute = 0) {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date.getTime() + days * DAY;
}

const inHours = (hours) => Date.now() + hours * 3600000;
// A day's start (00:00) and end (23:59:59), `days` from today.
const dayStartAt = (days) => at(days, 0);
const dayEndAt = (days) => at(days, 23, 59) + 59000;

// Filler tasks for count=<n> (#101 tick cost): due times spread from ~1 day ago to ~12 days ahead.
function fillerTasks(count) {
  const cats = ["work", "study", "life"];
  return Array.from({ length: Math.max(0, count) }, (_, i) => ({
    tid: `f${i}`, title: `샘플 할 일 ${i + 1}`, due: Date.now() + (((i * 7919) % 20000) - 2000) * 61000 + (i % 60) * 1000,
    cats: i % 4 === 3 ? [] : [cats[i % 3]], important: i % 7 === 0, repeat: i % 11 === 0 ? "day" : undefined,
  }));
}

// long=1 adds a long title and a long category name (ellipsis checks);
// count=<n> fills the list up to n tasks. The secret category "일기" (#102) is always there;
// its tasks stay out of the counts and lists until it is unlocked.
// empty=1 keeps only the done tasks (the list's empty state).
// notime=1 adds a task due today without a chosen time (23:59, "하루 끝").
function previewView(long = false, count = 0, empty = false, noTime = false, period = false, dates = false, timeline = false, photos = false, agent = null) {
  if (agent) return previewRows(agentPreviewView(agent));
  if (photos) return previewRows(photoPreviewView());
  if (timeline) return previewRows(timelinePreviewView());
  if (dates) return previewRows(datesPreviewView());
  if (period) return previewRows(periodPreviewView());
  const categories = [
    { cid: "work", title: "업무", color: "#6294ff", secret: false, locked: false, created_at: at(-30, 9) + 60000 },
    { cid: "study", title: "공부", color: "#b58cff", secret: false, locked: false, created_at: at(-30, 9) + 120000 },
    { cid: "life", title: "생활", color: "#44c98b", secret: false, locked: false, created_at: at(-30, 9) + 180000 },
    ...(long ? [{ cid: "exam", title: "자격증 및 어학 시험 준비 (2026 하반기)", color: "#f0838b", secret: false, locked: false, created_at: at(-30, 9) + 240000 }] : []),
    { cid: "diary", title: "일기", color: "#e57ad6", secret: true, locked: true, created_at: at(-30, 9) + 300000 },
  ];
  const tasks = [
    { tid: "t1", title: "분기 회고 자료 정리", due: inHours(3), cats: ["work"], memo: "지난 분기 지표와 다음 목표 3가지", important: true },
    { tid: "t2", title: "디자인 리뷰 피드백 반영", due: at(1, 11), cats: ["work"], important: true },
    { tid: "t9", title: "여행 숙소 알아보기", due: at(1, 20), cats: [] },
    ...(long ? [
      { tid: "t10", title: "다음 주 월요일 회의 전까지 분기별 마케팅 성과 보고서 초안 작성해서 팀에 공유하기", due: at(3, 18), cats: ["work"] },
      { tid: "t11", title: "토익 단어 50개", due: at(3, 21), cats: ["exam"], repeat: "day" },
    ] : []),
    { tid: "t3", title: "운동 30분", due: inHours(5), cats: ["life"], repeat: "day" },
    { tid: "t4", title: "알고리즘 문제 2개 풀기", due: at(2, 22), cats: ["study"] },
    { tid: "t5", title: "영어 회화 스터디 준비", due: at(4, 19), cats: ["study"] },
    { tid: "t6", title: "주간 장보기", due: at(5, 15), cats: ["life"] },
    { tid: "t7", title: "릴리스 노트 작성", due: at(-1, 18), cats: ["work"], done: true },
    { tid: "t8", title: "치과 예약", due: at(9, 10), cats: ["life"], important: true },
    { tid: "t12", title: "주간 보고서 제출", due: at(-1, 18), cats: ["work"] },
    { tid: "t13", title: "책장 정리", due: null, cats: [] },
    ...(noTime ? [{ tid: "t14", title: "독서 30분", due: at(0, 23, 59), cats: ["life"] }] : []),
    { tid: "s1", title: "병원 검사 결과 정리", due: at(1, 10), cats: ["diary"] },
    { tid: "s2", title: "오늘 일기 쓰기", due: at(0, 23), cats: ["diary"], repeat: "day" },
    { tid: "s3", title: "한 주 리뷰 일기", due: at(2, 22), cats: ["diary"] },
  ];
  tasks.push(...fillerTasks(count - tasks.length));
  if (empty) tasks.splice(0, tasks.length, ...tasks.filter((task) => task.done));
  return previewRows({ categories, tasks, subtasks: [
      { sid: "s1", tid: "t1", title: "매출 지표 정리", done: true, done_at: at(0, 10), due_date: null, created_at: at(-2, 9) },
      { sid: "s2", tid: "t1", title: "팀 피드백 요약", done: true, done_at: at(0, 11), due_date: null, created_at: at(-2, 9) },
      { sid: "s3", tid: "t1", title: "다음 분기 목표 초안", done: false, done_at: null, due_date: at(1, 18), created_at: at(-2, 9) },
      { sid: "s4", tid: "t2", title: "온보딩 화면 문구", done: false, done_at: null, due_date: null, created_at: at(-1, 9) },
      { sid: "s5", tid: "t2", title: "아이콘 크기 통일", done: false, done_at: null, due_date: null, created_at: at(-1, 9) },
    ].filter((subtask) => tasks.some((task) => task.tid === subtask.tid)) });
}

// The stored rows of the preview's tasks (a period's start as start_offset, #109).
function previewRows({ categories, tasks, subtasks }) {
  return {
    categories,
    tasks: tasks.map((task, index) => ({
      tid: task.tid, title: task.title, memo: task.memo || "", due_date: task.due || 0,
      done: !!task.done, done_at: task.done ? task.doneAt ?? at(-1, 17) : null,
      repeat_period: task.repeat || null, repeat_start_at: task.repeat ? task.due : null,
      created_at: at(-7, 9), updated_at: at(0, 10) + 12 * 60000, next: tasks[index + 1]?.tid || null, important: !!task.important,
      start_offset: task.start && task.due ? task.due - task.start : 0, alert_start: task.alertStart ?? null, alert_end: task.alertEnd ?? null,
      ...(task.photos ? { photos: task.photos } : {}),
    })),
    subtasks,
    relations: tasks.flatMap((task) => task.cats.map((cid) => ({ tid: task.tid, cid }))),
  };
}

// period=1 (#109): the tasks of docs/designs/pc-2.6.0-period-mock.html around today (the mock's
// today is 11/10 13:20): periods before, during and after today, a repeating one, a done one, and
// one with its end alert turned off. For the two-row timeline (#110): a period going on into the
// second row and a crowded day three days on, whose cell scrolls.
function periodPreviewView() {
  const categories = [
    { cid: "work", title: "업무", color: "#4fc3d9" },
    { cid: "home", title: "개인", color: "#44c98b" },
    { cid: "study", title: "공부", color: "#f2c14e" },
    { cid: "diary", title: "일기", color: "#b58cff", secret: true, locked: true },
    { cid: "gym", title: "운동", color: "#ff9f5a" },
  ].map((c, i) => ({ secret: false, locked: false, ...c, created_at: at(-30, 9) + (i + 1) * 60000 }));
  const tasks = [
    { tid: "t1", title: "치과 예약 전화하기", due: at(-1, 18), cats: ["home"] },
    { tid: "p7", title: "전시회 부스 철수", start: dayStartAt(-5), due: at(-1, 12), cats: ["work"] },
    { tid: "p3", title: "팀 워크숍", start: at(0, 14), due: at(0, 17), cats: ["work"] },
    { tid: "t2", title: "장보기 · 우유, 달걀", due: at(0, 20), cats: ["home"] },
    { tid: "t3", title: "영어 단어 30개", due: at(0, 22), cats: ["study"], repeat: "day" },
    { tid: "p1", title: "신제품 발표 자료", start: dayStartAt(-1), due: dayEndAt(2), cats: ["work"], important: true, memo: "목요일 오후 리뷰 전에 초안 공유.\n데모 영상은 2분 안으로." },
    { tid: "p5", title: "주간 스프린트", start: at(-1, 9), due: at(3, 18), cats: ["work"], repeat: "week", alertEnd: "off" },
    { tid: "t4", title: "세금 납부", due: dayEndAt(3), cats: ["home"] },
    { tid: "t5", title: "도서관 책 반납", due: at(7, 18), cats: ["study"] },
    { tid: "p2", title: "이사 준비", start: dayStartAt(-15), due: dayEndAt(10), cats: ["home"], memo: "짐 목록은 메모 앱에." },
    { tid: "p4", title: "제주 여행", start: dayStartAt(9), due: dayEndAt(12), cats: ["home"], important: true },
    { tid: "t8", title: "대청소", due: at(11, 15), cats: ["home"] },
    { tid: "p8", title: "학회 참석", start: dayStartAt(1), due: dayEndAt(4), cats: ["study"] },
    { tid: "d1", title: "주간 회의", due: at(3, 9, 30), cats: ["work"] },
    { tid: "d2", title: "보고서 초안 공유", due: at(3, 10, 30), cats: ["work"], important: true },
    { tid: "d3", title: "고객사 메일 회신", due: at(3, 11), cats: ["work"] },
    { tid: "d4", title: "점심 약속 · 민지", due: at(3, 12, 30), cats: ["home"] },
    { tid: "d5", title: "디자인 리뷰", start: at(3, 14), due: at(3, 15), cats: ["work"] },
    { tid: "d6", title: "예산안 검토", due: at(3, 16), cats: ["work"] },
    { tid: "d7", title: "1:1 미팅", due: at(3, 17), cats: ["work"] },
    { tid: "d8", title: "헬스 PT", due: at(3, 19), cats: ["gym"] },
    { tid: "d9", title: "독서 30분", due: at(3, 21), cats: ["study"] },
    { tid: "d10", title: "택배 반품 접수", due: dayEndAt(3), cats: ["home"] },
    { tid: "t6", title: "헬스장 3개월 등록", due: at(17, 19), cats: ["gym"] },
    { tid: "n1", title: "읽을 책 목록 정리", due: null, cats: ["study"] },
    { tid: "n2", title: "겨울옷 꺼내기", due: null, cats: ["home"] },
    { tid: "p6", title: "분기 보고서 작성", start: dayStartAt(-7), due: at(-4, 18), cats: ["work"], done: true, doneAt: at(-4, 16) },
    { tid: "t7", title: "은행 서류 제출", due: at(-5, 18), cats: ["work"], done: true, doneAt: at(-5, 11) },
  ];
  const subtasks = [["시장 자료 모으기", true], ["초안 쓰기", true], ["디자인 검토 받기", false], ["리허설", false], ["최종본 공유", false]]
    .map(([title, done], i) => ({ sid: `ps${i}`, tid: "p1", title, done, done_at: done ? at(-1, 10 + i) : null, due_date: null, created_at: at(-2, 9) + i * 1000 }));
  return { categories, tasks, subtasks };
}

// dates=1 (#111): the tasks of docs/designs/pc-2.6.2-feedback-mock.html around today (the mock's
// today is Mon 11/16 13:20): one-day periods today, tomorrow, this week and later, periods over
// several days, dates in other years and a period over a new year. Plus a period that starts at
// 0:00 (stored 00:00:00.001) three days on.
function datesPreviewView() {
  const y = new Date().getFullYear();
  const on = (yearOffset, month, day, hour = 0, minute = 0) => new Date(y + yearOffset, month - 1, day, hour, minute).getTime();
  const endOn = (yearOffset, month, day) => on(yearOffset, month, day, 23, 59) + 59000;
  const categories = [
    { cid: "work", title: "업무", color: "#4fc3d9" },
    { cid: "home", title: "개인", color: "#44c98b" },
    { cid: "study", title: "공부", color: "#f2c14e" },
    { cid: "gym", title: "운동", color: "#ff9f5a" },
  ].map((c, i) => ({ secret: false, locked: false, ...c, created_at: at(-30, 9) + (i + 1) * 60000 }));
  const tasks = [
    { tid: "a0", title: "세탁물 찾기", due: at(0, 12), cats: ["home"] },
    { tid: "a4", title: "코드 리뷰", start: at(0, 13), due: at(0, 15), cats: ["work"] },
    { tid: "a1", title: "팀 회의", start: at(0, 15), due: at(0, 16), cats: ["work"] },
    { tid: "a2", title: "장보기 · 우유, 달걀", due: at(0, 20), cats: ["home"] },
    { tid: "a3", title: "자격증 준비", start: dayStartAt(-14), due: endOn(1, 2, 28), cats: ["study"], memo: "필기는 1월, 실기는 2월 말." },
    { tid: "b1", title: "치과 진료", start: at(1, 10), due: at(1, 11), cats: ["home"] },
    { tid: "b2", title: "보고서 제출", due: at(1, 18), cats: ["work"], important: true },
    { tid: "c1", title: "저녁 약속 · 민지", start: at(2, 19), due: at(2, 21), cats: ["home"] },
    { tid: "c2", title: "팀 워크숍", start: dayStartAt(3), due: dayEndAt(4), cats: ["work"] },
    { tid: "c3", title: "도서관 책 반납", due: at(4, 18), cats: ["study"] },
    { tid: "c4", title: "부모님 댁 방문", start: at(2, 10), due: at(4, 18), cats: ["home"] },
    { tid: "c5", title: "분기 예산 검토 회의 · 재무팀 자료 미리 받아 두기", start: at(2, 11, 30), due: at(2, 13, 30), cats: ["work"] },
    { tid: "c6", title: "서버 점검", start: dayStartAt(3) + 1, due: at(3, 3), cats: ["work"] },
    { tid: "d1", title: "건강검진", start: at(17, 9), due: at(17, 11), cats: ["home"] },
    { tid: "d2", title: "사내 세미나", start: dayStartAt(19), due: dayEndAt(21), cats: ["work"] },
    { tid: "e1", title: "연말 정산 상담", start: on(1, 12, 20, 10, 30), due: on(1, 12, 20, 12, 30), cats: ["work"] },
    { tid: "e2", title: "겨울 가족 여행", start: on(1, 12, 30), due: endOn(2, 1, 2), cats: ["home"], important: true },
    { tid: "e3", title: "여권 갱신", due: endOn(2, 3, 1), cats: ["home"] },
    { tid: "e4", title: "학회 출장", start: on(2, 3, 1), due: endOn(2, 3, 5), cats: ["work"], memo: "항공권은 1월에 예매." },
    { tid: "e5", title: "적금 만기", due: on(5, 7, 15, 10), cats: ["home"] },
    { tid: "n1", title: "읽을 책 목록 정리", due: null, cats: ["study"] },
    { tid: "z1", title: "분기 보고서 작성", due: at(-3, 18), cats: ["work"], done: true, doneAt: at(-3, 16) },
    { tid: "z2", title: "회의실 예약", due: at(2, 9), cats: ["work"], done: true, doneAt: at(-1, 11) },
  ];
  return { categories, tasks, subtasks: [] };
}

// timeline=1 (#113): the tasks of docs/designs/pc-2.6.3-timeline-mock.html around today (the mock's
// today is Tue 12/1 16:30): its hand-made days, six long periods and about three months of dues,
// blocks, date-only dues and short periods from the mock's generator and seed (the same tasks when
// today is a Tuesday, 12/1 exactly).
function timelinePreviewView() {
  const categories = [
    { cid: "work", title: "업무", color: "#4fc3d9" },
    { cid: "home", title: "개인", color: "#44c98b" },
    { cid: "study", title: "공부", color: "#f2c14e" },
    { cid: "gym", title: "운동", color: "#ff9f5a" },
  ].map((c, i) => ({ secret: false, locked: false, ...c, created_at: at(-30, 9) + (i + 1) * 60000 }));
  const tasks = [
    { tid: "p1", title: "연말 결산 준비", start: dayStartAt(-8), due: dayEndAt(10), cats: ["work"], memo: "부서별 자료는 12/8까지 받기." },
    { tid: "z1", title: "분기 보고서 제출", due: at(-3, 18), cats: ["work"], done: true },
    { tid: "p2", title: "이사 준비", start: dayStartAt(-2), due: dayEndAt(5), cats: ["home"], important: true },
    { tid: "o1", title: "치과 예약 전화", due: dayEndAt(-1), cats: ["home"] },
    { tid: "o2", title: "도서관 책 반납", due: at(-1, 18), cats: ["study"] },
    { tid: "a0", title: "아침 스트레칭", due: at(0, 7, 30), cats: ["gym"], done: true },
    { tid: "a1", title: "주간 회의", start: at(0, 10), due: at(0, 11), cats: ["work"], done: true },
    { tid: "a2", title: "디자인 리뷰", start: at(0, 14), due: at(0, 17), cats: ["work"] },
    { tid: "a3", title: "장보기 · 우유, 달걀", due: at(0, 20), cats: ["home"] },
    { tid: "b2", title: "영어 단어 30개", due: at(0, 22), cats: ["study"], repeat: "day" },
    { tid: "a4", title: "세금 납부", due: dayEndAt(0), cats: ["home"], important: true },
    { tid: "b1", title: "고객사 미팅", start: at(1, 10), due: at(1, 12), cats: ["work"], important: true },
    { tid: "b3", title: "헬스 PT", start: at(1, 19), due: at(1, 20), cats: ["gym"] },
    { tid: "c1", title: "학회 참석", start: at(2, 9), due: at(3, 18), cats: ["study"] },
    { tid: "c2", title: "보고서 초안 공유", due: at(2, 15), cats: ["work"] },
    { tid: "f1", title: "분리수거", due: dayEndAt(2), cats: ["home"], repeat: "week" },
    { tid: "d1", title: "건강검진", start: at(3, 8, 30), due: at(3, 10, 30), cats: ["home"] },
    { tid: "d2", title: "부모님 댁 저녁", due: at(4, 18), cats: ["home"] },
    { tid: "e1", title: "제주 여행", start: dayStartAt(5), due: dayEndAt(7), cats: ["home"] },
    { tid: "e2", title: "월간 결산", due: at(6, 17), cats: ["work"] },
    { tid: "f2", title: "팀 워크숍", start: dayStartAt(8), due: dayEndAt(9), cats: ["work"] },
    { tid: "g1", title: "자격증 필기 시험", due: at(12, 9), cats: ["study"], important: true },
    { tid: "g2", title: "겨울 휴가", start: dayStartAt(23), due: dayEndAt(30), cats: ["home"] },
    { tid: "n1", title: "읽을 책 목록 정리", due: null, cats: ["study"] },
    { tid: "n2", title: "책상 정리", due: null, cats: ["home"] },
    { tid: "n3", title: "노트북 백업", due: null, cats: ["work"] },
  ];
  let seed = 7, n = 0;
  const rnd = () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const names = {
    work: ["주간 보고", "고객사 메일 회신", "코드 리뷰", "스프린트 회고", "예산안 검토", "1:1 미팅", "릴리스 점검", "디자인 시안 피드백", "분기 계획 정리", "채용 면접", "계약서 검토", "세미나 발표 준비"],
    home: ["장보기", "세탁소 맡기기", "은행 업무", "병원 예약", "택배 반품", "가족 모임", "대청소", "관리비 납부", "친구 생일 선물", "차량 점검"],
    study: ["영어 회화 수업", "알고리즘 문제 풀이", "독서 모임", "온라인 강의 듣기", "논문 요약", "단어 복습"],
    gym: ["헬스 PT", "러닝 5km", "요가 수업", "수영", "등산"],
  };
  [["논문 읽기 스터디", "study", -15, 17], ["헬스 3개월 챌린지", "gym", 0, 89], ["신규 서비스 기획", "work", 13, 52],
    ["연말 정산 서류 준비", "home", 35, 60], ["자격증 실기 준비", "study", 42, 81], ["프로젝트 B 개발", "work", 48, 87]]
    .forEach(([title, cid, from, to]) => tasks.push({ tid: `L${n++}`, title, start: dayStartAt(from), due: dayEndAt(to), cats: [cid] }));
  const add = (cid, task) => {
    Object.assign(task, { tid: `g${n++}`, cats: [cid], title: pick(names[cid]) });
    if (rnd() < 0.08) task.important = true;
    if (task.due < Date.now() && rnd() > 0.08) task.done = true;
    tasks.push(task);
  };
  // Days around today are the hand-made ones.
  for (let k = -15; k <= 87; k++) {
    if (k >= -3 && k <= 9) continue;
    const day = dayStartAt(k), weekend = [0, 6].includes(new Date(day).getDay()), cat = () => pick(Object.keys(names));
    if (rnd() < (weekend ? 0.15 : 0.42)) {
      const h = 8 + Math.floor(rnd() * 13);
      add(cat(), { due: new Date(day).setHours(h, rnd() < 0.3 ? 30 : 0, 0, 0) });
    }
    if (rnd() < (weekend ? 0.12 : 0.25)) {
      const h = 9 + Math.floor(rnd() * 9), len = 1 + Math.floor(rnd() * 3);
      add(cat(), { start: new Date(day).setHours(h, 0, 0, 0), due: new Date(day).setHours(h + len, 0, 0, 0) });
    }
    if (rnd() < (weekend ? 0.05 : 0.1)) add(cat(), { due: dayEndAt(k) });
    if (rnd() < 0.03) {
      const len = 2 + Math.floor(rnd() * 3);
      add(cat(), { start: day, due: dayEndAt(k + len - 1) });
    }
  }
  return { categories, tasks, subtasks: [] };
}

// update=<status> (available, downloading, installing, failed, ready) shows a synthetic
// pending update in the title bar and the update dialog (#100 screenshots). Photos (#114) always
// have the synthetic photo requests from photoPreview.js; photos=1 adds the mock's tasks with photos.
// The AI mode (#114.5) always has synthetic answers from aiPreview.js (no network). agent=<scene>
// (#117.3) shows a scene of the connected AI apps (agentPreview.js).
export function installAppPreviewIpc(IpcSender, params = new URLSearchParams()) {
  const ok = (data) => (...args) => args.find((arg) => typeof arg === "function")?.({ success: true, data });
  IpcSender.req = new Proxy({}, { get: () => new Proxy({}, { get: () => ok([]) }) });
  IpcSender.offAll = () => {};
  IpcSender.system = new Proxy({}, { get: (_, name) => (name === "isMaximized" ? ok(true) : () => {}) });
  const status = params.get("update");
  const update = status ? { version: "2.0.10", mandatory: params.get("mandatory") === "1", status, autoInstall: ["downloading", "installing"].includes(status) } : null;
  IpcSender.releaseAlerts = { get: ok(update), update: () => {}, cancel: () => {} };
  installPhotoPreviewIpc(IpcSender, params);
  // The quick add's AI mode (#114.5): synthetic answers (aiPreview.js params).
  installAiPreviewIpc(IpcSender, params);
  // 설정 > 알림 as the period mock has it (#109): 끝 10분 전 and 정각, 시작 10분 전.
  IpcSender.appSettings = { get: ok({ reminders: { enabled: true, before: true, minutes: 10, due: true, startBefore: true, startMinutes: 10, startAt: false } }), set: ok(null) };
  // Secret categories (#102): vault=password previews a password-only vault, otherwise OS auth.
  const passwordVault = params.get("vault") === "password";
  const lockListeners = new Set(), gateListeners = new Set();
  // window.__previewLock() plays a vault lock (the secret categories lock again).
  window.__previewLock = () => {
    lockListeners.forEach((callback) => callback());
    gateListeners.forEach((callback) => callback({ success: true, data: { uid: "preview", phase: "LOCKED" } }));
  };
  IpcSender.onAll = (topic, listener) => {
    if (topic === "vault/status") gateListeners.add(listener);
    return listener;
  };
  IpcSender.off = (_topic, listener) => { gateListeners.delete(listener); };
  IpcSender.vault = {
    ...IpcSender.vault,
    onLocked: (_uid, callback) => {
      lockListeners.add(callback);
      return () => lockListeners.delete(callback);
    },
    verifyUser: (input = {}, callback) => {
      const method = input.method ?? (passwordVault ? "password" : "os");
      const verified = method === "os" ? !passwordVault : input.password === "preview";
      callback?.({ success: true, data: verified ? { verified, method } : { verified: false, method, code: method === "os" ? "OS_AUTH_UNAVAILABLE" : "PASSWORD_REJECTED", osAvailable: !passwordVault, passwordAvailable: true } });
    },
  };
  installAgentPreviewIpc(IpcSender, params);
}

// sync=<state> (synced, syncing, offline, error) sets the synthetic sync status the
// layout passes on (the account footer, #102). Same shape as the E2EE sync-v2/status.
export function previewSyncStatus(state) {
  const base = { uid: "preview", protocolVersion: 3, ready: true, connected: true, syncing: false, canSync: true, seq: "12", pending: 0, recovery: 0, lastSyncedAt: Date.now() - 60000, error: null };
  if (state === "syncing") return { ...base, syncing: true, pending: 2 };
  if (state === "offline") return { ...base, connected: false, pending: 1 };
  if (state === "error") return { ...base, error: "SYNC_UNAVAILABLE" };
  return base;
}

// undo=<done|del> shows the undo notice (#107) for the first task, as after that change (a
// change made in the preview shows its own). q=<text> starts with that search. settings=<page>
// (e.g. photo) opens the settings on that page (the gear opens them too).
function PreviewRoot() {
  const [states, syncStatus, undoKind, initialQuery, settingsPage, agentScene] = useMemo(() => {
    const params = new URLSearchParams(window.location.hash.split("?")[1] || ""), agent = params.get("agent");
    return [
      fromSyncV2View(previewView(params.get("long") === "1", Number(params.get("count")) || 0, params.get("empty") === "1", params.get("notime") === "1", params.get("period") === "1", params.get("dates") === "1", params.get("timeline") === "1", params.get("photos") === "1", agent)),
      previewSyncStatus(params.get("sync")),
      agent === "both" ? "done" : ["done", "del"].includes(params.get("undo")) ? params.get("undo") : null,
      params.get("q") || "",
      params.get("settings") ?? (agentSceneSettings(agent) ? "agent" : null),
      agent,
    ];
  }, []);
  useEffect(() => {
    if (!agentScene) return undefined;
    const timer = setTimeout(() => void playAgentScene(agentScene, new URLSearchParams(window.location.hash.split("?")[1] || "")), 600);
    return () => clearTimeout(timer);
  }, [agentScene]);
  useEffect(() => {
    if (!settingsPage) return undefined;
    const timer = setTimeout(() => openSettingsPage(settingsPage.toUpperCase()), 300);
    return () => clearTimeout(timer);
  }, [settingsPage]);
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [notice, setNotice] = useState(() => (undoKind ? { seq: 0, kind: undoKind, name: agentScene === "both" ? "세탁소에서 코트 찾기" : "분기 회고 자료 정리", canUndo: true, leaving: false } : null));
  const main = (
    <>
      <TopBar searchQuery={searchQuery} setSearchQuery={setSearchQuery} />
      <div className="root-layout__content">
        <Outlet context={{ addPromise: () => {}, states, searchQuery, syncStatus }} />
      </div>
      <UndoNotice notice={notice} onUndo={() => setNotice(null)} />
    </>
  );
  return (
    <div className="root-layout">
      <ModalRouter />
      <TooltipLayer />
      <Prompt.Prompt />
      <Toast.Toaster />
      {/* The scenes with AI apps have the lock screen as well. */}
      {agentScene ? <ApplicationGate uid="preview">{main}</ApplicationGate> : main}
    </div>
  );
}

export default function AppPreview() {
  return (
    <MemoryRouter>
      <Routes>
        <Route element={<PreviewRoot />}>
          <Route element={<HomeLayout />}>
            <Route path="*" element={<Home />} />
          </Route>
        </Route>
      </Routes>
    </MemoryRouter>
  );
}
