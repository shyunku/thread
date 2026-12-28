// Run with the packaged Thread.exe in ELECTRON_RUN_AS_NODE=1 mode.
// Does not start Thread, read env, or open an existing database.
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const bundle = path.resolve(process.argv[2]);
const packagedRequire = createRequire(path.join(bundle, "package.json"));
const metadata = packagedRequire("./package.json");
assert.equal(metadata.main, "build/electron/core/main.js");
assert.equal(process.versions.electron, "43.6.0");
assert.equal(process.arch, "x64");
assert.equal(metadata.name, "thread");
assert.equal(packagedRequire("./build/electron/modules/appIdentity").getDesktopAppId(metadata), "kr.threadapp.desktop");
for (const name of ["axios", "electron-log", "dotenv", "sha256", "uuid"])
  packagedRequire(name);
packagedRequire("./build/electron/modules/keyProtection");
const fs = require("node:fs"), os = require("node:os");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "thread-packaged-cipher-"));
const filename = path.join(temp, "fixture.db");
const key = require("node:crypto").randomBytes(32);
const scope = { environment: "development", accountId: "fixture", vaultId: "fixture" };
const { EncryptedStore } = packagedRequire("./build/electron/e2ee/localStore");
let store;
try {
  store = new EncryptedStore({ filename, key, scope, create: true });
  store.put("outbox", "one", { title: "SYNTHETIC_PACKAGED_SECRET" });
  for (const name of fs.readdirSync(temp))
    assert.equal(fs.readFileSync(path.join(temp, name)).includes(Buffer.from("SYNTHETIC_PACKAGED_SECRET")), false);
  store.close();
  store = new EncryptedStore({ filename, key, scope });
  assert.equal(store.get("outbox", "one").title, "SYNTHETIC_PACKAGED_SECRET");
} finally { store?.close(); key.fill(0); fs.rmSync(temp, { recursive: true, force: true }); }
packagedRequire("./build/electron/e2ee/trustedUpdates");
// Both helpers lie next to the package, where the app looks for them, and start. Nothing else checks this:
// without them the app still opens, but offers neither Windows Hello nor the app connection. Neither call
// shows a window or reaches Thread ("check" only asks Windows; no connection id reaches nothing).
async function helpers() {
  if (process.platform !== "win32") return;
  const { spawn, spawnSync } = require("node:child_process");
  const helper = (name) => path.join(path.dirname(bundle), "resources", "native", name);
  assert.equal(fs.existsSync(path.join(bundle, "build", "resources", "native")), false, "the helpers are packed twice");
  const auth = spawnSync(helper("thread-auth.exe"), ["check"], { windowsHide: true, timeout: 10000, encoding: "utf8" });
  assert.match(String(auth.stdout), /^(un)?available$/, "thread-auth.exe does not start");
  const names = (list) => list.map((tool) => tool.name).sort();
  const offered = await new Promise((resolve, reject) => {
    const mcp = spawn(helper("thread-mcp.exe"), [], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"], timeout: 10000 });
    let text = "";
    mcp.on("error", reject);
    mcp.on("exit", () => reject(Error("thread-mcp.exe stopped before it named its tools")));
    mcp.stdin.on("error", () => {});
    mcp.stdout.setEncoding("utf8").on("data", (more) => {
      text += more;
      const answer = text.split("\n").slice(0, -1).map((line) => JSON.parse(line)).find((message) => message.id === 2);
      if (answer) { resolve(names(answer.result.tools)); mcp.stdin.end(); }
    });
    for (const message of [{ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } } },
      { method: "notifications/initialized" }, { id: 2, method: "tools/list" }]) mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  });
  assert.deepEqual(offered, names(packagedRequire("./build/electron/agent/tools.json").tools), "thread-mcp.exe does not offer the tools of this app");
}
const sqlite = packagedRequire("sqlite3");
const db = new sqlite.Database(":memory:", error => {
  if (error) throw error;
  db.get("SELECT 45 AS fixture", (error, row) => {
    if (error) throw error;
    assert.equal(row.fixture, 45);
    db.close(error => {
      if (error) throw error;
      helpers().then(() => console.log("PASS: packaged x64 Electron, runtime dependencies, SQLite, encrypted DB/WAL/reopen and both helpers"),
        (error) => { console.error(error); process.exitCode = 1; });
    });
  });
});
