const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const execute = promisify(execFile);
// What Windows says above its question, in the app's own language. One line, or the helper refuses it.
const REASON = "Thread에서 본인 확인이 필요해요.", LONGEST = 200;
const oneLine = (text) => [...String(text ?? "").replace(/[\p{C}\p{Z}]+/gu, " ").trim()].slice(0, LONGEST).join("") || REASON;
function createOSAuth({ app, systemPreferences, platform = process.platform, resourcesPath = process.resourcesPath }) {
  let busy = false;
  const helper = app.isPackaged ? path.join(resourcesPath, "resources/native/thread-auth.exe")
    : path.resolve(__dirname, "../../resources/native/thread-auth.exe");
  // One unlock asks several times in a row; reuse the answer briefly (#98.5).
  let checked = null;
  async function availability() {
    if (checked && Date.now() - checked.at < 30000) return checked.value;
    const value = await check();
    checked = { at: Date.now(), value };
    return value;
  }
  async function check() {
    if (platform === "darwin") return !!systemPreferences.canPromptTouchID();
    if (platform !== "win32" || !fs.existsSync(helper)) return false;
    try {
      const result = await execute(helper, ["check"], { windowsHide: true, timeout: 10000, maxBuffer: 1024 });
      return result.stdout.trim() === "available";
    } catch { return false; }
  }
  // window: the one that asks and gets the question in front of it. reason: why, for the user.
  async function verify(window, reason) {
    if (busy) throw Error("OS_AUTH_BUSY");
    if (!window || window.isDestroyed() || !window.isFocused()) throw Error("OS_AUTH_WINDOW_REQUIRED");
    busy = true;
    try {
      if (!await availability()) throw Error("OS_AUTH_UNAVAILABLE");
      if (platform === "darwin") {
        try { await systemPreferences.promptTouchID(oneLine(reason)); }
        catch { throw Error("OS_AUTH_CANCELLED"); }
        if (window.isDestroyed()) throw Error("OS_AUTH_CANCELLED");
        return true;
      }
      const handle = window.getNativeWindowHandle();
      if (handle.length !== 8) throw Error("OS_AUTH_UNSUPPORTED_ARCH");
      const challenge = randomBytes(32).toString("hex");
      let response;
      try {
        response = await execute(helper, ["verify", handle.readBigUInt64LE().toString(16), String(process.pid), challenge, oneLine(reason)],
          { windowsHide: true, timeout: 60000, maxBuffer: 1024 });
      } catch { throw Error("OS_AUTH_FAILED"); }
      if (window.isDestroyed() || response.stdout.trim() !== "verified:" + challenge) throw Error("OS_AUTH_CANCELLED");
      return true;
    } finally { busy = false; }
  }
  return { availability, verify };
}
module.exports = { createOSAuth };
