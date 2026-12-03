// node --test src/modules/tufRepositoryRules.test.js
// The TUF repository rules are shared verbatim with the local tool (the RMS image cannot reach
// apps/desktop). Both copies, and the libraries they run on, must stay identical.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const desktop = path.resolve(__dirname, "../../../../apps/desktop");

test("RMS runs the same repository rules as the local tool", () => {
  const local = fs.readFileSync(path.join(desktop, "scripts", "tufRepositoryRules.cjs"));
  const copy = fs.readFileSync(path.join(__dirname, "tufRepositoryRules.cjs"));
  assert.ok(copy.equals(local), "copy apps/desktop/scripts/tufRepositoryRules.cjs to services/rms/src/modules/");
});

test("on the same pinned tuf-js and compare-versions versions", () => {
  const rms = require("../../package.json").dependencies;
  const local = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8")).dependencies;
  for (const name of ["tuf-js", "compare-versions"]) {
    assert.match(rms[name], /^\d/, `${name} must be pinned`);
    assert.equal(rms[name], local[name], name);
  }
});
