import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Provider } from "react-redux";
import prefsReducer from "../../store/prefsSlice";
import Toast from "../../molecules/Toast";
import IpcSender from "../../utils/IpcSender";
import { OPEN_TASK_EVENT, setPhotoNoticeHandler } from "../../components/photo/photoStore";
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
  expect(screen.getByText(/삭제한 사진은 바로 지우고, 어떤 할 일에도 쓰이지 않게 된 사진은 이 앱이 확인한 날부터 30일 뒤 지워요/)).toBeInTheDocument();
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
  expect(gallery.querySelector(".gw-h b")).toHaveTextContent("모든 사진");
  expect(gallery.querySelector(".gw-h b + span")).toHaveTextContent("4장");
  expect(within(gallery).getByRole("radio", { name: "최신순" })).toHaveAttribute("aria-checked", "true");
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

const MB = 1024 * 1024;
const SIZED = [
  { ...GALLERY[0], size: 1.7 * MB },
  { ...GALLERY[1], size: 1.0 * MB },
  { ...GALLERY[2], size: 48 * 1024 },
  { ...GALLERY[3], size: 22 * 1024 },
  { photoId: "gb", taskId: "z1", title: "가을 여행 계획", done: true, addedAt: at(2026, 10, 12), width: 2560, height: 1920, size: 2.3 * MB, name: "단풍.jpg",
    expired: false, secret: false, hasLocalOriginal: true, state: "synced", taskIds: ["z1", "z1-copy"] },
];

test("고르기: checkboxes, picked ones in blue, sizes, N장 선택 · size, 삭제 at once with the undo notice; 크기 순; 취소 and Esc leave it", async () => {
  IpcSender.photo.gallery.mockImplementation((callback) => callback({ success: true, data: { photos: SIZED } }));
  IpcSender.photo.remove = jest.fn((_t, _p, callback) => callback({ success: true, data: true }));
  const notices = [];
  setPhotoNoticeHandler((info) => { notices.push(info); return jest.fn(); });
  await view();
  fireEvent.click(screen.getByRole("button", { name: "모든 사진 보기" }));
  await flush();
  let gallery = screen.getByRole("dialog", { name: "모든 사진" });
  const caps = () => [...screen.getByRole("dialog").querySelectorAll(".gw-cap small")].map((el) => el.textContent);
  expect(caps()[0]).toBe("12.02");
  // 크기 순: largest first, sizes under each.
  fireEvent.click(within(gallery).getByRole("radio", { name: "크기 순" }));
  expect([...gallery.querySelectorAll(".gw-cap b")].map((el) => el.textContent)[0]).toBe("가을 여행 계획");
  expect(caps()).toEqual(["10.12 · 2.3MB", "12.02 · 1.7MB", "11.25 · 1.0MB", "25.07.28 · 48KB", "25.07.20 · 22KB"]);
  fireEvent.click(within(gallery).getByRole("radio", { name: "최신순" }));
  fireEvent.click(within(gallery).getByRole("button", { name: "고르기" }));
  gallery = screen.getByRole("dialog", { name: "삭제할 사진 고르기" });
  expect(gallery.querySelector(".gw-h b")).toHaveTextContent("삭제할 사진 고르기");
  expect(gallery.querySelectorAll(".gw-ck")).toHaveLength(5);
  expect(caps()[0]).toBe("12.02 · 1.7MB");
  const foot = () => gallery.querySelector(".gw-foot");
  expect(foot()).toHaveTextContent("0장 선택삭제한 사진은 할 일에서도 빠져요.삭제");
  expect(within(foot()).getByRole("button", { name: "삭제" })).toBeDisabled();
  const tile = (title, n = 0) => within(gallery).getAllByRole("button", { name: `${title} 사진 고르기` })[n];
  fireEvent.click(tile("팀 회의 회의록 정리"));
  fireEvent.click(tile("가을 여행 계획"));
  expect(tile("팀 회의 회의록 정리")).toHaveClass("sel");
  expect(tile("팀 회의 회의록 정리")).toHaveAttribute("aria-pressed", "true");
  expect(foot().querySelector(".gw-n")).toHaveTextContent("2장 선택 · 4.0MB");
  expect(foot()).not.toHaveTextContent("미리보기만 남은 사진은");
  fireEvent.click(tile("제주 여행", 1));
  expect(foot().querySelector(".gw-n")).toHaveTextContent("3장 선택 · 4.0MB");
  expect(foot()).toHaveTextContent("삭제한 사진은 할 일에서도 빠져요. 미리보기만 남은 사진은 작아서 공간이 거의 늘지 않아요.");
  // A tile press picks; it does not open the viewer.
  expect(screen.queryByRole("dialog", { name: /사진 크게 보기/ })).toBeNull();
  const usageCalls = IpcSender.photo.usage.mock.calls.length;
  fireEvent.click(within(foot()).getByRole("button", { name: "삭제" }));
  // Gone at once, still in 고르기 with nothing picked.
  expect(gallery.querySelectorAll(".gw-ph")).toHaveLength(2);
  await flush();
  // Every task that lists a photo loses it; one notice for the three photos.
  expect(IpcSender.photo.remove.mock.calls.map((c) => [c[0], c[1]])).toEqual([["t1", "g1"], ["y1", "g4"], ["z1", "gb"], ["z1-copy", "gb"]]);
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ count: 3 });
  expect(IpcSender.photo.usage.mock.calls.length).toBeGreaterThan(usageCalls);
  expect(foot().querySelector(".gw-n")).toHaveTextContent("0장 선택");
  // 취소 leaves 고르기; in it, Esc leaves it first.
  fireEvent.click(within(gallery).getByRole("button", { name: "취소" }));
  expect(screen.getByRole("dialog", { name: "모든 사진" })).toBeInTheDocument();
  fireEvent.click(within(screen.getByRole("dialog", { name: "모든 사진" })).getByRole("button", { name: "고르기" }));
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(screen.getByRole("dialog", { name: "모든 사진" })).toBeInTheDocument();
  setPhotoNoticeHandler(null);
});

test("while the secret categories are locked their photos are locked places: no image or name, never picked", async () => {
  IpcSender.photo.gallery.mockImplementation((callback) => callback({ success: true, data: { photos: [
    { ...GALLERY[0], photoId: "g7", taskId: "t7", taskIds: ["t7"] },
    { photoId: "gs", secret: true, locked: true, addedAt: at(2026, 11, 25), size: 1024 * 1024, expired: false },
  ] } }));
  await view();
  fireEvent.click(screen.getByRole("button", { name: "모든 사진 보기" }));
  await flush();
  const gallery = screen.getByRole("dialog", { name: "모든 사진" });
  const place = gallery.querySelectorAll(".gw-ph")[1];
  expect(place).toHaveClass("locked");
  expect(place.querySelector(".img")).toBeNull();
  expect(place.querySelector(".gw-cap")).toHaveTextContent("비밀 카테고리11.25");
  expect(place).toHaveAttribute("data-tip", "비밀 카테고리 사진은 열어야 볼 수 있어요");
  expect(IpcSender.photo.image.mock.calls.some((c) => c[0] === "gs")).toBe(false);
  fireEvent.click(place);
  expect(screen.queryByRole("dialog", { name: /사진 크게 보기/ })).toBeNull();
  fireEvent.click(within(gallery).getByRole("button", { name: "고르기" }));
  const locked = screen.getByRole("dialog", { name: "삭제할 사진 고르기" }).querySelectorAll(".gw-ph")[1];
  expect(locked.querySelector(".gw-lock")).not.toBeNull();
  expect(locked.querySelector(".gw-ck")).toBeNull();
  expect(locked).toHaveAttribute("data-tip", "비밀 카테고리 사진은 열어야 고를 수 있어요");
  fireEvent.click(locked);
  expect(locked).not.toHaveClass("sel");
  expect(screen.getByRole("dialog").querySelector(".gw-n")).toHaveTextContent("0장 선택");
});
