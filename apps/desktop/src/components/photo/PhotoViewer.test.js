import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import prefsReducer from "store/prefsSlice";
import IpcSender from "utils/IpcSender";
import PhotoViewer, { fitPhoto } from "./PhotoViewer";

const NOW = new Date(2026, 11, 2, 14, 30);
const at = (y, m, d, h, mi) => new Date(y, m - 1, d, h, mi).getTime();
const items = [
  { photoId: "v1", name: "화이트보드 1.jpg", size: 1840 * 1024, width: 2560, height: 1920, addedAt: at(2026, 12, 2, 11, 5), taskId: "t1", title: "팀 회의 회의록 정리", color: "#4fc3d9" },
  { photoId: "v2", name: "화이트보드 2.jpg", size: 1710 * 1024, width: 2560, height: 1920, addedAt: at(2026, 12, 2, 11, 6), taskId: "t1", title: "팀 회의 회의록 정리", color: "#4fc3d9" },
  { photoId: "v3", name: "항공권.png", size: 22 * 1024, width: 2560, height: 1920, addedAt: at(2025, 7, 20, 11, 0), taskId: "y1", title: "제주 여행", expired: true, hasLocalOriginal: false },
];
let images;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  images = {
    v1: { url: "data:image/jpeg;base64,AA", variant: "full", width: 2560, height: 1920, expired: false, hasLocalOriginal: true },
    v2: { url: "data:image/jpeg;base64,BB", variant: "full", width: 2560, height: 1920, expired: false, hasLocalOriginal: true },
    v3: { url: "data:image/jpeg;base64,CC", variant: "preview", width: 320, height: 240, expired: true, hasLocalOriginal: false },
  };
  IpcSender.photo = {
    image: jest.fn((id, _options, callback) => callback(images[id] ? { success: true, data: { photoId: id, ...images[id] } } : { success: false, data: { code: "PHOTO_NOT_FOUND" } })),
    download: jest.fn((_id, _options, callback) => callback({ success: true, data: { saved: false } })),
  };
});
afterEach(() => {
  jest.useRealTimers();
  delete IpcSender.photo;
});

// Rendered, with the image answers in.
async function view(props) {
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  const result = render(<Provider store={store}><PhotoViewer items={items} {...props} /></Provider>);
  await flush();
  return result;
}
const flush = () => act(async () => { await Promise.resolve(); });
const dialog = () => screen.getByRole("dialog");

test("fits the photo into the room, never larger than it is", () => {
  expect(fitPhoto(2560, 1920, 1104, 660)).toEqual({ width: 880, height: 660 });
  expect(fitPhoto(400, 300, 1104, 660)).toEqual({ width: 400, height: 300 });
  expect(fitPhoto(0, 300, 1104, 660)).toBeNull();
});

test("the top bar, the picture and the footer; ←/→ and the buttons move, Esc closes", async () => {
  const onClose = jest.fn(), onGoTask = jest.fn();
  await view({ index: 1, onClose, onGoTask });
  expect(dialog()).toHaveClass("pv");
  expect(dialog().querySelector(".pv-ttl")).toHaveTextContent("팀 회의 회의록 정리2 / 3");
  expect(dialog().querySelector(".pv-ttl .dot").style.background).toBe("rgb(79, 195, 217)");
  expect(dialog().querySelector(".pv-cap")).toHaveTextContent("화이트보드 2.jpg12.02 오전 11:061.7MB2560 × 1920");
  expect(IpcSender.photo.image).toHaveBeenCalledWith("v2", { variant: "full" }, expect.any(Function));
  expect(dialog().querySelector(".pv-img img")).toHaveAttribute("src", "data:image/jpeg;base64,BB");
  fireEvent.keyDown(document, { key: "ArrowLeft" });
  expect(dialog().querySelector(".pv-ttl b + span")).toHaveTextContent("1 / 3");
  expect(screen.getByRole("button", { name: "이전 사진" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "다음 사진" }));
  fireEvent.keyDown(document, { key: "ArrowRight" });
  expect(dialog().querySelector(".pv-ttl b + span")).toHaveTextContent("3 / 3");
  expect(screen.getByRole("button", { name: "다음 사진" })).toBeDisabled();
  fireEvent.keyDown(document, { key: "ArrowRight" });
  expect(dialog().querySelector(".pv-ttl b + span")).toHaveTextContent("3 / 3");
  fireEvent.click(screen.getByRole("button", { name: /할 일로 가기/ }));
  expect(onGoTask).toHaveBeenCalledWith("y1");
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("expired with no original here: the preview blurred, the note, and 미리보기 내려받기", async () => {
  await view({ index: 2, onClose: () => {}, onGoTask: () => {} });
  expect(dialog().querySelector(".pv-img")).toHaveClass("exp");
  expect(dialog().querySelector(".pv-exp")).toHaveTextContent("완료한 지 1년이 지나 원본을 지우고 미리보기만 남았어요이 PC에도 원본이 없어요");
  fireEvent.click(screen.getByRole("button", { name: "미리보기 내려받기" }));
  expect(IpcSender.photo.download).toHaveBeenCalledWith("v3", { variant: "preview" }, expect.any(Function));
  expect(dialog().querySelector(".pv-cap")).toHaveTextContent("항공권.png25.07.20 오전 11시22KB");
});

test("expired with the original on this PC: the original, and the footer says so", async () => {
  images.v3 = { url: "data:image/jpeg;base64,DD", variant: "full", width: 2560, height: 1920, expired: true, hasLocalOriginal: true };
  await view({ index: 2, onClose: () => {} });
  expect(dialog().querySelector(".pv-img")).not.toHaveClass("exp");
  expect(dialog().querySelector(".pv-cap")).toHaveTextContent("서버에는 미리보기만 · 이 PC의 원본");
  fireEvent.click(screen.getByRole("button", { name: "내려받기" }));
  expect(IpcSender.photo.download).toHaveBeenCalledWith("v3", { variant: "original" }, expect.any(Function));
});

test("quick-add photos have no task: the fallback name and no 할 일로 가기", async () => {
  await view({ items: [{ photoId: "v1", name: "예약 문자.png", size: 210 * 1024, width: 1280, height: 960, addedAt: NOW.getTime() }], onClose: () => {}, onGoTask: () => {} });
  expect(dialog().querySelector(".pv-ttl")).toHaveTextContent("새 할 일에 붙일 사진1 / 1");
  expect(screen.queryByRole("button", { name: /할 일로 가기/ })).toBeNull();
  act(() => { jest.runOnlyPendingTimers(); });
});

test("the top bar: 할 일로 가기, then the bare icons 내려받기 and 사진 삭제, then ×", async () => {
  const onDelete = jest.fn();
  await view({ index: 0, onClose: () => {}, onGoTask: () => {}, onDelete });
  const top = dialog().querySelector(".pv-top");
  expect([...top.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["할 일로 가기", "내려받기", "사진 삭제", "닫기"]);
  expect(top.querySelector(".pv-icons .pv-ib.del")).toHaveAttribute("data-tip", "사진 삭제");
  expect(top.querySelector(".pv-icons .pv-ib")).toHaveAttribute("data-tip", "내려받기");
  fireEvent.click(screen.getByRole("button", { name: "사진 삭제" }));
  expect(onDelete).toHaveBeenCalledWith(expect.objectContaining({ photoId: "v1", taskId: "t1" }));
});

test("without onDelete there is no 사진 삭제; an emptied list closes the viewer", async () => {
  const onClose = jest.fn();
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  const { rerender } = render(<Provider store={store}><PhotoViewer items={items.slice(0, 1)} onClose={onClose} /></Provider>);
  await flush();
  expect(screen.queryByRole("button", { name: "사진 삭제" })).toBeNull();
  rerender(<Provider store={store}><PhotoViewer items={[]} onClose={onClose} /></Provider>);
  expect(onClose).toHaveBeenCalledTimes(1);
});
