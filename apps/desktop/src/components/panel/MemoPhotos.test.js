import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Provider } from "react-redux";
import prefsReducer from "store/prefsSlice";
import Toast from "molecules/Toast";
import IpcSender from "utils/IpcSender";
import { OPEN_TASK_EVENT, SETTINGS_PAGE_EVENT, putPhotoState, setPhotoNoticeHandler } from "../photo/photoStore";
import MemoPhotos, { memoPhotoTiles, tileKind, useMemoPhotos } from "./MemoPhotos";

jest.mock("molecules/Modal", () => ({ openModal: jest.fn() }));

const photo = (id, name, at) => ({ id, mime: "image/jpeg", width: 2560, height: 1920, size: 1024 * 1024, name, added_at: at });
const task = { id: "t1", title: "팀 회의 회의록 정리", photos: [photo("p2", "화이트보드 1.jpg", 1), photo("p3", "화이트보드 2.jpg", 2)] };
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  IpcSender.photo = {
    image: jest.fn((id, _o, callback) => callback({ success: true, data: { photoId: id, url: `data:image/jpeg;base64,${id}`, variant: "preview" } })),
    retry: jest.fn((_id, callback) => callback({ success: true, data: true })),
    remove: jest.fn((_t, _p, callback) => callback({ success: true, data: true })),
    add: jest.fn((taskId, images, callback) => callback({ success: true, data: images.map((image, i) => ({ photoId: `new${i}`, taskId, state: "queued", photo: { id: `new${i}`, name: image.name, added_at: 10 + i } })) })),
  };
});
afterEach(() => {
  delete IpcSender.photo;
  for (const id of ["pn", "pd", "new0", "new1", "new2"]) putPhotoState({ photoId: id, state: "removed" });
});

function view(props) {
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  return render(<Provider store={store}><MemoPhotos task={task} color="#4fc3d9" {...props} /></Provider>);
}

test("tiles: the row's photos in order, then the ones on their way; a done one is a plain tile until listed", () => {
  const queue = [
    { photoId: "p3", taskId: "t1", state: "done" },
    { photoId: "pn", taskId: "t1", state: "uploading", progress: 0.45, photo: { id: "pn", name: "칠판.jpg" } },
    { photoId: "pd", taskId: "t1", state: "done", photo: { id: "pd", name: "새 사진.jpg" } },
  ];
  expect(memoPhotoTiles(task, queue).map((t) => [t.id, tileKind(t.state)])).toEqual([["p2", null], ["p3", null], ["pn", "up"], ["pd", null]]);
  expect(["queued", "uploading", "failed", "quota", "limit", "done"].map((state) => tileKind({ state }))).toEqual(["up", "up", "failed", "quota", "limit", null]);
  expect(memoPhotoTiles({ id: "x" }, [])).toEqual([]);
});

test("uploading shows 올리는 중 and its progress; a failed one 다시 시도; over the space the note and 설정 > 사진", async () => {
  const tiles = memoPhotoTiles(task, [
    { photoId: "pn", taskId: "t1", state: "uploading", progress: 0.45, photo: { id: "pn", name: "칠판.jpg" } },
    { photoId: "pf", taskId: "t1", state: "failed", code: "BLOB_UNAVAILABLE", photo: { id: "pf", name: "실패.jpg" } },
    { photoId: "pq", taskId: "t1", state: "quota", photo: { id: "pq", name: "공간.jpg" } },
  ]);
  const { container } = view({ tiles });
  await flush();
  const grid = container.querySelector(".rp-photos");
  expect(grid.querySelectorAll(".rp-ph")).toHaveLength(5);
  const up = grid.querySelector('[data-photo-id="pn"]');
  expect(up).toHaveTextContent("올리는 중");
  expect(within(up).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "45");
  expect(up.querySelector(".pb i").style.width).toBe("45%");
  const failed = grid.querySelector('[data-photo-id="pf"]');
  expect(failed).toHaveClass("bad");
  fireEvent.click(within(failed).getByRole("button", { name: "다시 시도" }));
  expect(IpcSender.photo.retry).toHaveBeenCalledWith("pf", expect.any(Function));
  expect(grid.querySelector('[data-photo-id="pq"]')).toHaveTextContent("공간이 모자라이 PC에만 있어요");
  const note = container.querySelector(".rp-quota");
  expect(note).toHaveTextContent("사진 공간 1GB를 다 써서 올리지 못했어요. 설정 > 사진에서 지울 사진을 고를 수 있어요.");
  const onPage = jest.fn();
  window.addEventListener(SETTINGS_PAGE_EVENT, onPage);
  fireEvent.click(within(note).getByRole("button", { name: "설정 > 사진" }));
  expect(onPage.mock.calls[0][0].detail).toEqual({ page: "PHOTO" });
  window.removeEventListener(SETTINGS_PAGE_EVENT, onPage);
  // A plain photo opens the viewer; the overlaid ones do not.
  expect(within(up).queryByRole("button", { name: /크게 보기/ })).toBeNull();
});

test("a photo opens the viewer over the task's photos; 할 일로 가기 asks the main screen", async () => {
  view({ tiles: memoPhotoTiles(task) });
  await flush();
  expect(document.querySelector(".rp-ph .img")).toHaveAttribute("src", "data:image/jpeg;base64,p2");
  fireEvent.click(screen.getByRole("button", { name: "사진 크게 보기: 화이트보드 2.jpg" }));
  await flush();
  const viewer = screen.getByRole("dialog", { name: /사진 크게 보기/ });
  expect(viewer.querySelector(".pv-ttl")).toHaveTextContent("팀 회의 회의록 정리2 / 2");
  const onOpen = jest.fn();
  window.addEventListener(OPEN_TASK_EVENT, onOpen);
  fireEvent.click(within(viewer).getByRole("button", { name: /할 일로 가기/ }));
  expect(onOpen.mock.calls[0][0].detail).toEqual({ tid: "t1" });
  window.removeEventListener(OPEN_TASK_EVENT, onOpen);
  expect(screen.queryByRole("dialog", { name: /사진 크게 보기/ })).toBeNull();
});

test("× (사진 삭제) deletes at once with the undo notice; 되돌리기 puts it back; a refusal shows it again and says so", async () => {
  const doomed = { id: "tx", title: "지울 할 일", photos: [photo("x1", "하나.jpg", 1), photo("x2", "둘.jpg", 2), photo("x3", "셋.jpg", 3)] };
  const notices = [];
  setPhotoNoticeHandler((info) => { notices.push(info); return jest.fn(); });
  IpcSender.photo.restore = jest.fn((items, callback) => callback({ success: true, data: { restored: items, failed: [] } }));
  const { container } = view({ task: doomed, tiles: memoPhotoTiles(doomed), secret: true });
  const x = screen.getByRole("button", { name: "사진 삭제: 둘.jpg" });
  expect(x).toHaveAttribute("data-tip", "사진 삭제");
  fireEvent.click(x);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect([...container.querySelectorAll(".rp-ph")].map((el) => el.dataset.photoId)).toEqual(["x1", "x3"]);
  await flush();
  expect(IpcSender.photo.remove).toHaveBeenCalledWith("tx", "x2", expect.any(Function));
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ count: 1, taskId: "tx", secret: true });
  // 되돌리기: main puts it back (the row lists it again a moment later); it is no longer hidden.
  act(() => notices[0].undo());
  await flush();
  expect(IpcSender.photo.restore).toHaveBeenCalledWith([{ taskId: "tx", photoId: "x2" }], expect.any(Function));
  expect(container.querySelectorAll(".rp-ph")).toHaveLength(3);
  const error = jest.spyOn(Toast, "error").mockImplementation(() => {});
  IpcSender.photo.remove.mockImplementationOnce((_t, _p, callback) => callback({ success: false, data: { code: "SYNC_REQUIRED" } }));
  fireEvent.click(screen.getByRole("button", { name: "사진 삭제: 셋.jpg" }));
  expect(container.querySelectorAll(".rp-ph")).toHaveLength(2);
  await flush();
  expect(container.querySelectorAll(".rp-ph")).toHaveLength(3);
  expect(error).toHaveBeenCalledWith("동기화한 뒤에 다시 해 주세요.");
  error.mockRestore();
  setPhotoNoticeHandler(null);
});

test("사진 삭제 in the viewer goes on to the next photo, and closes with the last one", async () => {
  const two = { id: "tv", title: "보기", photos: [photo("v1", "첫.jpg", 1), photo("v2", "둘째.jpg", 2)] };
  function Live() {
    const { tiles } = useMemoPhotos(two);
    return <MemoPhotos task={two} tiles={tiles} />;
  }
  const store = configureStore({ reducer: { prefs: prefsReducer } });
  render(<Provider store={store}><Live /></Provider>);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "사진 크게 보기: 첫.jpg" }));
  await flush();
  const viewer = () => screen.queryByRole("dialog", { name: /사진 크게 보기/ });
  expect(viewer().querySelector(".pv-ttl")).toHaveTextContent("보기1 / 2");
  fireEvent.click(within(viewer()).getByRole("button", { name: "사진 삭제" }));
  await flush();
  expect(IpcSender.photo.remove).toHaveBeenLastCalledWith("tv", "v1", expect.any(Function));
  expect(viewer().querySelector(".pv-ttl")).toHaveTextContent("보기1 / 1");
  expect(viewer().querySelector(".pv-cap")).toHaveTextContent("둘째.jpg");
  fireEvent.click(within(viewer()).getByRole("button", { name: "사진 삭제" }));
  await flush();
  expect(viewer()).toBeNull();
});

test("pasting pictures sends them to the task, up to 8 photos in all", async () => {
  let api;
  function Probe({ value }) {
    api = useMemoPhotos(value);
    return <span data-testid="n">{api.tiles.length}</span>;
  }
  const full = { id: "t1", photos: Array.from({ length: 7 }, (_, i) => photo(`f${i}`, `${i}.jpg`, i)) };
  const prepare = jest.spyOn(require("utils/photoImage"), "preparePhoto").mockImplementation(async (file) => ({ name: file.name }));
  const warn = jest.spyOn(Toast, "warn").mockImplementation(() => {});
  render(<Probe value={full} />);
  const files = ["a.png", "b.png"].map((name) => new File([new Uint8Array([1])], name, { type: "image/png" }));
  await act(async () => { await api.paste(files); });
  expect(IpcSender.photo.add).toHaveBeenCalledWith("t1", [{ name: "a.png" }], expect.any(Function));
  expect(warn).toHaveBeenCalledWith("8장이 넘는 1장은 빼고 붙였어요.");
  expect(screen.getByTestId("n")).toHaveTextContent("8");
  await act(async () => { await api.paste(files); });
  expect(warn).toHaveBeenLastCalledWith("사진은 할 일 하나에 8장까지 붙일 수 있어요.");
  expect(IpcSender.photo.add).toHaveBeenCalledTimes(1);
  prepare.mockRestore();
  warn.mockRestore();
});
