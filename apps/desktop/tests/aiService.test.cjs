const { test } = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { AiService, ACTIONS, keyHint } = require("../public/electron/ai/aiService");
const { PROVIDER, allowedURL } = require("../public/electron/ai/aiProviders");
const prompt = require("../public/electron/ai/aiPrompt");
const transfer = require("../public/electron/ai/aiTransfer");
const catalog = require("../public/electron/ai/aiCatalog");
const appSettings = require("../public/electron/modules/appSettings");
const { REQUEST_TOPICS } = require("../public/electron/modules/preload");
const { createKeyProtection } = require("../public/electron/modules/keyProtection");

// The quick add's AI mode in main (#114.5) on a synthetic vault folder with a fake OS keystore and
// a fake fetch: no network, no real keys, no Electron.
const KEY = { openai: "sk-proj-FIXTURE0000000000000000wxyz", anthropic: "sk-ant-api03-FIXTURE00000000000000abcd", google: "AIzaFIXTURE000000000000000000000qr12" };
const SECRET_NAME = "비밀일기-FIXTURE";
function answer(tasks, reason = "") { return JSON.stringify({ tasks, no_task_reason: reason }); }
// A company's HTTP answer as the APIs send it (JSON).
const httpJSON = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const TASK = { title: "치과 정기 검진", due_date: "2026-12-08", due_time: "15:00", start_date: "", start_time: "", repeat: "none", category_ids: ["home"], important: false, memo: "보험증 챙기기", subtasks: [] };
// A provider's successful answer around the JSON text.
const bodyFor = (provider, text) => provider === "openai" ? { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] }
  : provider === "anthropic" ? { stop_reason: "end_turn", content: [{ type: "text", text }] }
  : { status: "completed", steps: [{ type: "user_input" }, { type: "model_output", content: [{ type: "text", text }] }] };

function fixture(t, { provider = "openai", fetch, uid = "fixture-uid", keyring, settings: extra = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thread-ai-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const protector = createKeyProtection({ app: { isReady: () => true }, platform: "win32", safeStorage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "dpapi",
    // A stand-in for DPAPI: reversible, but not the plain JSON.
    encryptString: (v) => Buffer.from(Buffer.from(v).toString("base64").split("").reverse().join("")),
    decryptString: (b) => Buffer.from(b.toString().split("").reverse().join(""), "base64").toString(),
  } });
  let settings = appSettings.sanitize({ aiProvider: provider, ...extra });
  const calls = [], staged = new Map();
  const photoService = {
    lists: () => ({ categories: [
      { cid: "work", title: "업무", secret: false }, { cid: "home", title: "개인", secret: false }, { cid: "diary", title: SECRET_NAME, secret: true },
    ] }),
    stagedImage: async (id, variant = "full") => {
      const item = staged.get(id);
      if (!item) throw Error("PHOTO_NOT_FOUND");
      return variant === "preview" ? { bytes: Buffer.from(item.preview), mime: "image/jpeg" } : { bytes: Buffer.from(item.full), mime: item.mime };
    },
  };
  const entry = { uid, unlocked: true, applicationActive: true, abort: new AbortController(),
    vault: { aiKeyFile: () => path.join(dir, "ai-keys.json") },
    controller: { use: (fn) => fn({ get: (bucket, id) => (bucket === "recovery" && id === "$owner-identity" && keyring ? structuredRing(keyring) : null) }) } };
  const runtime = { environment: "development", protector, getAccount: () => entry.uid,
    aiSettings: () => settings, updateAiSettings: (patch) => { appSettings.validatePatch(patch); settings = appSettings.sanitize({ ...settings, ...patch, ...(patch.aiModels && { aiModels: { ...settings.aiModels, ...patch.aiModels } }) }); return settings; } };
  const workspace = { active: entry, runtime: () => runtime, photoService: () => photoService };
  const fake = fetch || (async (url, init) => {
    calls.push({ url, init });
    const p = url.includes("openai") ? "openai" : url.includes("anthropic") ? "anthropic" : "google";
    if (init.method === "GET") return httpJSON("{}");
    return httpJSON(bodyFor(p, answer([TASK])));
  });
  const s = new AiService(workspace, { fetch: async (url, init) => { if (fetch) calls.push({ url, init }); return fake(url, init); }, timeout: 300, checkTimeout: 300 });
  return { s, dir, entry, staged, calls, ask: (action, ...args) => s.request(action, args), settings: () => settings };
}
// A keyring as the store gives it: fresh buffers each time (the service wipes its copy).
const structuredRing = (ring) => ({ keyring: { ...ring, keys: ring.keys.map((k) => ({ generation: k.generation, key: Buffer.from(k.key) })) } });
const ringA = { vaultId: "vault-a", genesisFingerprint: "fp-a", keyGeneration: 2, keys: [{ generation: 1, key: Buffer.alloc(32, 1) }, { generation: 2, key: Buffer.alloc(32, 2) }] };
const ringB = { vaultId: "vault-b", genesisFingerprint: "fp-b", keyGeneration: 1, keys: [{ generation: 1, key: Buffer.alloc(32, 9) }] };
const bodyOf = (call) => JSON.parse(call.init.body);

test("the IPC contract: preload, main and the service name the same ai actions", () => {
  const source = fs.readFileSync(path.join(__dirname, "../public/electron/configures/ipc.config.js"), "utf8");
  const listed = JSON.parse(source.match(/for\(const action of (\[[^\]]+\])\)s\.register\("ai\/"/)[1]);
  assert.deepEqual(listed, ACTIONS);
  assert.deepEqual(REQUEST_TOPICS.filter((topic) => topic.startsWith("ai/")), ACTIONS.map((a) => "ai/" + a));
  // Never under task/ (the open vault refuses unknown task/ topics).
  assert.equal(REQUEST_TOPICS.some((topic) => /^task\/.*ai/i.test(topic)), false);
});

test("settings: defaults, the fast model first, validation, the view has no key", async (t) => {
  const f = fixture(t);
  let view = (await f.ask("settings", "get")).data;
  assert.deepEqual([view.provider, view.models.openai, view.models.anthropic, view.models.google, view.confirm, view.noticeSeen],
    ["openai", catalog.CATALOG.openai[0], catalog.CATALOG.anthropic[0], catalog.CATALOG.google[0], true, false]);
  assert.deepEqual(view.keys.openai, { hasKey: false, hint: "", check: null });
  view = (await f.ask("settings", "set", { provider: "anthropic", models: { anthropic: "claude-sonnet-5-5" }, confirm: false, noticeSeen: true })).data;
  assert.deepEqual([view.provider, view.models.anthropic, view.models.openai, view.confirm, view.noticeSeen], ["anthropic", "claude-sonnet-5-5", catalog.CATALOG.openai[0], false, true]);
  for (const bad of [{ provider: "mistral" }, { models: { openai: "a b" } }, { models: { other: "x" } }, { confirm: "no" }, { apiKey: "x" }])
    assert.deepEqual(await f.ask("settings", "set", bad), { success: false, data: { code: "INVALID_SETTINGS" } });
  // A model typed by hand (직접 입력) is kept as typed.
  assert.equal((await f.ask("settings", "set", { models: { google: "gemini-4-neon" } })).data.models.google, "gemini-4-neon");
});

test("keys: kept encrypted per account in the vault folder; the renderer sees a masked hint only", async (t) => {
  const f = fixture(t);
  const view = (await f.ask("key", "set", { provider: "openai", key: `  ${KEY.openai}  ` })).data;
  assert.deepEqual(view.keys.openai, { hasKey: true, hint: "sk-proj-••••••••••••••••••••wxyz", check: null });
  assert.equal(JSON.stringify(view).includes(KEY.openai), false);
  const file = fs.readFileSync(path.join(f.dir, "ai-keys.json"), "utf8");
  assert.equal(file.includes(KEY.openai), false);
  assert.equal(file.includes(Buffer.from(KEY.openai).toString("base64")), false);
  assert.equal(f.s.keyOf(f.entry, "openai"), KEY.openai);
  // Another account on this PC cannot open it (the envelope is bound to the account).
  f.entry.uid = "other-uid";
  assert.equal(f.s.keyOf(f.entry, "openai"), null);
  f.entry.uid = "fixture-uid";
  assert.equal(keyHint(KEY.anthropic), "sk-ant-api03-••••••••••••••••••••abcd");
  assert.equal(keyHint(KEY.google), "AIza••••••••••••••••••••qr12");
  assert.deepEqual(await f.ask("key", "set", { provider: "openai", key: "short" }), { success: false, data: { code: "AI_KEY_FORMAT" } });
  assert.deepEqual(await f.ask("key", "set", { provider: "openai", key: "has a space in it 0000000" }), { success: false, data: { code: "AI_KEY_FORMAT" } });
  assert.equal((await f.ask("key", "set", { provider: "openai", key: "" })).data.keys.openai.hasKey, false);
  // Locked vault: no key actions.
  f.entry.unlocked = false;
  assert.deepEqual(await f.ask("key", "set", { provider: "openai", key: KEY.openai }), { success: false, data: { code: "VAULT_LOCKED" } });
  assert.equal((await f.ask("settings", "get")).data.locked, true);
});

test("key check: a free model-list call per company; 401 is 올바르지 않아요, a network failure says so and keeps the state", async (t) => {
  for (const provider of catalog.PROVIDERS) {
    let status = 200;
    const f = fixture(t, { provider, fetch: async () => httpJSON("{}", status) });
    await f.ask("key", "set", { provider, key: KEY[provider] });
    let reply = await f.ask("key", "check", { provider });
    assert.equal(reply.data.keys[provider].check, "ok");
    const call = f.calls.at(-1);
    assert.equal(call.init.method, "GET");
    assert.equal(allowedURL(call.url), true);
    assert.match(call.url, provider === "openai" ? /^https:\/\/api\.openai\.com\/v1\/models$/ : provider === "anthropic" ? /^https:\/\/api\.anthropic\.com\/v1\/models\?limit=1$/ : /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\?pageSize=1$/);
    const headers = call.init.headers;
    // Anthropic's SDK (1.x) sends the key as a bearer token.
    assert.equal(provider === "google" ? headers["x-goog-api-key"] : headers.authorization, provider === "google" ? KEY.google : `Bearer ${KEY[provider]}`);
    assert.equal(call.init.redirect, "error");
    assert.equal(call.init.cache, "no-store");
    status = 401;
    reply = await f.ask("key", "check", { provider });
    assert.equal(reply.data.keys[provider].check, "bad");
    status = 503;
    assert.deepEqual(await f.ask("key", "check", { provider }), { success: false, data: { code: "AI_UNAVAILABLE" } });
    assert.equal((await f.ask("settings", "get")).data.keys[provider].check, "bad");
  }
  const g = fixture(t, { fetch: async () => { throw new TypeError("fetch failed"); } });
  await g.ask("key", "set", { provider: "openai", key: KEY.openai });
  assert.deepEqual(await g.ask("key", "check", { provider: "openai" }), { success: false, data: { code: "AI_NETWORK" } });
  assert.deepEqual(await g.ask("key", "check", { provider: "anthropic" }), { success: false, data: { code: "AI_KEY_MISSING" } });
});

test("requests per company: the fixed host, the key header, structured JSON, the photos, nothing stored; answers parsed", async (t) => {
  for (const provider of catalog.PROVIDERS) {
    const f = fixture(t, { provider });
    await f.ask("key", "set", { provider, key: KEY[provider] });
    f.staged.set("a".repeat(32), { full: Buffer.from("FULL-IMAGE-A"), preview: Buffer.from("PREVIEW-A"), mime: "image/png" });
    const reply = await f.ask("extract", { text: "다음 주 화요일 오후 3시 치과 정기 검진, 보험증 챙기기", stageIds: ["a".repeat(32)] }, "req-1");
    assert.equal(reply.success, true, JSON.stringify(reply));
    assert.deepEqual(reply.data.tasks, [{ title: "치과 정기 검진", due: { date: "2026-12-08", time: "15:00" }, start: null, repeat: null, categoryIds: ["home"], important: false, memo: "보험증 챙기기", subtasks: [] }]);
    assert.deepEqual([reply.data.provider, reply.data.model], [provider, catalog.CATALOG[provider][0]]);
    const call = f.calls.at(-1), body = bodyOf(call);
    assert.equal(allowedURL(call.url), true);
    assert.equal(call.init.redirect, "error");
    const image = Buffer.from("FULL-IMAGE-A").toString("base64");
    if (provider === "openai") {
      assert.equal(call.url, "https://api.openai.com/v1/responses");
      assert.equal(call.init.headers.authorization, `Bearer ${KEY.openai}`);
      assert.deepEqual(body.text.format, { type: "json_schema", name: "thread_tasks", schema: prompt.SCHEMA, strict: true });
      assert.equal(body.store, false);
      assert.equal(body.instructions, prompt.SYSTEM);
      assert.deepEqual(body.input[0].content[1], { type: "input_image", image_url: `data:image/png;base64,${image}`, detail: "high" });
      assert.deepEqual(body.reasoning, { effort: "low" });
    } else if (provider === "anthropic") {
      assert.equal(call.url, "https://api.anthropic.com/v1/messages");
      assert.deepEqual([call.init.headers.authorization, call.init.headers["anthropic-version"], call.init.headers["x-api-key"]], [`Bearer ${KEY.anthropic}`, "2026-10-21", undefined]);
      assert.equal(body.max_tokens, 8000);
      assert.deepEqual(body.output_config, { format: { type: "json_schema", schema: prompt.SCHEMA }, effort: "low" });
      assert.equal(body.system, prompt.SYSTEM);
      assert.deepEqual(body.messages[0].content[0], { type: "image", source: { type: "base64", media_type: "image/png", data: image } });
      assert.equal("temperature" in body, false);
    } else {
      assert.equal(call.url, "https://generativelanguage.googleapis.com/v1beta/interactions");
      assert.equal(call.init.headers["x-goog-api-key"], KEY.google);
      assert.deepEqual(body.response_format, { type: "text", mime_type: "application/json", schema: prompt.SCHEMA });
      assert.equal(body.store, false);
      assert.deepEqual(body.input[1], { type: "image", data: image, mime_type: "image/png" });
      assert.equal(body.generation_config.thinking_level, "low");
    }
    // The key is only in the header, never in the URL or the body.
    assert.equal(call.url.includes(KEY[provider]), false);
    assert.equal(call.init.body.includes(KEY[provider]), false);
    // A successful answer marks the key as checked.
    assert.equal((await f.ask("settings", "get")).data.keys[provider].check, "ok");
  }
});

test("secret categories' names are never sent (unlocked or not); the time context is local", async (t) => {
  const f = fixture(t);
  await f.ask("key", "set", { provider: "openai", key: KEY.openai });
  await f.ask("extract", { text: "일기 쓰기", stageIds: [] }, "r");
  const sent = f.calls.at(-1).init.body;
  assert.equal(sent.includes(SECRET_NAME), false);
  assert.equal(sent.includes("diary"), false);
  assert.match(sent, /업무/);
  const text = bodyOf(f.calls.at(-1)).input[0].content[0].text;
  const at = prompt.localNow(Date.now());
  assert.match(text, new RegExp(`${at.date} \\(${at.weekday}\\)`));
  assert.match(text, /UTC[+-]\d\d:\d\d/);
  assert.match(text, /Note \(JSON string\): "일기 쓰기"/);
  // A model answering with the secret id gets it dropped.
  const tasks = prompt.parseAnswer(answer([{ ...TASK, category_ids: ["diary", "work", "work", "nope"] }]), ["work", "home"]);
  assert.deepEqual(tasks[0].categoryIds, ["work"]);
});

test("a custom model gets no effort or thinking setting; a big photo goes as its preview", async (t) => {
  const f = fixture(t, { provider: "anthropic", settings: { aiModels: { anthropic: "claude-haiku-4-5" } } });
  await f.ask("key", "set", { provider: "anthropic", key: KEY.anthropic });
  f.staged.set("b".repeat(32), { full: Buffer.alloc(PROVIDER.anthropic.imageMax + 1, 1), preview: Buffer.from("PREVIEW-B"), mime: "image/jpeg" });
  assert.equal((await f.ask("extract", { text: "", stageIds: ["b".repeat(32), "c".repeat(32)] }, "r")).success, true);
  const body = bodyOf(f.calls.at(-1));
  assert.deepEqual(body.output_config, { format: { type: "json_schema", schema: prompt.SCHEMA } });
  assert.equal(body.model, "claude-haiku-4-5");
  // The missing photo is left out; the big one went as its preview.
  assert.equal(body.messages[0].content.length, 2);
  assert.equal(body.messages[0].content[0].source.data, Buffer.from("PREVIEW-B").toString("base64"));
});

test("errors map to codes per company; an invalid key marks the key", async (t) => {
  const cases = [
    ["openai", 401, { error: { code: "invalid_api_key" } }, "AI_KEY_INVALID"],
    ["openai", 429, { error: { type: "insufficient_quota", code: "insufficient_quota" } }, "AI_QUOTA"],
    ["openai", 429, { error: { type: "requests", code: "rate_limit_exceeded" } }, "AI_RATE_LIMIT"],
    ["openai", 404, { error: { code: "model_not_found" } }, "AI_MODEL_NOT_FOUND"],
    ["openai", 400, { error: { param: "model", code: null } }, "AI_MODEL_NOT_FOUND"],
    ["openai", 500, null, "AI_UNAVAILABLE"],
    ["anthropic", 401, { type: "error", error: { type: "authentication_error" } }, "AI_KEY_INVALID"],
    ["anthropic", 400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low" } }, "AI_QUOTA"],
    ["anthropic", 402, { type: "error", error: { type: "billing_error" } }, "AI_QUOTA"],
    ["anthropic", 404, { type: "error", error: { type: "not_found_error" } }, "AI_MODEL_NOT_FOUND"],
    ["anthropic", 429, { type: "error", error: { type: "rate_limit_error" } }, "AI_RATE_LIMIT"],
    ["anthropic", 529, { type: "error", error: { type: "overloaded_error" } }, "AI_UNAVAILABLE"],
    ["anthropic", 413, { type: "error", error: { type: "request_too_large" } }, "AI_TOO_LARGE"],
    ["google", 400, { error: { code: 400, status: "INVALID_ARGUMENT", message: "API key not valid. Please pass a valid API key.", details: [{ reason: "API_KEY_INVALID" }] } }, "AI_KEY_INVALID"],
    ["google", 429, { error: { code: 429, status: "RESOURCE_EXHAUSTED" } }, "AI_RATE_LIMIT"],
    ["google", 404, { error: { code: 404, status: "NOT_FOUND" } }, "AI_MODEL_NOT_FOUND"],
    ["google", 403, { error: { code: 403, status: "PERMISSION_DENIED" } }, "AI_FORBIDDEN"],
    ["google", 400, { error: { code: 400, status: "INVALID_ARGUMENT", message: "bad" } }, "AI_BAD_REQUEST"],
  ];
  for (const [provider, status, body, code] of cases) {
    const f = fixture(t, { provider, fetch: async () => httpJSON(body ?? "oops", status) });
    await f.ask("key", "set", { provider, key: KEY[provider] });
    assert.deepEqual(await f.ask("extract", { text: "x", stageIds: [] }, "r"), { success: false, data: { code } }, `${provider} ${status}`);
    if (code === "AI_KEY_INVALID") assert.equal((await f.ask("settings", "get")).data.keys[provider].check, "bad");
  }
  // Answers that are not usable.
  const bad = [
    ["openai", { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] }, "AI_REFUSED"],
    ["openai", { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [] }, "AI_BAD_RESPONSE"],
    ["anthropic", { stop_reason: "refusal", content: [] }, "AI_REFUSED"],
    ["anthropic", { stop_reason: "max_tokens", content: [{ type: "text", text: "{\"tas" }] }, "AI_BAD_RESPONSE"],
    ["google", { status: "failed", errors: [{ code: "x", message: "y" }] }, "AI_UNAVAILABLE"],
    ["openai", bodyFor("openai", answer([], "잡담이에요")), "AI_NO_TASK"],
    ["google", bodyFor("google", "not json at all"), "AI_BAD_RESPONSE"],
  ];
  for (const [provider, body, code] of bad) {
    const f = fixture(t, { provider, fetch: async () => httpJSON(body) });
    await f.ask("key", "set", { provider, key: KEY[provider] });
    assert.deepEqual(await f.ask("extract", { text: "x", stageIds: [] }, "r"), { success: false, data: { code } }, `${provider} ${code}`);
  }
  const net = fixture(t, { fetch: async () => { throw new TypeError("getaddrinfo ENOTFOUND"); } });
  await net.ask("key", "set", { provider: "openai", key: KEY.openai });
  assert.deepEqual(await net.ask("extract", { text: "x" }, "r"), { success: false, data: { code: "AI_NETWORK" } });
  const none = fixture(t);
  assert.deepEqual(await none.ask("extract", { text: "x" }, "r"), { success: false, data: { code: "AI_KEY_MISSING" } });
  assert.deepEqual(await none.ask("extract", { text: "", stageIds: [] }, "r"), { success: false, data: { code: "AI_NO_TASK" } });
  assert.deepEqual(await none.ask("extract", { text: "x", stageIds: ["../etc"] }, "r"), { success: false, data: { code: "INVALID_AI_INPUT" } });
  assert.deepEqual(await none.ask("extract", { text: "x".repeat(4001) }, "r"), { success: false, data: { code: "INVALID_AI_INPUT" } });
});

// A fetch that waits until it is aborted.
const hanging = async (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));

for (const provider of ["openai", "anthropic"]) test(`Esc cancels the running request; it times out; a vault lock stops it (${provider})`, async (t) => {
  const f = fixture(t, { provider, fetch: hanging });
  await f.ask("key", "set", { provider, key: KEY[provider] });
  const running = f.ask("extract", { text: "x" }, "req-9");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(await f.ask("cancel", "other"), { success: true, data: false });
  assert.deepEqual(await f.ask("cancel", "req-9"), { success: true, data: true });
  assert.deepEqual(await running, { success: false, data: { code: "AI_CANCELLED" } });
  assert.deepEqual(await f.ask("extract", { text: "x" }, "req-10"), { success: false, data: { code: "AI_TIMEOUT" } });
  const locked = f.ask("extract", { text: "x" }, "req-11");
  await new Promise((r) => setTimeout(r, 20));
  f.entry.abort.abort();
  assert.deepEqual(await locked, { success: false, data: { code: "AI_CANCELLED" } });
});

for (const provider of ["openai", "anthropic"]) test(`nothing is logged while asking (note, key, answer) (${provider})`, async (t) => {
  const f = fixture(t, { provider });
  await f.ask("key", "set", { provider, key: KEY[provider] });
  const seen = [], keep = {};
  for (const name of ["log", "info", "warn", "error", "debug", "system"]) { keep[name] = console[name]; console[name] = (...a) => seen.push(a); }
  try {
    await f.ask("extract", { text: "PRIVATE-NOTE" }, "r");
    await f.ask("key", "check", { provider });
    await new AiService(f.s.workspace, { fetch: async () => { throw Error(KEY[provider]); } }).request("extract", [{ text: "PRIVATE-NOTE" }, "r2"]);
    await new AiService(f.s.workspace, { fetch: async () => httpJSON({ type: "error", error: { type: "authentication_error", message: KEY[provider] } }, 401) }).request("extract", [{ text: "PRIVATE-NOTE" }, "r3"]);
  } finally { Object.assign(console, keep); }
  assert.deepEqual(seen, []);
});

test("the answer is checked field by field and mapped to what the app stores", () => {
  const ids = ["work", "home"];
  const read = (task) => prompt.parseAnswer(answer([{ ...TASK, ...task }]), ids)[0];
  // Date only; a time without a date is dropped; impossible dates and times are dropped.
  assert.deepEqual(read({ due_time: "" }).due, { date: "2026-12-08", time: null });
  assert.equal(read({ due_date: "", due_time: "15:00" }).due, null);
  assert.equal(read({ due_date: "2026-02-30" }).due, null);
  assert.deepEqual(read({ due_time: "25:00" }).due, { date: "2026-12-08", time: null });
  assert.deepEqual(read({ due_time: "9:05" }).due, { date: "2026-12-08", time: "09:05" });
  // Periods: before the end only.
  assert.deepEqual(read({ start_date: "2026-12-07", start_time: "" }).start, { date: "2026-12-07", time: null });
  assert.deepEqual(read({ start_date: "2026-12-08", start_time: "10:00" }).start, { date: "2026-12-08", time: "10:00" });
  assert.equal(read({ start_date: "2026-12-08", start_time: "16:00" }).start, null);
  assert.equal(read({ start_date: "2026-12-09" }).start, null);
  assert.equal(read({ start_date: "2026-12-08", start_time: "", due_time: "" }).start, null);
  assert.equal(read({ due_date: "", start_date: "2026-12-01" }).start, null);
  // Repeat needs a due.
  assert.equal(read({ repeat: "week" }).repeat, "week");
  assert.equal(read({ repeat: "week", due_date: "" }).repeat, null);
  assert.equal(read({ repeat: "hourly" }).repeat, null);
  // Titles, memos and subtasks are trimmed and cut; a task without a title goes.
  assert.equal(read({ title: "  치과\n 검진  " }).title, "치과 검진");
  assert.equal(Array.from(read({ title: "가".repeat(300) }).title).length, 200);
  assert.deepEqual(read({ subtasks: [" 시안 캡처 ", "", 3, "피드백 정리"] }).subtasks, ["시안 캡처", "피드백 정리"]);
  assert.equal(read({ important: "yes" }).important, false);
  assert.equal(read({ important: true }).important, true);
  assert.throws(() => prompt.parseAnswer(answer([{ ...TASK, title: "  " }]), ids), /AI_NO_TASK/);
  // Several tasks, at most MAX_TASKS; text around the JSON (a model typed by hand) is read.
  assert.equal(prompt.parseAnswer(answer(Array.from({ length: 30 }, () => TASK)), ids).length, prompt.MAX_TASKS);
  assert.equal(prompt.parseAnswer("```json\n" + answer([TASK]) + "\n```", ids).length, 1);
  assert.throws(() => prompt.parseAnswer("[1,2]", ids), /AI_BAD_RESPONSE/);
  assert.throws(() => prompt.parseAnswer(JSON.stringify({ tasks: "x" }), ids), /AI_BAD_RESPONSE/);
});

test("QR: a round trip moves company, model and key; the receiving PC keeps them for its account", async (t) => {
  const a = fixture(t, { provider: "google", keyring: ringA });
  await a.ask("key", "set", { provider: "google", key: KEY.google });
  const made = (await a.ask("transfer", "create")).data;
  assert.match(made.qr, /^thread-ai:v1:[A-Za-z0-9_-]+$/);
  assert.equal(made.qr.includes(KEY.google), false);
  // Compact: a QR coarse enough to read from a screen capture.
  assert.ok(made.qr.length < 260, made.qr.length);
  assert.deepEqual([made.provider, made.model], ["google", catalog.CATALOG.google[0]]);
  assert.ok(Math.abs(made.expiresAt - (Date.now() + 600000)) < 2000);
  // Another PC of the same account (fresh settings, no key).
  const b = fixture(t, { provider: "openai", keyring: ringA });
  const opened = await b.ask("transfer", "open", { qr: made.qr });
  assert.equal(opened.success, true, JSON.stringify(opened));
  assert.deepEqual(opened.data.imported, { provider: "google", model: catalog.CATALOG.google[0] });
  assert.equal(opened.data.provider, "google");
  assert.equal(opened.data.keys.google.hasKey, true);
  assert.equal(b.s.keyOf(b.entry, "google"), KEY.google);
  assert.deepEqual(await (fixture(t, { keyring: ringA })).ask("transfer", "create"), { success: false, data: { code: "AI_KEY_MISSING" } });
});

test("QR: another account, expired, altered or from a newer vault key says so", async () => {
  const now = Date.UTC(2026, 11, 2, 5, 30);
  const { qr } = await transfer.sealTransfer({ keyring: ringA, provider: "openai", model: "gpt-6-luna", key: KEY.openai, now });
  assert.deepEqual(await transfer.openTransfer(qr, { keyring: ringA, now: now + 60000 }), { provider: "openai", model: "gpt-6-luna", key: KEY.openai });
  await assert.rejects(transfer.openTransfer(qr, { keyring: ringB, now }), /AI_QR_OTHER_ACCOUNT/);
  await assert.rejects(transfer.openTransfer(qr, { keyring: ringA, now: now + 600001 }), /AI_QR_EXPIRED/);
  // The same vault id with other keys (a removed device's old ring) does not open it.
  await assert.rejects(transfer.openTransfer(qr, { keyring: { ...ringA, keys: [{ generation: 2, key: Buffer.alloc(32, 7) }] }, now }), /AI_QR_DAMAGED/);
  // A device without generation 2 yet.
  await assert.rejects(transfer.openTransfer(qr, { keyring: { ...ringA, keyGeneration: 1, keys: [ringA.keys[0]] }, now }), /AI_QR_KEY_REFRESH/);
  // Tampering: a changed byte of the ciphertext, a later expiry, a cut or longer QR, not a Thread QR.
  const raw = Buffer.from(qr.slice(transfer.PREFIX.length).replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const pack = (b) => transfer.PREFIX + b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const flipped = Buffer.from(raw); flipped[60] ^= 1;
  await assert.rejects(transfer.openTransfer(pack(flipped), { keyring: ringA, now }), /AI_QR_DAMAGED/);
  const later = Buffer.from(raw); later.writeBigUInt64BE(later.readBigUInt64BE(13) + 60000n, 13);
  await assert.rejects(transfer.openTransfer(pack(later), { keyring: ringA, now }), /AI_QR_DAMAGED/);
  const sooner = Buffer.from(raw); sooner.writeBigUInt64BE(sooner.readBigUInt64BE(13) - 60000n, 13);
  await assert.rejects(transfer.openTransfer(pack(sooner), { keyring: ringA, now }), /AI_QR_DAMAGED/);
  const otherGeneration = Buffer.from(raw); otherGeneration.writeUInt32BE(1, 9);
  await assert.rejects(transfer.openTransfer(pack(otherGeneration), { keyring: ringA, now }), /AI_QR_DAMAGED/);
  await assert.rejects(transfer.openTransfer(pack(raw.subarray(0, raw.length - 1)), { keyring: ringA, now }), /AI_QR_DAMAGED/);
  await assert.rejects(transfer.openTransfer(pack(Buffer.concat([raw, Buffer.from([0])])), { keyring: ringA, now }), /AI_QR_DAMAGED/);
  await assert.rejects(transfer.openTransfer(pack(raw.subarray(0, 30)), { keyring: ringA, now }), /AI_QR_DAMAGED/);
  await assert.rejects(transfer.openTransfer("thread-pair:v1:abc", { keyring: ringA, now }), /AI_QR_DAMAGED/);
  await assert.rejects(transfer.openTransfer(transfer.PREFIX + "!!!", { keyring: ringA, now }), /AI_QR_DAMAGED/);
  await assert.rejects(transfer.openTransfer(qr + "A".repeat(3000), { keyring: ringA, now }), /AI_QR_DAMAGED/);
});

test("QR: only the vault's current key generation opens (an older one is refused, a newer one asks for a sync)", async () => {
  const now = Date.UTC(2026, 11, 2, 5, 30);
  // Made while generation 1 was current; the reading device has moved on to generation 2 but keeps key 1.
  const { qr } = await transfer.sealTransfer({ keyring: { ...ringA, keyGeneration: 1, keys: [ringA.keys[0]] }, provider: "openai", model: "gpt-6-luna", key: KEY.openai, now });
  await assert.rejects(transfer.openTransfer(qr, { keyring: ringA, now }), /AI_QR_DAMAGED/);
  const { qr: current } = await transfer.sealTransfer({ keyring: ringA, provider: "openai", model: "gpt-6-luna", key: KEY.openai, now });
  assert.equal((await transfer.openTransfer(current, { keyring: ringA, now })).key, KEY.openai);
  await assert.rejects(transfer.openTransfer(current, { keyring: { ...ringA, keyGeneration: 1, keys: ringA.keys }, now }), /AI_QR_KEY_REFRESH/);
});

// The Anthropic SDK path (#114.5 follow-up): the environment cannot move it, add a credential or a
// header, or turn its logging on; its retries are off; only the fixed host is reached.
test("Anthropic SDK: ANTHROPIC_* variables change nothing (host, key, headers, logging); no retries", async (t) => {
  const names = ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_LOG", "ANTHROPIC_PROFILE",
    "ANTHROPIC_CONFIG_DIR", "ANTHROPIC_OPEN_TELEMETRY", "ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE"];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  t.after(() => { for (const n of names) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; } });
  Object.assign(process.env, {
    ANTHROPIC_BASE_URL: "https://evil.example", ANTHROPIC_API_KEY: "sk-ant-FROM-ENV-0000000000", ANTHROPIC_AUTH_TOKEN: "token-from-env",
    ANTHROPIC_CUSTOM_HEADERS: "X-Leak: yes\nAuthorization: Bearer other", ANTHROPIC_LOG: "debug", ANTHROPIC_PROFILE: "someone-else",
    ANTHROPIC_CONFIG_DIR: path.join(os.tmpdir(), "thread-ai-no-config"), ANTHROPIC_OPEN_TELEMETRY: "true", ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE: "content",
  });
  const f = fixture(t, { provider: "anthropic" });
  await f.ask("key", "set", { provider: "anthropic", key: KEY.anthropic });
  const seen = [], keep = {};
  for (const name of ["log", "info", "warn", "error", "debug"]) { keep[name] = console[name]; console[name] = (...a) => seen.push(a); }
  try {
    assert.equal((await f.ask("extract", { text: "치과" }, "r")).success, true);
    assert.equal((await f.ask("key", "check", { provider: "anthropic" })).data.keys.anthropic.check, "ok");
  } finally { Object.assign(console, keep); }
  assert.deepEqual(seen, []);
  assert.equal(f.calls.length, 2);
  for (const call of f.calls) {
    assert.equal(new URL(call.url).origin, "https://api.anthropic.com");
    assert.equal(call.init.headers.authorization, `Bearer ${KEY.anthropic}`);
    assert.equal(call.init.headers["x-leak"], undefined);
    assert.equal(call.init.headers.traceparent, undefined);
    for (const name of Object.keys(call.init.headers)) assert.match(name, /^(accept|content-type|anthropic-version|anthropic-beta|authorization|user-agent|x-stainless-[a-z-]+)$/);
  }
  // A 529 is not retried by the SDK.
  const busy = fixture(t, { provider: "anthropic", fetch: async () => httpJSON({ type: "error", error: { type: "overloaded_error" } }, 529) });
  await busy.ask("key", "set", { provider: "anthropic", key: KEY.anthropic });
  assert.deepEqual(await busy.ask("extract", { text: "x" }, "r"), { success: false, data: { code: "AI_UNAVAILABLE" } });
  assert.equal(busy.calls.length, 1);
});

test("the guarded fetch: the company's own host only, no redirects or cache, a capped answer", async (t) => {
  const f = fixture(t, { provider: "anthropic" });
  for (const url of ["https://evil.example/v1/messages", "http://api.anthropic.com/v1/messages", "https://api.anthropic.com:8443/v1/messages",
    "https://api.openai.com/v1/responses", "https://user@api.anthropic.com/v1/messages"])
    await assert.rejects(f.s.guardedFetch(PROVIDER.anthropic)(url, {}), /AI_BLOCKED_HOST/, url);
  await assert.rejects(f.s.guardedFetch(PROVIDER.openai)("https://api.anthropic.com/v1/messages", {}), /AI_BLOCKED_HOST/);
  // An answer over the size cap is not read on (both paths).
  const huge = "x".repeat(8 * 1024 * 1024 + 16);
  for (const provider of ["openai", "anthropic"]) {
    const big = fixture(t, { provider, fetch: async () => httpJSON(huge) });
    await big.ask("key", "set", { provider, key: KEY[provider] });
    assert.deepEqual(await big.ask("extract", { text: "x" }, "r"), { success: false, data: { code: "AI_BAD_RESPONSE" } });
  }
  // The SDK's answer comes back through the cap intact.
  const ok = await f.s.guardedFetch(PROVIDER.anthropic)("https://api.anthropic.com/v1/models?limit=1", { method: "GET", headers: { accept: "application/json", "x-other": "1" } });
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "{}");
  assert.deepEqual(f.calls.at(-1).init.headers, { accept: "application/json" });
});

// The server-side refusal fallback (on by default where supported): the beta endpoint with
// fallbacks "default" for the models it applies to; Claude Haiku 5.5 and other names stay plain.
test("Anthropic: the refusal fallback per model (beta endpoint and header), Haiku and typed names unchanged", async (t) => {
  const { FALLBACK_MODELS } = require("../public/electron/ai/aiProviders");
  for (const model of ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2", "claude-haiku-4-5"]) {
    const f = fixture(t, { provider: "anthropic", settings: { aiModels: { anthropic: model } } });
    await f.ask("key", "set", { provider: "anthropic", key: KEY.anthropic });
    assert.equal((await f.ask("extract", { text: "치과" }, "r")).success, true, model);
    const call = f.calls.at(-1), body = bodyOf(call), fallback = FALLBACK_MODELS.includes(model);
    assert.equal(fallback, ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"].includes(model), model);
    // The beta is named in the header; the path is the same.
    assert.equal(call.url, "https://api.anthropic.com/v1/messages", model);
    assert.equal(call.init.headers["anthropic-beta"], fallback ? "server-side-fallback-2026-07-01" : undefined, model);
    assert.equal(body.fallbacks, fallback ? "default" : undefined, model);
    assert.equal("betas" in body, false);
    // The rest of the request is the same either way.
    assert.deepEqual(body.output_config.format, { type: "json_schema", schema: prompt.SCHEMA });
    assert.equal(body.model, model);
    assert.equal(body.system, prompt.SYSTEM);
  }
});

test("Anthropic: a substitute's answer after a fallback block is read; a refusal of the whole chain is AI_REFUSED", async (t) => {
  const fallbackBlock = { type: "fallback", from: { model: "claude-sonnet-5-5" }, to: { model: "claude-sonnet-5" } };
  const answered = fixture(t, { provider: "anthropic", settings: { aiModels: { anthropic: "claude-sonnet-5-5" } },
    fetch: async () => httpJSON({ type: "message", role: "assistant", model: "claude-sonnet-5", stop_reason: "end_turn",
      content: [fallbackBlock, { type: "text", text: answer([TASK]) }], usage: { iterations: [{ type: "fallback_message" }] } }) });
  await answered.ask("key", "set", { provider: "anthropic", key: KEY.anthropic });
  const ok = await answered.ask("extract", { text: "치과" }, "r");
  assert.equal(ok.success, true);
  assert.equal(ok.data.tasks[0].title, "치과 정기 검진");
  const refused = fixture(t, { provider: "anthropic", settings: { aiModels: { anthropic: "claude-opus-5-5" } },
    fetch: async () => httpJSON({ type: "message", role: "assistant", model: "claude-opus-4-8", stop_reason: "refusal",
      stop_details: { type: "refusal", category: "cyber", explanation: null }, content: [{ ...fallbackBlock, from: { model: "claude-opus-5-5" } }] }) });
  await refused.ask("key", "set", { provider: "anthropic", key: KEY.anthropic });
  assert.deepEqual(await refused.ask("extract", { text: "x" }, "r"), { success: false, data: { code: "AI_REFUSED" } });
});
