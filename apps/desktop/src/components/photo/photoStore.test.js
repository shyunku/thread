import { act, render } from "@testing-library/react";
import IpcSender from "utils/IpcSender";
import {
  pastedPhotoFiles, photoCall, photoErrorText, photoSize, prepareImages, putPhotoState, setPhotoSecretSession, taskQueue,
  usePhotoCount,
} from "./photoStore";

const clipboard = (files, text = "") => ({
  items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
  getData: (type) => (type === "text/plain" || type === "text" ? text : ""),
});
const png = (name = "a.png") => new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });

afterEach(() => { delete IpcSender.photo; });

test("sizes read as the mock writes them", () => {
  expect(photoSize(210 * 1024)).toBe("210KB");
  expect(photoSize(1.2 * 1024 * 1024)).toBe("1.2MB");
  expect(photoSize(16481 * 1024)).toBe("16.1MB");
  expect(photoSize(1024 * 1024 * 1024)).toBe("1GB");
  expect(photoSize(300)).toBe("1KB");
  expect(photoSize(0)).toBe("0KB");
});

test("a paste is a picture paste only when it carries no text", () => {
  const file = png();
  expect(pastedPhotoFiles(clipboard([file]))).toEqual([file]);
  expect(pastedPhotoFiles(clipboard([file], "표 내용"))).toEqual([]);
  expect(pastedPhotoFiles(clipboard([], "글"))).toEqual([]);
  expect(pastedPhotoFiles(null)).toEqual([]);
});

test("prepareImages keeps what decoded and names the first refusal", async () => {
  const prepare = jest.fn(async (file) => {
    if (file.name === "bad.png") throw Error("PHOTO_TOO_LARGE");
    return { name: file.name };
  });
  const result = await prepareImages([png("a.png"), png("bad.png"), png("b.png")], prepare);
  expect(result).toEqual({ images: [{ name: "a.png" }, { name: "b.png" }], refused: "PHOTO_TOO_LARGE" });
  expect(photoErrorText("PHOTO_LIMIT")).toBe("사진은 할 일 하나에 8장까지 붙일 수 있어요.");
  expect(photoErrorText("WHATEVER", "기본")).toBe("기본");
});

test("photoCall answers the data, a refusal's code, or PHOTO_UNAVAILABLE without the bridge", async () => {
  await expect(photoCall("usage")).rejects.toThrow("PHOTO_UNAVAILABLE");
  IpcSender.photo = {
    usage: (callback) => callback({ success: true, data: { used: 1 } }),
    add: (_taskId, _images, callback) => callback({ success: false, data: { code: "PHOTO_LIMIT" } }),
  };
  await expect(photoCall("usage")).resolves.toEqual({ used: 1 });
  await expect(photoCall("add", "t", [])).rejects.toThrow("PHOTO_LIMIT");
});

test("upload states merge, keep the photo details a locked event leaves out, and go on removed", () => {
  const photo = { id: "q1", name: "칠판.jpg", added_at: 2 };
  putPhotoState({ photoId: "q1", taskId: "tq", state: "uploading", progress: 0.3, photo });
  putPhotoState({ photoId: "q0", taskId: "tq", state: "failed", code: "BLOB_UNAVAILABLE", photo: { id: "q0", added_at: 1 } });
  putPhotoState({ photoId: "q1", taskId: "tq", state: "uploading" });
  expect(taskQueue("tq").map((v) => [v.photoId, v.state, v.progress, v.photo?.name])).toEqual([
    ["q0", "failed", undefined, undefined],
    ["q1", "uploading", 0.3, "칠판.jpg"],
  ]);
  putPhotoState({ photoId: "q1", taskId: "tq", state: "quota" });
  expect(taskQueue("tq")[1]).toMatchObject({ state: "quota", progress: undefined });
  putPhotoState({ photoId: "q0", state: "removed" });
  putPhotoState({ photoId: "q1", state: "removed" });
  expect(taskQueue("tq")).toEqual([]);
});

test("a row's photo count adds the ones still uploading, not the ones listed", () => {
  let count = null;
  function Probe({ photos }) {
    count = usePhotoCount("tc", photos);
    return null;
  }
  const { rerender } = render(<Probe photos={[{ id: "r1" }]} />);
  expect(count).toBe(1);
  act(() => putPhotoState({ photoId: "r2", taskId: "tc", state: "uploading", photo: { id: "r2" } }));
  expect(count).toBe(2);
  // Done and listed now: counted once.
  act(() => putPhotoState({ photoId: "r2", taskId: "tc", state: "done" }));
  rerender(<Probe photos={[{ id: "r1" }, { id: "r2" }]} />);
  expect(count).toBe(2);
  act(() => putPhotoState({ photoId: "r2", state: "removed" }));
});

test("the secret session goes to main", async () => {
  const secretSession = jest.fn((unlocked, callback) => callback({ success: true, data: { unlocked } }));
  IpcSender.photo = { secretSession, states: (callback) => callback({ success: true, data: [] }) };
  setPhotoSecretSession(true);
  setPhotoSecretSession(false);
  expect(secretSession.mock.calls.map((c) => c[0])).toEqual([true, false]);
});

test("deletePhotos hides at once, sends each, and its undo puts back only what went; a refused undo hides again and says so", async () => {
  const Toast = require("molecules/Toast").default;
  const error = jest.spyOn(Toast, "error").mockImplementation(() => {});
  const { deletePhotos, isPhotoHidden, setPhotoNoticeHandler } = require("./photoStore");
  const settle = jest.fn();
  let info = null;
  setPhotoNoticeHandler((value) => { info = value; return settle; });
  IpcSender.photo = {
    remove: jest.fn((taskId, _p, callback) => callback(taskId === "locked" ? { success: false, data: { code: "SECRET_LOCKED" } } : { success: true, data: true })),
    restore: jest.fn((items, callback) => callback({ success: true, data: { restored: [items[0]], failed: [{ ...items[1], code: "ENTITY_DELETED" }] } })),
  };
  const pending = deletePhotos([{ taskId: "da", photoId: "d1" }, { taskId: "db", photoId: "d2" }, { taskId: "locked", photoId: "d3" }], { count: 3 });
  expect(isPhotoHidden("da", "d1")).toBe(true);
  expect(info).toMatchObject({ count: 3, taskId: "da", secret: false });
  const deleted = await pending;
  expect(deleted).toEqual([{ taskId: "da", photoId: "d1" }, { taskId: "db", photoId: "d2" }]);
  expect(isPhotoHidden("locked", "d3")).toBe(false);
  expect(error).toHaveBeenCalledWith("비밀 카테고리 잠금을 풀어야 해요.");
  expect(settle).toHaveBeenCalledWith(true);
  info.undo();
  await Promise.resolve(); await Promise.resolve();
  expect(IpcSender.photo.restore).toHaveBeenCalledWith(deleted, expect.any(Function));
  expect(isPhotoHidden("da", "d1")).toBe(false);
  expect(isPhotoHidden("db", "d2")).toBe(true);
  expect(error).toHaveBeenLastCalledWith("지워진 할 일이에요.");
  setPhotoNoticeHandler(null);
  error.mockRestore();
});
