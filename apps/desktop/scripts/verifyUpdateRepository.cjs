// Read-only publication preflight. Never uploads artifacts or reads private keys.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
// The repository rules are shared with RMS, which runs the same check before it publishes.
const { verifyRepository, directoryView, readRegular } = require('./tufRepositoryRules.cjs');

function check(ok, code) { if (!ok) throw Error(code); }

// Windows OS signature is separate from TUF. Requires an embedded, timestamped signature
// by the expected certificate; catalog-signed or unsigned installers are rejected.
function inspectAuthenticode(file) {
  check(process.platform === 'win32', 'AUTHENTICODE_REQUIRES_WINDOWS');
  const script = '$s=Get-AuthenticodeSignature -LiteralPath $env:THREAD_AUTHENTICODE_FILE;' +
    '[pscustomobject]@{status=[string]$s.Status;type=[string]$s.SignatureType;' +
    'thumbprint=[string]$s.SignerCertificate.Thumbprint;timestamped=[bool]$s.TimeStamperCertificate}' +
    '|ConvertTo-Json -Compress';
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...process.env, THREAD_AUTHENTICODE_FILE: path.resolve(file) }, windowsHide: true,
      timeout: 60000, encoding: 'utf8' });
  return JSON.parse(output);
}
function verifyAuthenticode(file, thumbprint) {
  check(/^[0-9A-F]{40}$/.test(thumbprint), 'INVALID_AUTHENTICODE_THUMBPRINT');
  const info = inspectAuthenticode(file);
  check(info.status === 'Valid' && info.type === 'Authenticode', 'AUTHENTICODE_NOT_VALID');
  check(info.thumbprint.toUpperCase() === thumbprint, 'AUTHENTICODE_SIGNER_MISMATCH');
  check(info.timestamped === true, 'AUTHENTICODE_NOT_TIMESTAMPED');
  return info;
}

async function verifyUpdateRepository(repository, appRootFile, { authenticode } = {}) {
  const view = directoryView(repository);
  const verified = await verifyRepository(view);
  const appRootBytes = readRegular(appRootFile, 1024 * 1024);
  check(verified.chain.some(bytes => bytes.equals(appRootBytes)), 'APP_ROOT_MISMATCH');
  if (authenticode)
    for (const name of verified.releases.keys())
      if (name.endsWith('/installer.exe')) verifyAuthenticode(view.file(`targets/${name}`), authenticode);
  const ready = JSON.parse(readRegular(path.join(repository, 'READY'), 1024));
  check(ready.schema === 1 && ready.releases === verified.releases.size &&
    ready.version === verified.versions.targets, 'REPOSITORY_NOT_READY');
  const windows = [...verified.releases.values()].filter(row => row.platform === 'win').length;
  return { rootSha256: verified.root.sha256, metadataVersion: ready.version, releases: ready.releases,
    windowsReleases: windows, authenticodeVerified: authenticode ? windows : 0 };
}

if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2).filter(arg => arg !== '--');
    const unsigned = args.length === 3 && args[2] === '--no-authenticode';
    const valid = args.length === 2 || unsigned || (args.length === 4 && args[2] === '--authenticode');
    if (!valid)
      throw Error('USAGE_VERIFY_REPOSITORY_AND_APP_ROOT_[--authenticode_THUMBPRINT|--no-authenticode]');
    const repository = path.resolve(args[0]);
    const appRootFile = path.resolve(args[1]);
    const authenticode = unsigned ? undefined : args[3]?.toUpperCase();
    const result = await verifyUpdateRepository(repository, appRootFile, { authenticode });
    // Windows code signing is optional (2026-09-30 decision), but skipping it must be explicit.
    check(unsigned || result.authenticodeVerified === result.windowsReleases,
      'AUTHENTICODE_CHOICE_REQUIRED_USE_--authenticode_OR_--no-authenticode');
    console.log(JSON.stringify({ ...result, authenticodeSkipped: unsigned }));
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { verifyUpdateRepository, inspectAuthenticode, verifyAuthenticode };
