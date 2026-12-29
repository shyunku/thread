const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { EventEmitter } = require("events");
const policy = require("../public/electron/modules/windowSecurity");
const contract = require("../public/electron/modules/preload");
test("vault lifecycle and review capabilities are main-window only",()=>{
 for(const topic of ["vault/create","vault/unlock","vault/outboxReviews","vault/lostRecovery","vault/backup","vault/reencryption","vault/groupConflict"]){
  assert.equal(policy.canRequest("main",topic),true);
  assert.equal(policy.canRequest("popup",topic),false);
  assert.equal(policy.canRequest("updater",topic),false);
 }
 assert.equal(policy.canSubscribe("popup","vault/status"),false);
});
const source = fs.readFileSync(path.join(__dirname, "../public/electron/modules/preload.js"), "utf8");

function preload(mainFrame = true) {
  const ipc = new EventEmitter(), sent = [], exposed = {};
  ipc.send = (...args) => sent.push(args);
  vm.runInNewContext(source, {
    process: { type: "renderer", isMainFrame: mainFrame,
      env: { NODE_ENV: "production", SYNTHETIC_SECRET: "must-not-cross" } },
    require: name => {
      assert.equal(name, "electron");
      return { ipcRenderer: ipc, contextBridge: {
        exposeInMainWorld: (key, value) => { exposed[key] = value; },
      }};
    },
  });
  return { ipc, sent, exposed };
}

test("preload exposes fixed capabilities, no Node, remote, environment or IPC event", () => {
  const { ipc, sent, exposed } = preload();
  assert.deepEqual(Object.keys(exposed), ["thread"]);
  const bridge = exposed.thread;
  assert.equal(bridge.isDevelopment, false);
  assert.equal(bridge.env, undefined);
  assert.equal(bridge.send, undefined);
  assert.equal(bridge.requests.__callback__, undefined);
  assert.equal(bridge.requests["ELECTRON_BROWSER_REQUIRE"], undefined);
  bridge.requests["task/addTask"]("request", { title: "fixture" });
  assert.equal(sent[0][0], "task/addTask");
  const messages = [];
  const stop = bridge.listen("sync-v2/state", (...args) => messages.push(args));
  ipc.emit("sync-v2/state", { sender: { privileged: true } }, null, { success: true });
  assert.deepEqual(messages, [[null, { success: true }]]);
  stop();
  ipc.emit("sync-v2/state", {}, null, { success: true });
  assert.equal(messages.length, 1);
  assert.throws(() => bridge.listen("ELECTRON_BROWSER_REQUIRE", () => {}));
  assert.deepEqual(Object.keys(preload(false).exposed), []);
});

test("app URL validation rejects sibling file, wrong host, query and subframes", () => {
  const entry = "file:///C:/Thread/build/index.html";
  const mainFrame = { url: entry + "#/login" };
  const sender = { id: 7, isDestroyed: () => false, mainFrame };
  const windows = new Map([[7, "main"]]);
  assert.equal(policy.isTrustedEvent({ sender, senderFrame: mainFrame }, windows, entry), true);
  assert.equal(policy.isTrustedEvent({ sender, senderFrame: { url: mainFrame.url } }, windows, entry), false);
  assert.equal(policy.isTrustedEvent({ sender, senderFrame: mainFrame }, new Map(), entry), false);
  for (const url of ["file:///C:/Thread/build/evil.html", entry + "?evil=1",
    "https://evil.invalid/#/login", "data:text/html,fixture"])
    assert.equal(policy.isAppURL(url, entry), false);
  assert.equal(policy.isAppURL("http://localhost:9300/#/login", "http://localhost:9300"), true);
  assert.equal(policy.isAppURL("http://localhost.evil.invalid:9300/", "http://localhost:9300"), false);
});

test("window roles cannot subscribe to auth data or issue other-window commands", () => {
  assert.equal(policy.canRequest("main", "task/addTask"), true);
  assert.equal(policy.canRequest("updater", "task/addTask"), false);
  assert.equal(policy.canRequest("popup", "auth/loadAuthInfoSync"), false);
  assert.equal(policy.canRequest("updater", "update_check@continue"), true);
  assert.equal(policy.canRequest("main", "__callback__"), false);
  assert.equal(policy.canRequest(undefined, "system/close_window"), false);
  assert.equal(policy.canSubscribe(undefined, "__window_param__"), false);
  assert.equal(policy.canSubscribe("updater", "auth/tokenUpdated"), false);
  assert.equal(policy.canSubscribe("updater", "release_download@state"), true);
  assert.equal(policy.canSubscribe("main", "sync-v2/state"), true);
  assert.equal(policy.canSubscribe("main", "arbitrary/channel"), false);
});

test("the window that asks for an AI app has its own topics and nothing else, and nobody else has them", () => {
  const own = (topic) => /^agent\/ask/.test(topic), roles = ["main", "popup", "updater", undefined];
  assert.deepEqual(contract.REQUEST_TOPICS.filter((topic) => policy.canRequest("ask", topic)), ["system/subscribe", ...contract.REQUEST_TOPICS.filter(own)].sort((a, b) => contract.REQUEST_TOPICS.indexOf(a) - contract.REQUEST_TOPICS.indexOf(b)));
  assert.deepEqual(contract.EVENT_TOPICS.filter((topic) => policy.canSubscribe("ask", topic)), ["agent/ask"]);
  for (const role of roles) assert.ok(![...contract.REQUEST_TOPICS, ...contract.EVENT_TOPICS].filter(own).some((topic) => policy.canRequest(role, topic) || policy.canSubscribe(role, topic)), role);
});

test("renderer window options cannot override preload, sandbox, parent or URL", () => {
  assert.deepEqual(policy.rendererWindowOptions({
    width: 500, height: -1, parent: 42, preload: "/evil",
    webPreferences: { nodeIntegration: true, sandbox: false }, resizable: true,
  }), { width: 500, resizable: true });
  const prefs = policy.securePreferences();
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.webviewTag, false);
  assert.equal(policy.validRoute("/settings"), true);
  assert.equal(policy.validRoute("https://evil.invalid"), false);
});

test("OAuth result is read only from the exact API callback path", () => {
  const api = "https://api.threadapp.kr/v1";
  assert.equal(policy.isOAuthCallbackURL(api + "/google_auth/login_callback?state=s&code=c", api), true);
  for (const url of [api + "/google_auth/login", "https://evil.invalid/v1/google_auth/login_callback",
    "https://api.threadapp.kr.evil.invalid/v1/google_auth/login_callback",
    "https://user@api.threadapp.kr/v1/google_auth/login_callback", "file:///v1/google_auth/login_callback", "not a url"])
    assert.equal(policy.isOAuthCallbackURL(url, api), false);
  assert.deepEqual(policy.parseOAuthResult('{"linkToken":"t"}'), { linkToken: "t" });
  for (const raw of [null, "", "[]", "1", "{bad", "x".repeat(64 * 1024 + 1)])
    assert.equal(policy.parseOAuthResult(raw), null);
  assert.ok(contract.EVENT_TOPICS.includes("auth/googleOauthResult"));
});

test("only exact OAuth launch URL is accepted; production CSP forbids eval", () => {
  const api = "https://api.threadapp.kr/v1";
  assert.equal(policy.canOpenOAuth(api + "/google_auth/login", api), true);
  for (const url of [api + "/google_auth/login?next=evil", "javascript:alert(1)",
    "https://api.threadapp.kr.evil.invalid/v1/google_auth/login",
    "https://user@api.threadapp.kr/v1/google_auth/login"])
    assert.equal(policy.canOpenOAuth(url, api), false);
  const csp = policy.contentSecurityPolicy("file:///Thread/index.html", api);
  assert.ok(csp.includes("script-src 'self';"));
  assert.ok(!csp.includes("unsafe-eval"));
  assert.ok(csp.includes("connect-src 'self' https://api.threadapp.kr"));
  const dev = policy.contentSecurityPolicy("http://localhost:9300", api, true);
  assert.ok(dev.includes("ws://localhost:9300"));
});

test("app fonts are bundled: the CSP allows only same-origin fonts and the font faces point at local files", () => {
  const csp = policy.contentSecurityPolicy("file:///Thread/index.html", "https://api.threadapp.kr/v1");
  assert.ok(csp.includes("font-src 'self' data:;"));
  assert.ok(csp.includes("style-src 'self' 'unsafe-inline';"));
  const fonts = fs.readFileSync(path.join(__dirname, "../src/styles/fonts.scss"), "utf8");
  const urls = [...fonts.matchAll(/url\(\s*["']?([^"')]+)/g)].map(match => match[1]);
  assert.ok(urls.some(url => url.startsWith("../assets/fonts/oxanium/")));
  assert.ok(urls.some(url => url.startsWith("../assets/fonts/noto-sans-kr/")));
  for (const url of urls) assert.ok(url.startsWith("../assets/fonts/"), url);
  // Every interpolated file name must exist for each slice and weight, or the build cannot resolve it.
  const ranges = fs.readFileSync(path.join(__dirname, "../src/styles/_fontRanges.scss"), "utf8");
  const weights = fonts.match(/\$app-font-weights: \(([^)]+)\)/)[1].split(",").map(weight => weight.trim());
  for (const id of ["oxanium", "noto-sans-kr"]) {
    const block = ranges.split(`$${id}-ranges: (`)[1].split("\n);")[0];
    const subsets = [...block.matchAll(/^ {2}"([^"]+)":/gm)].map(match => match[1]);
    assert.ok(subsets.length > 0, id);
    for (const subset of subsets) for (const weight of weights) {
      const file = path.join(__dirname, "../src/assets/fonts", id, `${id}-${subset}-${weight}-normal.woff2`);
      assert.ok(fs.existsSync(file), file);
    }
  }
  // The files are vendored; a font package would ship whole in app.asar as a production dependency.
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));
  assert.ok(!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some(name => name.startsWith("@fontsource/")));
});

test("all active renderer event subscriptions exist in the bridge contract", () => {
  const walk = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
  for (const file of walk(path.join(__dirname, "../src"))) {
    if (!file.endsWith(".js") || file.endsWith(".test.js")) continue;
    const content = fs.readFileSync(file, "utf8");
    for (const match of content.matchAll(/IpcSender\.(?:onAll|on|once)\(\s*"([^"]+)"/g))
      assert.ok(contract.canReceive(match[1]), file + ": " + match[1]);
  }
});

test("every data topic the window may send stays registered and is refused without an open vault", () => {
  // register() routes only registered topics to the open vault.
  const source = fs.readFileSync(path.join(__dirname, "../public/electron/configures/ipc.config.js"), "utf8");
  const list = source.match(/for \(const topic of \[([^\]]*)\]\) \{\s*s\.register\(topic, async \(event, reqId\) => \{\s*s\.sender\(topic, reqId, false, \{ code: "E2EE_APPLICATION_REQUIRED" \}\)/);
  assert.ok(list);
  const refused = [...list[1].matchAll(/"([^"]+)"/g)].map(match => match[1]);
  const data = contract.REQUEST_TOPICS.filter(topic => /^(task|category|tasks_categories|device)\//.test(topic));
  assert.deepEqual(data.filter(topic => !refused.includes(topic)), []);
  assert.deepEqual(refused.filter(topic => !contract.REQUEST_TOPICS.includes(topic)), []);
  for (const topic of ["socket/connect", "system/stateListenReady", "auth/isDatabaseReady", "sync-v2/getStatus", "sync-v2/retry"])
    assert.ok(refused.includes(topic), topic);
});
