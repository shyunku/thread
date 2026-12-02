import { FULL_MAX, FULL_SIDE, PREVIEW_SIDE, checkInput, checkPicture, chooseFull, fitSize, pastedImages, photoName, preparePhoto } from "./photoImage";
import Task from "../objects/Task";

// Task photos (#114): what the renderer prepares before main encrypts it. The canvas is mocked;
// the sizes and the encoding choice are what is checked.
afterEach(() => { jest.restoreAllMocks(); delete global.createImageBitmap; delete HTMLCanvasElement.prototype.toBlob; });

const fakeBlob = (type, size) => ({ type, size, arrayBuffer: async () => new ArrayBuffer(size) });
function canvas({ png = 500, jpeg = [400], preview = 20000 } = {}) {
  const drawn = [];
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
    const target = this;
    return { fillRect: jest.fn(), drawImage: (_b, _x, _y, w, h) => drawn.push([target, w, h]), set fillStyle(_v) {}, set imageSmoothingQuality(_v) {} };
  });
  const jpegs = [...jpeg];
  HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
    if (type === "image/png") return callback(fakeBlob(type, png));
    if (this.width <= PREVIEW_SIDE && this.height <= PREVIEW_SIDE && quality === 0.6) return callback(fakeBlob(type, preview));
    callback(fakeBlob(type, jpegs.length > 1 ? jpegs.shift() : jpegs[0]));
  };
  return drawn;
}

test("sizes: the long side fits, small images keep their size", () => {
  expect(fitSize(4000, 3000, FULL_SIDE)).toEqual({ width: 2560, height: 1920 });
  expect(fitSize(1200, 3600, FULL_SIDE)).toEqual({ width: 853, height: 2560 });
  expect(fitSize(800, 600, FULL_SIDE)).toEqual({ width: 800, height: 600 });
  expect(fitSize(4000, 3000, PREVIEW_SIDE)).toEqual({ width: 320, height: 240 });
  expect(fitSize(100, 40000, PREVIEW_SIDE)).toEqual({ width: 1, height: 320 });
});

test("input checks: type, file size and picture size", () => {
  expect(checkInput({ type: "image/svg+xml", size: 10 })).toBe("PHOTO_UNSUPPORTED");
  expect(checkInput({ type: "image/heic", size: 10 })).toBe("PHOTO_UNSUPPORTED");
  expect(checkInput({ type: "image/png", size: 0 })).toBe("PHOTO_UNSUPPORTED");
  expect(checkInput({ type: "image/png", size: 41 * 1024 * 1024 })).toBe("PHOTO_TOO_LARGE");
  expect(checkInput({ type: "image/webp", size: 10 })).toBe(null);
  expect(checkPicture(16385, 10)).toBe("PHOTO_TOO_LARGE");
  expect(checkPicture(9000, 9000)).toBe("PHOTO_TOO_LARGE");
  expect(checkPicture(4000, 3000)).toBe(null);
  expect(checkPicture(0, 10)).toBe("PHOTO_UNSUPPORTED");
});

test("PNG stays PNG only for a PNG source when it is not larger than the JPEG", () => {
  const png = fakeBlob("image/png", 100), jpeg = fakeBlob("image/jpeg", 200);
  expect(chooseFull({ sourceType: "image/png", png, jpeg })).toBe(png);
  expect(chooseFull({ sourceType: "image/png", png: fakeBlob("image/png", 300), jpeg })).toBe(jpeg);
  expect(chooseFull({ sourceType: "image/jpeg", png, jpeg })).toBe(jpeg);
  expect(chooseFull({ sourceType: "image/png", png: fakeBlob("image/png", FULL_MAX + 1), jpeg: fakeBlob("image/jpeg", FULL_MAX + 2) }).type).toBe("image/jpeg");
});

test("names: the file's own, else a dated one for a pasted screenshot", () => {
  const now = new Date(2026, 11, 2, 15, 4, 5);
  expect(photoName({ name: "영수증.jpg" }, now)).toBe("영수증.jpg");
  expect(photoName({ name: "image.png" }, now)).toBe("사진 2026-12-02 150405");
  expect(photoName({}, now)).toBe("사진 2026-12-02 150405");
});

test("a screenshot: PNG when smaller, a 320px preview, the bitmap always closed", async () => {
  const bitmap = { width: 3840, height: 2160, close: jest.fn() };
  global.createImageBitmap = jest.fn().mockResolvedValue(bitmap);
  canvas({ png: 300000, jpeg: [400000] });
  const result = await preparePhoto(new File(["x"], "image.png", { type: "image/png" }), { now: new Date(2026, 11, 2) });
  expect(global.createImageBitmap).toHaveBeenCalledWith(expect.any(File), { imageOrientation: "from-image" });
  expect(result.full).toMatchObject({ mime: "image/png", width: 2560, height: 1440 });
  expect(result.full.bytes).toBeInstanceOf(Uint8Array);
  expect(result.full.bytes.length).toBe(300000);
  expect(result.preview).toMatchObject({ mime: "image/jpeg", width: 320, height: 180 });
  expect(result.name).toBe("사진 2026-12-02 000000");
  expect(bitmap.close).toHaveBeenCalledTimes(1);
});

test("a photo: JPEG, quality steps down past the size limit; too large and broken files are refused", async () => {
  const bitmap = { width: 2000, height: 1500, close: jest.fn() };
  global.createImageBitmap = jest.fn().mockResolvedValue(bitmap);
  canvas({ jpeg: [FULL_MAX + 10, FULL_MAX + 5, 5000000] });
  const result = await preparePhoto(new File(["x"], "IMG_1.jpg", { type: "image/jpeg" }));
  expect(result.full).toMatchObject({ mime: "image/jpeg", width: 2000, height: 1500 });
  expect(result.full.bytes.length).toBe(5000000);
  global.createImageBitmap = jest.fn().mockResolvedValue({ width: 20000, height: 100, close: jest.fn() });
  await expect(preparePhoto(new File(["x"], "wide.png", { type: "image/png" }))).rejects.toThrow("PHOTO_TOO_LARGE");
  global.createImageBitmap = jest.fn().mockRejectedValue(new Error("decode"));
  await expect(preparePhoto(new File(["x"], "bad.png", { type: "image/png" }))).rejects.toThrow("PHOTO_UNSUPPORTED");
  await expect(preparePhoto(new File(["x"], "a.svg", { type: "image/svg+xml" }))).rejects.toThrow("PHOTO_UNSUPPORTED");
});

test("pasted images: only image files from the clipboard", () => {
  const png = new File(["x"], "a.png", { type: "image/png" });
  const items = [{ kind: "file", type: "image/png", getAsFile: () => png }, { kind: "string", type: "text/plain" }, { kind: "file", type: "application/pdf", getAsFile: () => null }];
  expect(pastedImages({ items })).toEqual([png]);
  expect(pastedImages(null)).toEqual([]);
});

test("Task keeps the photos main sends (no keys) and sends them back for a restore", () => {
  const photos = [{ id: "a".repeat(32), mime: "image/jpeg", width: 10, height: 10, size: 5, name: "a.jpg", added_at: 1 }, null, { bogus: true }];
  const task = Task.fromEntity({ tid: "t", title: "T", photos });
  expect(task.photos).toEqual([photos[0]]);
  expect(task.toEntity().photos).toEqual([photos[0]]);
  expect(Task.fromEntity({ tid: "u", title: "U" }).photos).toEqual([]);
  expect(new Task("new").toEntity().photos).toEqual([]);
});
