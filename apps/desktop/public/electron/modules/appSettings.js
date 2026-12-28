// App-wide preferences that main needs (some before "ready"), stored as JSON in userData.
// Dev runs use their own userData (thread-dev), so settings never mix with the installed app.
const fs = require("node:fs");
const path = require("node:path");
const { normalPeriodReminders, MINUTE_CHOICES } = require("@thread/e2ee/src/model/reminders");
const aiCatalog = require("../ai/aiCatalog");

const DEFAULTS = Object.freeze({
  autoStart: true,
  closeToTray: true,
  hardwareAcceleration: true,
  betaUpdates: false,
  // Show the patch notes window once after an update (#99).
  showPatchNotes: true,
  // Due reminders (#91): this PC's own choice, not synced. With the start group (#109):
  // startBefore, startMinutes, startAt.
  reminders: Object.freeze(normalPeriodReminders()),
  // Photos (#114), this PC only: "이 PC에 사본 저장" (plain copies of non-secret tasks' photos),
  // its folder ("" = the default, Pictures\Thread) and "AI가 읽은 사진도 붙이기".
  photoCopy: true,
  photoFolder: "",
  photoAttachAi: false,
  // The quick add's AI mode (#114.5), this PC only: the company, each company's model, "추가 전에
  // 확인" and whether the first-time notice was shown. The API keys are per account (the vault's
  // ai-keys.json), not here.
  aiProvider: "openai",
  aiModels: aiCatalog.DEFAULT_MODELS,
  aiConfirm: true,
  aiNoticeSeen: false,
  // Whether AI apps on this PC may come in at all (#117). Changed only by setAgentAccess.
  agentAccess: false,
  // Not here: the lock-screen skip at start (#111) is per account, a mark in its vault folder.
});

function settingsFile(app) {
  return path.join(app.getPath("userData"), "app-settings.json");
}

function sanitize(raw) {
  const value = { ...DEFAULTS };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const key of Object.keys(DEFAULTS))
      if (typeof DEFAULTS[key] === "boolean" && typeof raw[key] === "boolean") value[key] = raw[key];
  }
  value.reminders = normalPeriodReminders(raw?.reminders);
  if (validFolder(raw?.photoFolder)) value.photoFolder = raw.photoFolder;
  if (aiCatalog.isProvider(raw?.aiProvider)) value.aiProvider = raw.aiProvider;
  value.aiModels = { ...aiCatalog.DEFAULT_MODELS };
  for (const provider of aiCatalog.PROVIDERS)
    if (aiCatalog.validModel(raw?.aiModels?.[provider])) value.aiModels[provider] = raw.aiModels[provider];
  return value;
}

// The photo copy folder: "" (the default) or an absolute local path without control characters,
// at most 1024 characters. Network (UNC) and device paths are refused: writing there would let a
// changed setting send this PC's sign-in to another host. On Windows a name ending in "." or " "
// or holding ":" past the drive is refused too: Windows trims the end (so "x.cmd." names the file
// x.cmd, which opening the folder would run) and ":" names a stream. Whether it can be written is
// checked when copies are written; photo/folder "open" checks it is a real folder.
function validFolder(value) {
  if (value === "") return true;
  if (typeof value !== "string" || value.length > 1024 || /[\u0000-\u001f"<>|?*]/.test(value)) return false;
  if (process.platform === "win32") {
    if (!/^[A-Za-z]:\\/.test(value) || value.slice(2).includes(":")) return false;
    if (value.slice(3).split("\\").some((segment) => /[. ]$/.test(segment))) return false;
  } else if (!value.startsWith("/") || value.startsWith("//")) return false;
  return path.isAbsolute(value) && path.normalize(value) === value;
}

// Synchronous so startup can decide hardware acceleration before the app is ready.
function loadSettings(app) {
  try {
    const stat = fs.statSync(settingsFile(app));
    if (!stat.isFile() || stat.size > 16 * 1024) return { ...DEFAULTS };
    return sanitize(JSON.parse(fs.readFileSync(settingsFile(app), "utf8")));
  } catch {
    return { ...DEFAULTS };
  }
}

// A reminders value: the four end keys, and the start keys (#109) or none of them (an older
// value keeps this PC's start choices).
const END_KEYS = "before,due,enabled,minutes", START_KEYS = "startAt,startBefore,startMinutes";
function validReminders(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort().join(",");
  if (keys !== END_KEYS && keys !== [...END_KEYS.split(","), ...START_KEYS.split(",")].sort().join(",")) return false;
  return ["before", "due", "enabled"].every((k) => typeof value[k] === "boolean") && MINUTE_CHOICES.includes(value.minutes) &&
    (!("startMinutes" in value) || (["startBefore", "startAt"].every((k) => typeof value[k] === "boolean") && MINUTE_CHOICES.includes(value.startMinutes)));
}

// Some of the companies' models: { openai?: name, anthropic?: name, google?: name }.
function validModels(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => aiCatalog.isProvider(key) && aiCatalog.validModel(value[key]));
}

function validatePatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw Error("INVALID_SETTINGS");
  const keys = Object.keys(patch);
  // agentAccess needs a check of the user first, which only agent/switch makes (setAgentAccess).
  if (!keys.length || keys.includes("agentAccess") || keys.some((key) => !(key in DEFAULTS) || (key === "reminders" ? !validReminders(patch[key]) :
    key === "photoFolder" ? !validFolder(patch[key]) : key === "aiProvider" ? !aiCatalog.isProvider(patch[key]) :
    key === "aiModels" ? !validModels(patch[key]) : typeof patch[key] !== "boolean")))
    throw Error("INVALID_SETTINGS");
  return patch;
}

function saveSettings(app, current, patch) {
  validatePatch(patch);
  return writeSettings(app, { ...current, ...patch, ...(patch.reminders && { reminders: { ...current?.reminders, ...patch.reminders } }),
    ...(patch.aiModels && { aiModels: { ...current?.aiModels, ...patch.aiModels } }) });
}
function writeSettings(app, value) {
  const next = sanitize(value);
  const file = settingsFile(app);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
  return next;
}

// Process-wide current value: initialized once at startup, updated through update().
let current = null;
let launched = null;
let boundApp = null;
function initSettings(app) {
  boundApp = app;
  current = loadSettings(app);
  launched = { ...current };
  return current;
}
function getSettings() {
  const value = current || DEFAULTS;
  return { ...value, aiModels: { ...value.aiModels } };
}
// Hardware acceleration only changes on the next launch.
function restartRequired() {
  return !!launched && launched.hardwareAcceleration !== getSettings().hardwareAcceleration;
}
function updateSettings(patch) {
  if (!boundApp) throw Error("SETTINGS_NOT_READY");
  current = saveSettings(boundApp, getSettings(), patch);
  return getSettings();
}
// The switch of 설정 > 앱 연결 (#117), for agentService.js alone.
function setAgentAccess(on) {
  if (!boundApp) throw Error("SETTINGS_NOT_READY");
  current = writeSettings(boundApp, { ...getSettings(), agentAccess: on === true });
  return getSettings();
}

module.exports = { DEFAULTS, loadSettings, saveSettings, sanitize, validatePatch, validFolder, initSettings, getSettings, updateSettings, setAgentAccess, restartRequired };
