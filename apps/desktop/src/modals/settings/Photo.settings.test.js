import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Provider } from "react-redux";
import prefsReducer from "../../store/prefsSlice";
import Toast from "../../molecules/Toast";
import IpcSender from "../../utils/IpcSender";
import { OPEN_TASK_EVENT } from "../../components/photo/photoStore";
import SettingPhoto, { usageLine, usageView } from "./Photo.settings";

const GB = 1024 * 1024 * 1024;
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const NOW = new Date(2026, 11, 2, 14, 30);
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
let settings, usage;

const GALLERY = [
  { photoId: "g1", taskId: "t1", title: "팀 회의 회의록 정리", done: false, addedAt: at(2026, 12, 2), width: 2560, height: 1920, size: 1024, name: "화이트보드.jpg", expired: false, secret: false, hasLocalOriginal: true, state: "synced" },
  { photoId: "g2", taskId: "h1", title: "건강 검진 결과 확인", done: false, addedAt: at(2026, 11, 25), width: 2560, height: 1920, size: 1024, name: "검진 결과.jpg", expired: false, secret: true, hasLocalOriginal: true, state: "synced" },
  { photoId: "g3", taskId: "y1", title: "제주 여행", done: true, addedAt: at(2025, 7, 28), width: 2560, height: 1920, size: 1024, name: "성산 일출.jpg", expired: true, secret: false, hasLocalOriginal: true, state: "synced" },
  { photoId: "g4", taskId: "y1", title: "제주 여행", done: true, addedAt: at(2025, 7, 20), width: 2560, height: 1920, size: 1024, name: "항공권.png", expired: true, secret: false, hasLocalOriginal: false, state: "synced" },
];

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  settings = { copy: true, folder: "C:\\Users\\haneul\\Pictures\\Thread", defaultFolder: "C:\\Users\\haneul\\Pictures\\Thread", customFolder: false, attachAi: false, copyError: null };
  usage = { used: 16481 * 1024, limit: GB, blobCount: 36, count: 18, expiredCount: 4, localOnly: 0, offline: false };
  const ok = (callback, data) => callback({ success: true, data });
  IpcSender.photo = {
    usage: jest.fn((callback) => ok(callback, usage)),
    settings: jest.fn((callback) => ok(callback, { ...settings })),
    setSettings: jest.fn((patch, callback) => { Object.assign(settings, patch); ok(callback, { ...settings }); }),
    folder: jest.fn((action, callback) => (action === "choose" ? callback({ success: false, data: { code: "COPY_FOLDER_UNAVAILABLE" } }) : ok(callback, { ...settings }))),
    gallery: jest.fn((callback) => ok(callback, { photos: GALLERY })),
    image: jest.fn((id, options, callback) => ok(callback, { photoId: id, url: `data:image/jpeg;base64,${id}`, variant: options?.variant === "full" ? "full" : "preview", expired: false, hasLocalOriginal: true })),
  };
});
afterEach(() => {
  jest.useRealTimers();
  delete IpcSender.photo;
});

async function view() {
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  const modalRef = { current: { close: jest.fn() } };
  const result = render(<Provider store={store}><SettingPhoto modalRef={modalRef} /></Provider>);
  await flush();
  return { ...result, modalRef };
}

test("the usage card's numbers: used, full and offline", () => {
  expect(usageView({ used: 16481 * 1024, limit: GB })).toMatchObject({ full: false, used: "16.1MB", limit: "1GB", right: "1.6%" });
  expect(usageView({ used: GB, limit: GB })).toMatchObject({ full: true, used: "1GB", right: "다 썼어요", bar: 100 });
  expect(usageView({ used: null, limit: null })).toMatchObject({ full: false, used: "—", limit: "1GB", right: "연결되면 보여요", bar: 0 });
  expect(usageLine({ count: 18, expiredCount: 4 })).toBe("사진 18장 · 원본을 지우고 미리보기만 남은 사진 4장");
  expect(usageLine({ count: 3, expiredCount: 0 })).toBe("사진 3장");
});

test("설정 > 사진: usage, this PC's copies and their folder, the AI setting and the note", async () => {
  const { container } = await view();
  expect(screen.getByRole("heading", { name: "사진" })).toBeInTheDocument();
  const card = container.querySelector(".photo-usage");
  expect(card.querySelector(".usage-h")).toHaveTextContent("16.1MB/ 1GB1.6%");
  expect(card).not.toHaveClass("full");
  expect(card.querySelector(".usage-sub")).toHaveTextContent("사진 18장 · 원본을 지우고 미리보기만 남은 사진 4장");
  expect(container.querySelector(".set-path")).toHaveTextContent("C:\\Users\\haneul\\Pictures\\Thread");
  expect(container.querySelector(".set-secret")).toHaveTextContent("비밀 카테고리 할 일의 사진은 파일로 두지 않고 앱 안에 암호화해서만 둬요.");
  expect(screen.getByText(/어떤 할 일에도 쓰이지 않는 사진은 30일 뒤 지워요/)).toBeInTheDocument();
  const copy = screen.getByRole("switch", { name: "이 PC에 사본 저장" });
  expect(copy).toHaveAttribute("aria-checked", "true");
  fireEvent.click(copy);
  await flush();
  expect(IpcSender.photo.setSettings).toHaveBeenCalledWith({ copy: false }, expect.any(Function));
  expect(container.querySelector(".settings-row.row-top")).toHaveClass("off");
  fireEvent.click(screen.getByRole("switch", { name: "AI가 읽은 사진도 붙이기" }));
  expect(IpcSender.photo.setSettings).toHaveBeenLastCalledWith({ attachAi: true }, expect.any(Function));
  fireEvent.click(screen.getByRole("button", { name: "폴더 열기" }));
  expect(IpcSender.photo.folder).toHaveBeenCalledWith("open", expect.any(Function));
  const error = jest.spyOn(Toast, "error").mockImplementation(() => {});
  fireEvent.click(screen.getByRole("button", { name: "바꾸기" }));
  await flush();
  expect(error).toHaveBeenCalledWith("이 폴더에는 사본을 둘 수 없어요. 이 PC의 다른 폴더를 골라 주세요.");
  error.mockRestore();
});

test("a full space: 1GB of 1GB, 다 썼어요, the bar red", async () => {
  usage = { ...usage, used: GB };
  const { container } = await view();
  const card = container.querySelector(".photo-usage");
  expect(card).toHaveClass("full");
  expect(card.querySelector(".usage-h")).toHaveTextContent("1GB/ 1GB다 썼어요");
  expect(card.querySelector(".usage-bar i").style.width).toBe("100%");
});

test("모든 사진: newest first with the task and date, the shield and the expired tags; the viewer over the whole list; Esc one layer at a time", async () => {
  const { modalRef } = await view();
  fireEvent.click(screen.getByRole("button", { name: "모든 사진 보기" }));
  await flush();
  const gallery = screen.getByRole("dialog", { name: "모든 사진" });
  expect(gallery.querySelector(".gw-h")).toHaveTextContent("모든 사진4장 · 최신순");
  const tiles = [...gallery.querySelectorAll(".gw-ph")];
  expect(tiles.map((t) => t.querySelector(".gw-cap").textContent)).toEqual(["팀 회의 회의록 정리12.02", "건강 검진 결과 확인11.25", "제주 여행25.07.28", "제주 여행25.07.20"]);
  expect(tiles[1].querySelector(".gal-sh")).not.toBeNull();
  expect(tiles[0].querySelector(".gal-sh")).toBeNull();
  expect(tiles[2].querySelector(".gw-th")).toHaveClass("exp");
  expect(tiles[2].querySelector(".gal-tag")).toHaveClass("here");
  expect(tiles[2].querySelector(".gal-tag")).toHaveTextContent("이 PC에 원본");
  expect(tiles[3].querySelector(".gal-tag")).toHaveTextContent("미리보기만");
  expect(tiles[3]).toHaveAttribute("data-tip", "제주 여행 · 25.07.20 · 미리보기만 남았어요");
  expect(tiles[1]).toHaveAttribute("data-tip", "건강 검진 결과 확인 · 11.25 · 비밀 카테고리라 파일로 두지 않아요");
  expect(tiles[0].querySelector(".img")).toHaveAttribute("src", "data:image/jpeg;base64,g1");

  fireEvent.click(tiles[2]);
  await flush();
  const viewer = screen.getByRole("dialog", { name: "사진 크게 보기: 성산 일출.jpg" });
  expect(viewer.querySelector(".pv-ttl")).toHaveTextContent("제주 여행3 / 4");
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: /사진 크게 보기/ })).toBeNull();
  expect(screen.getByRole("dialog", { name: "모든 사진" })).toBeInTheDocument();

  // 할 일로 가기 closes the viewer, the gallery and the settings and opens the task.
  fireEvent.click(tiles[0]);
  await flush();
  const onOpen = jest.fn();
  window.addEventListener(OPEN_TASK_EVENT, onOpen);
  fireEvent.click(within(screen.getByRole("dialog", { name: /사진 크게 보기/ })).getByRole("button", { name: /할 일로 가기/ }));
  expect(onOpen.mock.calls[0][0].detail).toEqual({ tid: "t1" });
  expect(modalRef.current.close).toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "모든 사진" })).toBeNull();
  window.removeEventListener(OPEN_TASK_EVENT, onOpen);

  fireEvent.click(screen.getByRole("button", { name: "모든 사진 보기" }));
  await flush();
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "모든 사진" })).toBeNull();
});

test("the gallery says when there are none or when it cannot load", async () => {
  IpcSender.photo.gallery.mockImplementationOnce((callback) => callback({ success: true, data: { photos: [] } }));
  await view();
  fireEvent.click(screen.getByRole("button", { name: "모든 사진 보기" }));
  await flush();
  expect(screen.getByRole("dialog", { name: "모든 사진" })).toHaveTextContent("아직 붙인 사진이 없어요.");
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  IpcSender.photo.gallery.mockImplementationOnce((callback) => callback({ success: false, data: { code: "VAULT_LOCKED" } }));
  fireEvent.click(screen.getByRole("button", { name: "모든 사진 보기" }));
  await flush();
  expect(screen.getByRole("dialog", { name: "모든 사진" })).toHaveTextContent("사진을 불러오지 못했어요.");
});
