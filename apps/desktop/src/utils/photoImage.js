// Prepares a pasted image for a task photo (#114), in the renderer: decoding happens here, in the
// sandboxed renderer, never in main. Every image is decoded and drawn again, which also drops
// its metadata (location, camera) and applies its orientation.
// - full: long side at most FULL_SIDE (smaller images keep their size). JPEG at FULL_QUALITY on a
//   white background; a PNG source (screenshots) stays PNG when that is not larger than the
//   JPEG (sharp text, flat colours). Over FULL_MAX the JPEG quality steps down.
// - preview: long side PREVIEW_SIDE, JPEG at PREVIEW_QUALITY: list chips, grids, the gallery,
//   and all that is left of a photo after its full image expires.
// The result goes to IpcSender.photo.add / stage as {name, full, preview} with
// {bytes (Uint8Array), mime, width, height} each; main checks the headers again.
export const FULL_SIDE = 2560;
export const PREVIEW_SIDE = 320;
export const FULL_QUALITY = 0.86;
export const PREVIEW_QUALITY = 0.6;
// Encrypted blobs are at most 8 MiB (header, nonce and tag included).
export const FULL_MAX = 8 * 1024 * 1024 - 64;
export const PREVIEW_MAX = 512 * 1024;
// What may be pasted: the file and the decoded picture.
export const INPUT_MAX_BYTES = 40 * 1024 * 1024;
export const INPUT_MAX_SIDE = 16384;
export const INPUT_MAX_PIXELS = 64 * 1000 * 1000;
export const INPUT_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/avif"];

// Size that fits `side` on the long side; never larger than the source.
export function fitSize(width, height, side) {
  const scale = Math.min(1, side / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// PHOTO_UNSUPPORTED / PHOTO_TOO_LARGE for what cannot be a photo, else null.
export function checkInput(file) {
  if (!file || !INPUT_TYPES.includes(file.type)) return "PHOTO_UNSUPPORTED";
  if (!(file.size > 0)) return "PHOTO_UNSUPPORTED";
  if (file.size > INPUT_MAX_BYTES) return "PHOTO_TOO_LARGE";
  return null;
}
export function checkPicture(width, height) {
  if (!(width >= 1 && height >= 1)) return "PHOTO_UNSUPPORTED";
  if (width > INPUT_MAX_SIDE || height > INPUT_MAX_SIDE || width * height > INPUT_MAX_PIXELS) return "PHOTO_TOO_LARGE";
  return null;
}

// Which full image to keep: PNG only for a PNG source when it is not larger than the JPEG and
// fits; otherwise the JPEG.
export function chooseFull({ sourceType, png, jpeg }) {
  if (sourceType === "image/png" && png && png.size <= FULL_MAX && (!jpeg || png.size <= jpeg.size)) return png;
  return jpeg;
}

// The name to show: the pasted file's, else "사진 <time>" (a screenshot has none).
export function photoName(file, now = new Date()) {
  const raw = typeof file?.name === "string" ? file.name.trim() : "";
  if (raw && raw !== "image.png") return raw;
  const p = (n) => String(n).padStart(2, "0");
  return `사진 ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

const toBlob = (canvas, type, quality) =>
  new Promise((resolve) => canvas.toBlob((result) => resolve(result), type, quality));

function draw(bitmap, size, opaque) {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw Error("PHOTO_UNSUPPORTED");
  if (opaque) {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, size.width, size.height);
  }
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  return canvas;
}

async function part(blob, size) {
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type, width: size.width, height: size.height };
}

// File (or Blob with a type) -> {name, full, preview}. Throws PHOTO_UNSUPPORTED / PHOTO_TOO_LARGE.
export async function preparePhoto(file, { now = new Date() } = {}) {
  const refused = checkInput(file);
  if (refused) throw Error(refused);
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw Error("PHOTO_UNSUPPORTED");
  }
  try {
    const tooBig = checkPicture(bitmap.width, bitmap.height);
    if (tooBig) throw Error(tooBig);
    const fullSize = fitSize(bitmap.width, bitmap.height, FULL_SIDE);
    let jpeg = null;
    const opaque = draw(bitmap, fullSize, true);
    for (const quality of [FULL_QUALITY, 0.75, 0.6, 0.45]) {
      jpeg = await toBlob(opaque, "image/jpeg", quality);
      if (jpeg && jpeg.size <= FULL_MAX) break;
    }
    const png = file.type === "image/png" ? await toBlob(draw(bitmap, fullSize, false), "image/png") : null;
    const full = chooseFull({ sourceType: file.type, png, jpeg });
    if (!full || full.size > FULL_MAX) throw Error("PHOTO_TOO_LARGE");
    const previewSize = fitSize(bitmap.width, bitmap.height, PREVIEW_SIDE);
    const preview = await toBlob(draw(bitmap, previewSize, true), "image/jpeg", PREVIEW_QUALITY);
    if (!preview || preview.size > PREVIEW_MAX) throw Error("PHOTO_TOO_LARGE");
    return { name: photoName(file, now), full: await part(full, fullSize), preview: await part(preview, previewSize) };
  } finally {
    bitmap.close?.();
  }
}

// The image files in a paste (Ctrl V): clipboard files and image items.
export function pastedImages(clipboardData) {
  const files = [];
  for (const item of Array.from(clipboardData?.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files;
}
