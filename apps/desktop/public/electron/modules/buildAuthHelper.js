const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const path = require("node:path");
const { assertPackagedTrust } = require('../../../scripts/updateTrustRoot.cjs');
module.exports = async function buildAuthHelper(context) {
  assertPackagedTrust(context.packager.projectDir);
  if (context.electronPlatformName !== "win32") return;
  const root = context.packager.projectDir;
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    path.join(root, "scripts/build-auth-helper.ps1")], { cwd: root, windowsHide: true, timeout: 120000 });
  // The helper for AI apps (#117). Its first build on a PC also downloads Go's own version and modules.
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    path.join(root, "scripts/build-agent-helper.ps1")], { cwd: root, windowsHide: true, timeout: 600000 });
  const destination = path.join(root, "build/resources/native");
  await fs.mkdir(destination, {recursive:true});
  for (const name of ["thread-auth.exe", "thread-mcp.exe"])
    await fs.copyFile(path.join(root, "public/resources/native", name), path.join(destination, name));
};
