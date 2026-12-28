// Turns RMS answers into the rows and texts of the Publish screen.
import { compare, validate } from "compare-versions";
import { daysUntil, formatDate, formatSize, gwa } from "../format";
import { CHECKS } from "./failures";

const ROLES = ["root", "targets", "snapshot", "timestamp"];
const HISTORY_ROWS = 20;

const isNewer = (a, b) => validate(a) && (!validate(b) || compare(a, b, ">"));
export const newestVersion = (releases) =>
  releases.reduce((newest, { version }) => (newest === null || isNewer(version, newest) ? version : newest), null);

export const earliestExpiry = (expires) =>
  Object.values(expires).reduce((first, value) => (Date.parse(value) < Date.parse(first) ? value : first));

export const daysLeftText = (time, now) => `${daysUntil(time, now)}일 남음`;
const listVersions = (rows) => [...new Set(rows.map((row) => row.version))].join(", ");

// The releases a publish adds: "2.8.0", or "2.8.0 외 1개" for different versions at once.
export function describeNew(releases) {
  const rows = releases.filter((row) => row.status === "new");
  if (!rows.length) return null;
  const version = newestVersion(rows);
  const others = new Set(rows.map((row) => row.version)).size - 1;
  return {
    rows,
    version,
    others,
    platforms: [...new Set(rows.map((row) => `${row.platform} ${row.arch}`))].join(" · "),
    size: formatSize(rows.reduce((sum, row) => sum + row.length, 0)),
    mandatory: rows.some((row) => row.mandatory),
    mandatoryVersion: newestVersion(rows.filter((row) => row.mandatory)),
  };
}

// Only a new root or a mandatory release asks for the metadata version to be typed.
export const typedVersionFor = (result) =>
  result.rootRotation || describeNew(result.releases)?.mandatory ? String(result.next.timestamp) : null;

export const versionsText = (versions) => {
  const { targets, snapshot, timestamp } = versions;
  return targets === timestamp && snapshot === timestamp
    ? `targets · snapshot · timestamp 모두 ${timestamp}`
    : `targets ${targets} · snapshot ${snapshot} · timestamp ${timestamp}`;
};

// A new root may keep every key and only expire later. changedKeys: the roles with another key.
export const changedKeysText = ({ changedKeys }) =>
  changedKeys.length ? `바뀐 키: ${changedKeys.join(" · ")}` : "키는 그대로, 만료일만 바뀜";
const signsMetadata = (role) => role !== "root";

const rootText = (from, to) =>
  from === to ? `게시된 root v${to}${gwa(to)} 같음` : `v${from} → v${to}: 이전 root v${from} 키와 새 root 키가 모두 서명 (각 1/1)`;
const signatureText = (root, newKeys = false) =>
  `targets · snapshot · timestamp 각 1/1 (root v${root}에 등록된 ${newKeys ? "새 키" : "키"})`;
const expiryText = (expires, now) => {
  const first = earliestExpiry(expires);
  return `가장 이른 만료 ${formatDate(first)} (${daysLeftText(first, now)})`;
};
const filesText = (plan, targets) =>
  `metadata ${plan.first.filter((item) => item.path.startsWith("metadata/")).length}개 · targets ${targets}개`;

// All passed, from the verification result.
export function passedChecks(result, plan, now) {
  const { current, next, releases, rootRotation } = result;
  const added = releases.filter((row) => row.status === "new");
  const catalogMoved = result.plan.some((step) => step.phase === "catalog" && step.action !== "unchanged");
  const hashed = [...added.map((row) => row.path.split("/").pop()), ...(catalogMoved ? ["releases.json"] : [])];
  const texts = {
    files: `${filesText(plan, releases.length + 1)}, 허용된 파일만`,
    root: `${rootText(current.root, next.root)}${rootRotation ? `. ${changedKeysText(rootRotation)}` : ""}`,
    signature: signatureText(next.root, rootRotation?.changedKeys.some(signsMetadata)),
    version: `v${current.timestamp} → v${next.timestamp}`,
    expiry: expiryText(result.expires, now),
    unlisted: "없음",
    published: `${releases.length - added.length}개 모두 게시본과 해시 같음`,
    hash: hashed.length
      ? `새 파일 ${hashed.length}개 일치 (${[...new Set(hashed)].join(" · ")})`
      : "바뀐 파일 없음 (메타데이터만)",
  };
  return CHECKS.map(([id, name]) => ({ id, name, state: "ok", text: texts[id] }));
}

// Up to the first failure. RMS answers a refusal with its reason only, so the passed rows are described
// from the folder's own metadata: RMS has just accepted those values.
export function failedChecks(described, { staged, plan, published, now }) {
  const roles = ROLES.every((role) => staged?.[role]);
  const targets = plan.skipped.length + plan.installers.length + plan.others.length + plan.unlisted.length + 1;
  const texts = roles && published && {
    files: `${filesText(plan, targets)}${plan.others.length ? "" : ", 허용된 파일만"}`,
    root: rootText(published.versions.root, staged.root.version),
    signature: signatureText(staged.root.version),
    version: `v${published.versions.timestamp} → v${staged.timestamp.version}`,
    expiry: expiryText(Object.fromEntries(ROLES.map((role) => [role, staged[role].expires])), now),
    unlisted: "없음",
    published: `${published.releases.length}개 모두 게시본과 해시 같음`,
  };
  return CHECKS.map(([id, name]) => {
    if (id === described.check) return { id, name, state: "bad", text: described.short };
    if (described.passed.includes(id)) return { id, name, state: "ok", text: texts?.[id] ?? "이상 없음" };
    return { id, name, state: "skip", text: "확인 안 함" };
  });
}

// What moves in which order. A file that is already published byte for byte stays where it is.
export function publishOrder(plan) {
  const list = (phases, prefix = "") => plan.filter((step) => phases.includes(step.phase))
    .map((step) => `${prefix}${step.path}${step.action === "unchanged" ? " (같음)" : ""}`).join(" · ");
  const moves = plan.some((step) => ["installers", "catalog"].includes(step.phase) && step.action !== "unchanged");
  return { installers: moves ? list(["installers", "catalog"]) : null, metadata: list(["root-history", "metadata"]) };
}

export function expiryRows(result, publishedExpires) {
  return ROLES.map((role) => {
    const next = result.expires[role];
    const live = publishedExpires?.[role];
    return { role, live: live ? formatDate(live) : "?", next: `${formatDate(next)}${live === next ? " (같음)" : ""}` };
  });
}

export function foldText(rows) {
  const versions = rows.map((row) => row.version);
  const newest = newestVersion(rows);
  const oldest = versions.reduce((last, version) => (isNewer(last, version) ? version : last));
  const mandatory = listVersions(rows.filter((row) => row.mandatory));
  const range = oldest === newest ? newest : `${oldest} ~ ${newest}`;
  return `게시된 릴리스 ${rows.length}개 그대로 (${range}${mandatory ? `, 필수 ${mandatory}` : ""}) · 펼치기`;
}

// The entries hold no root version, only whether it changed: walk back from the published one. When the
// published repository was put there before anything was recorded, a "기준" row stands for it.
export function historyRows(entries, published, publishedAt) {
  let root = published?.versions.root ?? null;
  const rows = entries.map((entry) => {
    const done = entry.outcome === "published";
    const row = {
      id: entry.id,
      at: entry.at,
      result: done ? "published" : "failed",
      code: entry.code,
      version: entry.to === null ? "?" : `v${entry.to}`,
      release: listVersions(entry.releases) || "—",
      root: root === null ? "—" : `v${root}`,
      who: entry.source === "ssh" ? "SSH" : "admin",
      via: entry.source === "ssh" ? "SSH 게시 도구" : "관리자 웹",
    };
    if (done && entry.rootRotated && root > 1) root--;
    return row;
  });
  const recorded = entries.some((entry) => entry.outcome === "published" && entry.to === published?.versions.timestamp);
  if (published && !recorded) {
    const base = {
      id: "base",
      at: publishedAt,
      result: "base",
      code: null,
      version: `v${published.versions.timestamp}`,
      release: newestVersion(published.releases) ?? "—",
      root: `v${published.versions.root}`,
      who: "—",
      via: "기록 전 게시본 (파일 시각)",
    };
    const older = publishedAt ? rows.findIndex((row) => Date.parse(row.at) < Date.parse(publishedAt)) : -1;
    rows.splice(older < 0 ? rows.length : older, 0, base);
  }
  return rows.slice(0, HISTORY_ROWS);
}

// Upload numbers: percent, amounts and the time left, measured on the installers.
export function uploadProgress(upload, plan, now) {
  const { sent, startedAt, installerBytes } = upload;
  const percent = plan.bytes ? Math.min(100, Math.floor((sent / plan.bytes) * 100)) : 0;
  const installerSent = plan.installers.reduce((sum, item) => sum + (upload.files[item.path]?.sent ?? 0), 0);
  const elapsed = startedAt ? (now - startedAt) / 1000 : 0;
  let left = "";
  if (elapsed >= 1 && installerSent > 0 && installerSent < installerBytes) {
    const seconds = Math.max(1, Math.round(((installerBytes - installerSent) * elapsed) / installerSent));
    left = seconds < 90 ? `약 ${seconds}초 남음` : `약 ${Math.round(seconds / 60)}분 남음`;
  }
  const active = plan.installers.find((item) => upload.files[item.path]?.state === "sending");
  const file = active && upload.files[active.path];
  return { percent, sent, total: plan.bytes, left, file, retry: Object.values(upload.files).find((item) => item.retry)?.retry ?? 0 };
}
