// Publish history of the signed TUF repository (#68): publishes and failed attempts, from the admin
// API and from the SSH CLI. It is a record only. Writing and reading never throw, so a broken or
// missing history cannot block or change a publish.
//
// Storage: <TUF_UPLOAD_DIR>/history/<time in ms>-<id>.json, one file per entry. The server and the CLI
// container share that volume and write at the same time, so nothing is ever rewritten and no lock is
// needed. /tuf/ does not serve the volume, and session cleanup only touches session folders. The
// oldest files are deleted beyond MAX_ENTRIES.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const rules = require("./tufRepositoryRules.cjs");
const tufPublish = require("./tufPublish");

const MAX_ENTRIES = 100;
const MAX_RELEASES = 64;
const MAX_REASON = 300;
const ENTRY_FILE = /^\d{15}-[0-9a-f-]{36}\.json$/;
// Codes that say the publish broke, not that the uploaded repository was refused.
const SERVER_FAULT = /^(PUBLISH_|PUBLISHED_REPOSITORY_|RECOVERY_FAILED$|STAGED_FILE_CHANGED$)/;

const pickReleases = (rows) => rows.slice(0, MAX_RELEASES)
  .map(({ platform, arch, version, mandatory }) => ({ platform, arch, version, mandatory }));
const isEntry = (entry) => typeof entry?.id === "string" && !Number.isNaN(Date.parse(entry.at)) &&
  ["admin", "ssh"].includes(entry.source) && ["published", "rejected", "failed"].includes(entry.outcome) &&
  Array.isArray(entry.releases);

// What an attempt would change, for entries of attempts that did not succeed. Reads the staged metadata
// without trusting it: only version numbers and well-formed release names are taken.
function describeAttempt({ repositoryDir, stagedDir }) {
  const attempt = { from: null, to: null, releases: [], rootRotated: false };
  const signed = (role) => {
    try {
      const file = rules.directoryView(stagedDir).file(`metadata/${role}.json`);
      return JSON.parse(rules.readRegular(file, rules.LIMITS.metadata).toString("utf8")).signed ?? {};
    } catch {
      return {};
    }
  };
  const versionOf = (role) => {
    const { version } = signed(role);
    return Number.isSafeInteger(version) && version > 0 ? version : null;
  };
  attempt.to = versionOf("timestamp");
  try {
    const published = tufPublish.describePublished({ repositoryDir });
    attempt.from = published.versions.timestamp;
    attempt.rootRotated = versionOf("root") > published.versions.root;
    const known = new Set(published.releases.map((row) => row.path));
    attempt.releases = pickReleases(Object.entries(signed("targets").targets ?? {}).filter(([name, info]) => {
      const row = info?.custom?.thread;
      try {
        return rules.releaseTargetPath(row) === name && typeof row.mandatory === "boolean" && !known.has(`targets/${name}`);
      } catch {
        return false;
      }
    }).map(([, info]) => info.custom.thread));
  } catch {}
  return attempt;
}

function createTufHistory({ uploadDir, now = () => Date.now(), log = console }) {
  const dir = path.join(uploadDir, "history");
  let last = 0;

  // Newest first: the names start with the time.
  async function fileNames() {
    const names = await fs.promises.readdir(dir);
    return names.filter((name) => ENTRY_FILE.test(name)).sort().reverse();
  }

  async function add(describe) {
    try {
      const entry = describe();
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      last = Math.max(now(), last + 1); // keeps the order of entries made in the same millisecond
      const id = crypto.randomUUID();
      const file = path.join(dir, `${String(last).padStart(15, "0")}-${id}.json`);
      try {
        await fs.promises.writeFile(file, JSON.stringify({ id, at: new Date(last).toISOString(), ...entry }),
          { flag: "wx", mode: 0o600, flush: true });
      } catch (error) {
        await fs.promises.rm(file, { force: true }).catch(() => {});
        throw error;
      }
      for (const name of (await fileNames()).slice(MAX_ENTRIES))
        await fs.promises.rm(path.join(dir, name), { force: true });
    } catch (error) {
      log.warn(`[tuf] history entry not written: ${error?.code ?? error?.name}`);
    }
  }

  // result: what publishStaged() returned. Publishing the live repository again changed nothing, so it
  // is not an entry.
  async function published(source, result) {
    if (result.alreadyPublished) return;
    await add(() => ({ source, outcome: "published", code: null, reason: null,
      from: result.current.timestamp, to: result.next.timestamp,
      releases: pickReleases(result.releases.filter((row) => row.status === "new")),
      rootRotated: Boolean(result.rootRotation) }));
  }

  // "rejected": the repository was refused by the verification. "failed": the publish itself broke.
  // A system error (disk full, no access) is a failure too, whatever step it interrupted. Its message names
  // folders of the server, so only its code is kept.
  async function notPublished(source, error, attempt) {
    const { code, reason } = tufPublish.toFailure(error);
    const failed = SERVER_FAULT.test(code) || Boolean(error?.syscall);
    await add(() => ({ source, outcome: failed ? "failed" : "rejected", code,
      reason: String(error?.syscall ? code : reason).replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, MAX_REASON), ...attempt }));
  }

  async function list() {
    let names = [];
    try {
      names = await fileNames();
    } catch (error) {
      if (error.code !== "ENOENT") log.warn(`[tuf] history not readable: ${error.code}`);
    }
    const entries = await Promise.all(names.slice(0, MAX_ENTRIES).map(async (name) => {
      try { return JSON.parse(await fs.promises.readFile(path.join(dir, name), "utf8")); } catch { return null; }
    }));
    return { entries: entries.filter(isEntry) };
  }

  return { published, notPublished, list };
}

module.exports = { createTufHistory, describeAttempt, MAX_ENTRIES };
