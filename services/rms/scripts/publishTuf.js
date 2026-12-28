// Verify + publish a staged TUF repository with the same code as the admin upload API (#68).
// Runs inside the RMS image; scripts/tuf-publish.sh (repository root) calls it over SSH instead of
// copying files into the volume.
//   node scripts/publishTuf.js <staged dir>                 verify, then publish
//   node scripts/publishTuf.js --dry-run <staged dir>       verify only
//   node scripts/publishTuf.js --list-missing <staged dir>  release files the server does not have yet
//   node scripts/publishTuf.js --check                      verify the published repository on its own
// The staged directory holds metadata/ and targets/ only. Installers already published may be left out.
// TUF_PUBLISH_DIR: writable repository directory (default ./tuf-repository, the served path).
// TUF_UPLOAD_DIR: holds the publish history shown on the admin web (default ./tuf-uploads). Only the
// publish itself, done or refused, is recorded there; the other modes record nothing.
// stdout: JSON (or one path per line for --list-missing). stderr: a readable summary and the outcome.
const fs = require("fs");
const path = require("path");
const tufPublish = require("../src/modules/tufPublish");
const { createTufHistory, describeAttempt } = require("../src/modules/tufHistory");

const USAGE = "Usage: node scripts/publishTuf.js [--dry-run | --list-missing] <staged repository> | --check";

function megabytes(size) {
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
function printSummary(summary) {
  const versions = (v) => `root ${v.root}, targets ${v.targets}, snapshot ${v.snapshot}, timestamp ${v.timestamp}`;
  const lines = [`published: ${versions(summary.current)}`, `staged:    ${versions(summary.next)}`];
  const rotation = summary.rootRotation;
  lines.push(rotation ? `root: ${rotation.from} -> ${rotation.to}, keys changed: ${rotation.changedKeys.join(", ") || "none"}`
    : "root: unchanged");
  const added = summary.releases.filter((row) => row.status === "new");
  lines.push(`releases: ${summary.releases.length} listed, ${added.length} new`);
  for (const row of added)
    lines.push(`  new ${row.platform}/${row.arch} ${row.version} (${megabytes(row.length)}, mandatory: ${row.mandatory})`);
  lines.push(`expires: ${Object.entries(summary.expires).map(([role, value]) => `${role} ${value}`).join(", ")}`);
  for (const step of summary.plan) if (step.action !== "unchanged") lines.push(`  ${step.action} ${step.path}`);
  for (const warning of summary.warnings) lines.push(`warning: ${warning.code} ${warning.role} ${warning.expires}`);
  console.error(lines.join("\n"));
}
// The CLI writes through TUF_PUBLISH_DIR; /tuf/ serves ./tuf-repository. They must be the same volume.
function servedMatches(repositoryDir) {
  const served = path.resolve("tuf-repository");
  if (served === repositoryDir) return true;
  try {
    const name = path.join("metadata", "timestamp.json");
    return fs.readFileSync(path.join(served, name)).equals(fs.readFileSync(path.join(repositoryDir, name)));
  } catch {
    return false;
  }
}

async function main(argv) {
  const flags = argv.filter((arg) => arg.startsWith("--"));
  const args = argv.filter((arg) => !arg.startsWith("--"));
  const mode = flags[0] ?? "--publish";
  if (flags.length > 1 || !["--publish", "--dry-run", "--list-missing", "--check"].includes(mode) ||
      args.length !== (mode === "--check" ? 0 : 1)) {
    console.error(USAGE);
    return 2;
  }
  const repositoryDir = path.resolve(process.env.TUF_PUBLISH_DIR || "tuf-repository");
  if (mode === "--check") {
    const result = await tufPublish.checkPublished({ repositoryDir });
    console.log(JSON.stringify(result, null, 2));
    console.error(`PUBLISHED_REPOSITORY_OK: timestamp ${result.versions.timestamp}, ${result.releases.length} releases`);
    return 0;
  }
  const stagedDir = path.resolve(args[0]);
  if (mode === "--list-missing") {
    for (const rel of await tufPublish.listMissing({ repositoryDir, stagedDir })) console.log(rel);
    return 0;
  }
  if (mode === "--dry-run") {
    const { summary } = await tufPublish.verifyStaged({ repositoryDir, stagedDir });
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.alreadyPublished) printSummary(summary);
    console.error(summary.alreadyPublished ? "ALREADY_PUBLISHED" : "VERIFIED: dry run, nothing was published");
    return 0;
  }
  const history = createTufHistory({ uploadDir: path.resolve(process.env.TUF_UPLOAD_DIR || "tuf-uploads") });
  const attempt = describeAttempt({ repositoryDir, stagedDir });
  let result;
  try {
    result = await tufPublish.publishStaged({ repositoryDir, sourceDir: stagedDir });
  } catch (error) {
    await history.notPublished("ssh", error, attempt);
    throw error;
  }
  await history.published("ssh", result);
  console.log(JSON.stringify(result, null, 2));
  if (!result.alreadyPublished) printSummary(result);
  if (!servedMatches(repositoryDir)) {
    console.error("SERVED_MISMATCH: /tuf/ does not serve the repository just written; check the rms-tuf mounts");
    return 1;
  }
  console.error(result.alreadyPublished ? "ALREADY_PUBLISHED" : `PUBLISHED: timestamp ${result.next.timestamp}`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => {
    const { code, reason } = tufPublish.toFailure(error);
    console.error(`${code}${reason ? `: ${reason}` : ""}`);
    process.exitCode = 1;
  });
}

module.exports = { main };
