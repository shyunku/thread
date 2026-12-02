// The quick add's AI mode in main (#114.5): 설정 > AI (company, model, the API key per account),
// the key check, the request that turns a note and its photos into tasks, and the QR that moves
// the key to another device of the account. Requests go from this PC straight to the company's
// official host (aiProviders.js). The renderer never gets a key: it sees the company, the model,
// whether a key is kept, a masked hint and the check's result.
// Nothing here logs: not the note, the photos, the answer, the key or an error's text; failures
// reach the renderer as AI_* codes only.
const fs = require("node:fs");
const catalog = require("./aiCatalog");
const prompt = require("./aiPrompt");
const { PROVIDER, HOSTS, allowedURL } = require("./aiProviders");
const transfer = require("./aiTransfer");

// Codes the renderer may see; anything else is AI_FAILED.
const CODES = new Set([
  "AI_NO_TASK", "AI_KEY_MISSING", "AI_KEY_INVALID", "AI_KEY_FORMAT", "AI_FORBIDDEN", "AI_QUOTA", "AI_RATE_LIMIT", "AI_MODEL_NOT_FOUND",
  "AI_NETWORK", "AI_TIMEOUT", "AI_CANCELLED", "AI_UNAVAILABLE", "AI_REFUSED", "AI_BAD_RESPONSE", "AI_BAD_REQUEST", "AI_TOO_LARGE",
  "AI_QR_DAMAGED", "AI_QR_OTHER_ACCOUNT", "AI_QR_EXPIRED", "AI_QR_KEY_REFRESH", "AI_QR_UNAVAILABLE",
  "INVALID_AI_INPUT", "INVALID_AI_ACTION", "INVALID_SETTINGS", "VAULT_LOCKED", "KEYSTORE_UNAVAILABLE",
]);
const ACTIONS = ["settings", "key", "extract", "cancel", "transfer"];
const TIMEOUT = 60000, CHECK_TIMEOUT = 15000;
const TEXT_MAX = 4000, PHOTO_MAX = 8, KEYS_FILE_MAX = 64 * 1024, ANSWER_MAX = 8 * 1024 * 1024;
const HEX = /^[0-9a-f]{32}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

// A company's answer read in full, at most ANSWER_MAX bytes, as a new Response for the caller (the
// plain request or the SDK). A longer one is cut off with Error AI_ANSWER_TOO_LARGE.
async function capped(response) {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > ANSWER_MAX) {
    try { await response.body?.cancel(); } catch { /* gone anyway */ }
    throw Error("AI_ANSWER_TOO_LARGE");
  }
  const parts = [];
  let total = 0;
  const reader = response.body?.getReader?.();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > ANSWER_MAX) {
        try { await reader.cancel(); } catch { /* gone anyway */ }
        throw Error("AI_ANSWER_TOO_LARGE");
      }
      parts.push(Buffer.from(value));
    }
  }
  const empty = [101, 103, 204, 205, 304].includes(response.status);
  return new Response(empty ? null : Buffer.concat(parts), { status: response.status, statusText: response.statusText, headers: response.headers });
}

// "sk-proj-••••••••••••••••••••7Qx2": the key's kind and its last four characters.
function keyHint(key) {
  const prefix = /^(sk-proj-|sk-ant-[a-z]+\d*-|sk-|AIza)/.exec(key)?.[1] ?? "";
  return `${prefix}${"•".repeat(20)}${key.length > prefix.length + 8 ? key.slice(-4) : ""}`;
}

// The renderer's extract input: { text, stageIds }.
function validInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("INVALID_AI_INPUT");
  const text = typeof input.text === "string" ? input.text.trim() : "";
  const stageIds = input.stageIds ?? [];
  if (text.length > TEXT_MAX || !Array.isArray(stageIds) || stageIds.length > PHOTO_MAX || stageIds.some((id) => typeof id !== "string" || !HEX.test(id)))
    throw Error("INVALID_AI_INPUT");
  if (!text && !stageIds.length) throw Error("AI_NO_TASK");
  return { text, stageIds: [...new Set(stageIds)] };
}

class AiService {
  constructor(workspace, options = {}) {
    this.workspace = workspace;
    this.options = options;
    this.running = null; // { id, controller, timedOut }
    this.checking = new Set(); // companies whose key is being checked
  }
  runtime() { return this.workspace.runtime(); }
  fetcher() { return this.options.fetch || this.runtime().aiFetch || globalThis.fetch; }
  settings() { return this.runtime().aiSettings?.() ?? require("../modules/appSettings").getSettings(); }
  saveSettings(patch) {
    const save = this.runtime().updateAiSettings;
    return save ? save(patch) : require("../modules/appSettings").updateSettings(patch);
  }
  // The open vault of the signed-in account (the keys are kept per account).
  current() {
    const w = this.workspace, entry = w.active;
    if (!entry || !entry.unlocked || entry.uid !== w.runtime().getAccount()) throw Error("VAULT_LOCKED");
    return entry;
  }

  /* ---------------- keys: <vault>/ai-keys.json ---------------- */
  // { version: 1, keys: { <company>: { envelope (OS-protected, base64), hint, check: "ok" | "bad" | null } } }
  readKeys(entry) {
    try {
      const file = entry.vault.aiKeyFile(), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > KEYS_FILE_MAX) return {};
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (data?.version !== 1 || !data.keys || typeof data.keys !== "object" || Array.isArray(data.keys)) return {};
      const keys = {};
      for (const provider of catalog.PROVIDERS) {
        const r = data.keys[provider];
        if (r && typeof r.envelope === "string" && r.envelope.length <= 24000) keys[provider] = { envelope: r.envelope, hint: typeof r.hint === "string" ? r.hint : "", check: r.check === "ok" || r.check === "bad" ? r.check : null };
      }
      return keys;
    } catch { return {}; }
  }
  writeKeys(entry, keys) {
    const file = entry.vault.aiKeyFile(), temp = `${file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: 1, keys }), { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  context(entry, provider) { return { environment: this.runtime().environment, accountId: entry.uid, purpose: `ai-key:${provider}` }; }
  protector() {
    const p = this.runtime().protector;
    if (!p?.protectSecret) throw Error("KEYSTORE_UNAVAILABLE");
    return p;
  }
  // The company's key as text, or null when none is kept (or it no longer opens here).
  keyOf(entry, provider) {
    const record = this.readKeys(entry)[provider];
    if (!record) return null;
    let secret;
    try {
      secret = this.protector().unprotectSecret(Buffer.from(record.envelope, "base64"), this.context(entry, provider));
      const key = secret.toString("utf8");
      return transfer.validKey(key) ? key : null;
    } catch { return null; } finally { secret?.fill(0); }
  }
  storeKey(entry, provider, key) {
    if (!catalog.isProvider(provider)) throw Error("INVALID_AI_INPUT");
    const keys = this.readKeys(entry);
    if (key === "") delete keys[provider];
    else {
      if (!transfer.validKey(key)) throw Error("AI_KEY_FORMAT");
      const secret = Buffer.from(key, "utf8");
      let envelope;
      try { envelope = this.protector().protectSecret(secret, this.context(entry, provider)); }
      catch (error) { throw Error(/^KEYSTORE_/.test(error?.message) ? "KEYSTORE_UNAVAILABLE" : "AI_KEY_FORMAT"); }
      finally { secret.fill(0); }
      keys[provider] = { envelope: envelope.toString("base64"), hint: keyHint(key), check: null };
    }
    this.writeKeys(entry, keys);
  }
  // The check's result next to the key it was made with (a key changed meanwhile keeps its own).
  markCheck(entry, provider, check, envelope) {
    try {
      const keys = this.readKeys(entry), record = keys[provider];
      if (!record || (envelope && record.envelope !== envelope) || record.check === check) return;
      record.check = check;
      this.writeKeys(entry, keys);
    } catch { /* the result is shown again on the next check */ }
  }

  /* ---------------- settings view ---------------- */
  view() {
    const s = this.settings();
    let stored = {}, locked = false;
    try { stored = this.readKeys(this.current()); } catch { locked = true; }
    const keys = {};
    for (const provider of catalog.PROVIDERS) {
      const r = stored[provider];
      keys[provider] = { hasKey: !!r, hint: r?.hint ?? "", check: this.checking.has(provider) ? "checking" : r?.check ?? null };
    }
    return {
      provider: s.aiProvider, models: { ...s.aiModels }, confirm: s.aiConfirm !== false, noticeSeen: s.aiNoticeSeen === true,
      attachPhotos: s.photoAttachAi === true, catalog: catalog.CATALOG, names: catalog.NAMES, keys, locked,
    };
  }
  // patch: { provider?, models?: { <company>: name }, confirm?, noticeSeen? }.
  setSettings(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw Error("INVALID_SETTINGS");
    const map = { provider: "aiProvider", models: "aiModels", confirm: "aiConfirm", noticeSeen: "aiNoticeSeen" }, next = {};
    for (const [key, value] of Object.entries(patch)) {
      if (!map[key]) throw Error("INVALID_SETTINGS");
      next[map[key]] = value;
    }
    try { this.saveSettings(next); } catch { throw Error("INVALID_SETTINGS"); }
    return this.view();
  }

  /* ---------------- requests ---------------- */
  // The one way out to a company, for the plain HTTPS calls and the Anthropic SDK alike: only the
  // company's fixed host (aiProviders.HOSTS), no redirects, no cache, an answer of at most
  // ANSWER_MAX bytes (read here, then handed on as a new Response). allowHeader(name): the
  // request headers that may go (null: all of the caller's). Errors: AI_BLOCKED_HOST,
  // AI_ANSWER_TOO_LARGE, or the fetch's own (network, abort).
  guardedFetch(api) {
    const base = this.fetcher(), allowHeader = api.allowHeader ?? null;
    return async (url, init = {}) => {
      const href = typeof url === "string" ? url : url instanceof URL ? url.href : url?.url;
      if (!allowedURL(href) || new URL(href).hostname !== (api.host ?? HOSTS[api.name])) throw Error("AI_BLOCKED_HOST");
      const headers = {};
      new Headers(init.headers ?? {}).forEach((value, name) => { if (!allowHeader || allowHeader(name)) headers[name] = value; });
      const response = await base(href, { method: init.method ?? "GET", headers, body: init.body, signal: init.signal, redirect: "error", cache: "no-store" });
      return capped(response);
    };
  }
  // One plain HTTPS request (OpenAI, Google): the parsed JSON answer, or Error with an AI_* code.
  async send(api, { url, init }, signal, run) {
    let response;
    try {
      response = await this.guardedFetch(api)(url, { ...init, signal });
    } catch (error) {
      if (error?.message === "AI_BLOCKED_HOST") throw Error("AI_BAD_REQUEST");
      if (run?.timedOut) throw Error("AI_TIMEOUT");
      if (signal?.aborted) throw Error("AI_CANCELLED");
      if (error?.message === "AI_ANSWER_TOO_LARGE") throw Error("AI_BAD_RESPONSE");
      throw Error("AI_NETWORK");
    }
    let body = null;
    try {
      const raw = await response.text();
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    if (!response.ok) throw Error(api.error(response.status, body));
    if (!body || typeof body !== "object") throw Error("AI_BAD_RESPONSE");
    return body;
  }
  // One SDK call (Anthropic): what it returns, or Error with an AI_* code.
  async viaSdk(api, call, signal, run, timeout) {
    try {
      return await call({ fetch: this.guardedFetch(api), signal, timeout });
    } catch (error) {
      throw Error(api.sdkError(error, { timedOut: !!run?.timedOut, aborted: !!signal?.aborted }));
    }
  }
  // A cheap call only a valid key answers: "ok", "bad", or Error (network, rate limit…).
  async checkKey(provider) {
    if (!catalog.isProvider(provider)) throw Error("INVALID_AI_INPUT");
    const entry = this.current(), api = PROVIDER[provider];
    const envelope = this.readKeys(entry)[provider]?.envelope;
    const key = this.keyOf(entry, provider);
    if (!key) throw Error("AI_KEY_MISSING");
    const controller = new AbortController(), run = { timedOut: false };
    const timer = setTimeout(() => { run.timedOut = true; controller.abort(); }, this.options.checkTimeout ?? CHECK_TIMEOUT);
    timer.unref?.();
    this.checking.add(provider);
    try {
      let check = "ok";
      const timeout = this.options.checkTimeout ?? CHECK_TIMEOUT;
      try {
        if (api.sdk) await this.viaSdk(api, (io) => api.checkKey(key, io), controller.signal, run, timeout);
        else await this.send(api, api.check(key), controller.signal, run);
      }
      catch (error) {
        if (["AI_KEY_INVALID", "AI_FORBIDDEN"].includes(error.message)) check = "bad";
        else throw error;
      }
      this.checking.delete(provider);
      this.markCheck(entry, provider, check, envelope);
      return this.view();
    } finally {
      clearTimeout(timer);
      this.checking.delete(provider);
    }
  }
  // The open vault's NON-secret categories as the model sees them: [{ id, name }]. Secret
  // categories' names are never sent, unlocked or not.
  categories(entry) {
    try {
      const lists = this.workspace.photoService().lists(entry);
      return (lists.categories || [])
        .filter((c) => c && c.secret !== true && typeof c.cid === "string" && typeof c.title === "string" && c.title.trim())
        .slice(0, 100)
        .map((c) => ({ id: c.cid, name: Array.from(c.title.trim()).slice(0, 60).join("") }));
    } catch { return []; }
  }
  // The staged photos as the company takes them: the full image, or its preview when the full one
  // is over the company's size for one image or for all of them. A photo gone meanwhile is left out.
  async images(api, stageIds) {
    const photos = this.workspace.photoService(), out = [];
    let total = 0;
    for (const id of stageIds) {
      try {
        let image = await photos.stagedImage(id, "full");
        if (image.bytes.length > api.imageMax || total + image.bytes.length > api.totalMax) {
          image.bytes.fill(0);
          image = await photos.stagedImage(id, "preview");
        }
        if (!["image/jpeg", "image/png"].includes(image.mime) || total + image.bytes.length > api.totalMax) { image.bytes.fill(0); continue; }
        total += image.bytes.length;
        out.push({ bytes: image.bytes, mime: image.mime });
      } catch { /* left out */ }
    }
    return out;
  }
  // input: { text, stageIds }; requestId: the renderer's id for ai/cancel. Answers
  // { tasks: [aiPrompt task], provider, model }. One request at a time: a new one stops the last.
  async extract(input, requestId) {
    const entry = this.current();
    const { text, stageIds } = validInput(input);
    const id = typeof requestId === "string" && REQUEST_ID.test(requestId) ? requestId : null;
    const s = this.settings(), provider = catalog.isProvider(s.aiProvider) ? s.aiProvider : "openai";
    const model = s.aiModels?.[provider], api = PROVIDER[provider];
    if (!catalog.validModel(model)) throw Error("AI_MODEL_NOT_FOUND");
    const key = this.keyOf(entry, provider);
    if (!key) throw Error("AI_KEY_MISSING");
    const envelope = this.readKeys(entry)[provider]?.envelope;
    this.cancel(null);
    const controller = new AbortController(), run = { id, controller, timedOut: false };
    this.running = run;
    const timer = setTimeout(() => { run.timedOut = true; controller.abort(); }, this.options.timeout ?? TIMEOUT);
    timer.unref?.();
    // The vault locking stops it too.
    const stop = () => controller.abort();
    entry.abort?.signal?.addEventListener?.("abort", stop, { once: true });
    let images = [];
    try {
      images = await this.images(api, stageIds);
      if (controller.signal.aborted) throw Error(run.timedOut ? "AI_TIMEOUT" : "AI_CANCELLED");
      if (!text && !images.length) throw Error("AI_NO_TASK");
      const categories = this.categories(entry);
      const ask = {
        model, key, system: prompt.SYSTEM, schema: prompt.SCHEMA, images,
        text: prompt.userText({ text, categories, photoCount: images.length, now: Date.now() }),
      };
      const body = api.sdk
        ? await this.viaSdk(api, (io) => api.create(ask, io), controller.signal, run, this.options.timeout ?? TIMEOUT)
        : await this.send(api, api.request(ask), controller.signal, run);
      const tasks = prompt.parseAnswer(api.read(body), categories.map((c) => c.id));
      this.markCheck(entry, provider, "ok", envelope);
      return { tasks, provider, model };
    } catch (error) {
      if (error?.message === "AI_KEY_INVALID") this.markCheck(entry, provider, "bad", envelope);
      throw error;
    } finally {
      clearTimeout(timer);
      entry.abort?.signal?.removeEventListener?.("abort", stop);
      if (this.running === run) this.running = null;
      for (const image of images) image.bytes.fill(0);
    }
  }
  // Stops the running request (the one with this id, or any with null).
  cancel(requestId) {
    const run = this.running;
    if (!run || (requestId != null && run.id !== requestId)) return false;
    run.controller.abort();
    this.running = null;
    return true;
  }

  /* ---------------- QR ---------------- */
  // The account's vault keyring (shared by its devices), copied; the caller wipes it.
  keyring(entry) {
    return entry.controller.use((store) => {
      const identity = store.get("recovery", "$paired-device") || store.get("recovery", "$owner-identity");
      const ring = identity?.keyring;
      try {
        if (!ring || !Array.isArray(ring.keys)) throw Error("AI_QR_UNAVAILABLE");
        return { vaultId: ring.vaultId, genesisFingerprint: ring.genesisFingerprint, keyGeneration: ring.keyGeneration,
          keys: ring.keys.map((k) => ({ generation: k.generation, key: Buffer.from(k.key) })) };
      } finally {
        for (const k of ring?.keys || []) if (Buffer.isBuffer(k.key)) k.key.fill(0);
        for (const part of [identity?.device?.signing?.privateKey, identity?.device?.encryption?.privateKey]) if (Buffer.isBuffer(part)) part.fill(0);
        if (Buffer.isBuffer(identity?.recoverySecret)) identity.recoverySecret.fill(0);
      }
    });
  }
  async transfer(action, input) {
    const entry = this.current();
    const ring = this.keyring(entry);
    try {
      if (action === "create") {
        const s = this.settings(), provider = s.aiProvider, model = s.aiModels?.[provider];
        const key = this.keyOf(entry, provider);
        if (!key) throw Error("AI_KEY_MISSING");
        const sealed = await transfer.sealTransfer({ keyring: ring, provider, model, key });
        return { ...sealed, provider, model };
      }
      if (action === "open") {
        const value = await transfer.openTransfer(input?.qr, { keyring: ring });
        this.storeKey(entry, value.provider, value.key);
        this.saveSettings({ aiProvider: value.provider, aiModels: { [value.provider]: value.model } });
        return { ...this.view(), imported: { provider: value.provider, model: value.model } };
      }
      throw Error("INVALID_AI_ACTION");
    } finally {
      for (const k of ring.keys) k.key.fill(0);
    }
  }

  /* ---------------- IPC ---------------- */
  // One ai/* request. Answers { success, data } with data a result or { code }.
  async request(action, args) {
    try {
      const data = await this.dispatch(action, Array.isArray(args) ? args : []);
      return { success: true, data: data === undefined ? null : data };
    } catch (error) {
      return { success: false, data: { code: CODES.has(error?.message) ? error.message : "AI_FAILED" } };
    }
  }
  async dispatch(action, [a, b]) {
    switch (action) {
      case "settings": return a === "set" ? this.setSettings(b) : this.view();
      case "key":
        if (a === "set") { this.storeKey(this.current(), b?.provider, typeof b?.key === "string" ? b.key.trim() : null); return this.view(); }
        if (a === "check") return this.checkKey(b?.provider);
        throw Error("INVALID_AI_ACTION");
      case "extract": return this.extract(a, b);
      case "cancel": return this.cancel(typeof a === "string" ? a : null);
      case "transfer": return this.transfer(a, b);
      default: throw Error("INVALID_AI_ACTION");
    }
  }
}

module.exports = { AiService, ACTIONS, CODES, keyHint, validInput };
