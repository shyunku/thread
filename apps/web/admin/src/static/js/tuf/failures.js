// Korean explanations for everything that can stop a publish: files found in the browser, refusals and
// errors of RMS (tufPublish.js, tufRepositoryRules.cjs, tufUploads.js, adminTuf.js) and the connection.
// A test reads those files and fails when RMS gains a code that is missing here.
import { eun, formatDate, formatDateTime, formatSize, ro } from "../format";

export const CHECKS = [
  ["files", "파일 구성"],
  ["root", "root 체인"],
  ["signature", "서명"],
  ["version", "버전"],
  ["expiry", "만료"],
  ["unlisted", "목록 외 파일"],
  ["published", "게시된 파일"],
  ["hash", "파일 해시"],
];

// The order in which RMS works (prepare() and verifyStaged()), which is not the order of the list on
// screen. A check has passed once its last step is behind the step that failed.
const STEPS = ["files", "live", "changed", "root", "signatures", "lists", "versions", "releases", "unlisted", "hash"];
const LAST_STEP = { files: "files", root: "root", signature: "signatures", expiry: "signatures", version: "versions",
  published: "releases", unlisted: "unlisted", hash: "hash" };

const REBUILD = "저장소를 다시 만드세요.";
const RESELECT = "다시 고르세요.";
const CHECK_COMMAND = "docker compose exec rms node scripts/publishTuf.js --check";
const LIMITS = "메타데이터 1 MB · releases.json 128 kB · 설치 파일 2 GB";
const fileName = (path) => (path ?? "").split("/").pop();
const versionIn = (path) => /^targets\/[^/]+\/[^/]+\/([^/]+)\//.exec(path ?? "")?.[1] ?? null;
const shortHash = (hash) => (hash ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : "?");
const liveVersion = (ctx) => ctx.published?.versions.timestamp ?? "?";
const nextVersion = (ctx) => (ctx.published ? ctx.published.versions.timestamp + 1 : "N");
const roleOf = (code) => `${code.split("_")[0].toLowerCase()}.json`;
const signedBy = (reason) => /signed by (\d+)\/(\d+) keys/.exec(reason);

const signature = (reason, ctx, code) => {
  const role = roleOf(code);
  const keys = signedBy(reason);
  const live = ctx.published?.versions.root ?? "?";
  const root = ctx.staged?.root?.version ?? live;
  if (!keys)
    return {
      title: "메타데이터가 서로 맞지 않습니다",
      file: `metadata/${role}`,
      short: `${role}: 서명된 길이 · 해시 · 버전과 다름`,
      details: [["서버가 알린 이유", reason]],
      fix: `서명한 뒤 파일이 바뀌었거나 다른 저장소의 파일이 섞였습니다. 폴더를 고치지 말고 ${REBUILD}`,
    };
  return {
    title: "서명이 현재 키와 맞지 않습니다",
    file: `metadata/${role}`,
    short: `${role}: 등록된 ${role.replace(".json", "")} 키의 서명 ${keys[1]}/${keys[2]}`,
    details: [
      ["필요한 서명", `${root === live ? "게시된" : "새"} root v${root}에 등록된 ${role.replace(".json", "")} 키 1개 중 ${keys[2]}개`],
      ["맞은 서명", `${keys[1]}개 (root v${root}에 없는 키로 서명됨)`],
    ],
    fix: `plan-${nextVersion(ctx)}.json의 keys가 지금 쓰는 trust 폴더(%USERPROFILE%\\.thread-trust\\trust-…)의 키를 가리키는지 확인하고 ${REBUILD}`,
  };
};

const rootSignature = (reason, ctx) => {
  const live = ctx.published?.versions.root ?? "?";
  const next = ctx.staged?.root?.version ?? "?";
  const keys = signedBy(reason);
  return {
    title: "게시된 root가 서명하지 않은 root입니다",
    file: `metadata/${next}.root.json`,
    short: `root v${next}에 root v${live}의 서명 없음${keys ? ` (${keys[1]}/${keys[2]})` : ""}`,
    details: [
      ["게시된 root", `v${live} (만료 ${formatDate(ctx.published?.expires.root)})`],
      keys
        ? [`새 root v${next} 서명`, `새 root 키 1/1 · 이전 root v${live} 키 ${keys[1]}/${keys[2]}`]
        : ["서버가 알린 이유", reason],
    ],
    fix: "root를 바꿀 때는 지금 trust 폴더로 pnpm cert:desktop:renew를 실행해 만든 root만 이어 쓸 수 있습니다. 새로 create한 root는 여기서 게시할 수 없습니다.",
  };
};

const rootFormat = (short) => (reason, ctx) => ({
  title: "새 root를 쓸 수 없습니다",
  file: "metadata/root.json",
  short,
  details: ctx.staged?.root ? [["새 root", `v${ctx.staged.root.version} · 만료 ${formatDate(ctx.staged.root.expires)}`]] : [],
  fix: `pnpm cert:desktop:renew로 만든 root.json인지, 만료되지 않았는지 확인하고 ${REBUILD}`,
});

const rootHistory = (short) => (reason) => ({
  title: "이전 root 기록이 맞지 않습니다",
  file: reason || "metadata/root.json",
  short,
  details: [["필요한 파일", "metadata/1.root.json부터 지금 버전까지 빠짐없이, 마지막은 root.json과 같은 파일"]],
  fix: `previous로 가장 최근에 게시한 repo 폴더를 넣어 ${REBUILD}`,
});

const releaseList = (short) => (reason) => ({
  title: "releases.json과 targets.json의 목록이 다릅니다",
  file: "targets/releases.json",
  short,
  details: reason ? [["항목", reason]] : [],
  fix: `releases.json은 손으로 고치지 말고 updateRepository로 ${REBUILD}`,
});

const installer = (title, short, fix) => (reason, ctx) => {
  const path = reason.split(": ")[0];
  const signed = ctx.staged?.entries?.get(path);
  const picked = ctx.sorted?.repository.find((file) => file.path === path);
  return {
    title,
    file: path,
    short: `${versionIn(path) ? `${versionIn(path)} ` : ""}${fileName(path)} ${short}`,
    details: [
      signed && ["서명된 값", `${formatSize(signed.length)} · sha256 ${shortHash(signed.sha256)}`],
      picked && ["고른 파일", formatSize(picked.size)],
    ],
    fix,
  };
};

const changedRoot = (reason) => ({
  // RMS finds it before it looks at the new root.
  check: "root",
  title: "이미 게시된 root와 다른 root 파일입니다",
  file: reason,
  short: `${fileName(reason)}의 내용이 게시본과 다름`,
  fix: `previous로 가장 최근에 게시한 repo 폴더를 넣어 ${REBUILD} 새로 create한 trust 폴더로 만든 저장소는 여기서 게시할 수 없습니다. root는 지금 trust 폴더로 pnpm cert:desktop:renew를 실행해 만든 것만 이어 쓸 수 있습니다.`,
});

const changedRelease = (reason, ctx) => {
  const live = ctx.published?.releases.find((row) => row.path === reason);
  const signed = ctx.staged?.entries?.get(reason);
  const sameFile = live && signed && live.sha256 === signed.sha256;
  const text = (row) =>
    `${formatSize(row.length)} · ${sameFile ? (row.mandatory ? "필수" : "선택") : `sha256 ${shortHash(row.sha256)}`}`;
  return {
    title: sameFile ? "이미 게시된 릴리스의 정보가 바뀌었습니다" : "이미 게시된 파일이 바뀌었습니다",
    file: reason,
    short: `${versionIn(reason) ? `${versionIn(reason)} ` : ""}${fileName(reason)} ${sameFile ? "필수 여부 등이 게시본과 다름" : "해시가 게시본과 다름"}`,
    details: [live && ["게시본", text(live)], signed && ["고른 저장소", text(signed)]],
    fix: sameFile
      ? `한 번 게시한 버전은 필수 여부도 바꿀 수 없습니다. 새 버전 번호로 ${REBUILD}`
      : `한 번 게시한 버전 번호는 다시 쓸 수 없습니다. 새 버전 번호로 빌드해 ${REBUILD}`,
  };
};

const session = (title, fix) => () => ({ title, fix, again: true });
const broken = (short) =>
  session("올리는 중에 조각이 어긋났습니다", `${short} 다시 올리세요. 계속되면 관리자 웹과 RMS를 같은 버전으로 배포했는지 확인하세요.`);

// check + step: a refusal of the repository, shown with the list of checks. Without them the server or the
// connection failed. again: the same folder can be tried again.
const FAILURES = {
  // Found in the browser.
  NOT_A_REPOSITORY: {
    text: (reason, ctx) => ({
      title: "repo-N 폴더가 아닙니다",
      details: [["없는 폴더", (ctx.sorted?.missing ?? []).map((area) => `${area}/`).join(" · ")]],
      fix: ".local\\release\\repo-N처럼 바로 아래에 metadata/와 targets/가 있는 폴더를 통째로 고르세요.",
    }),
  },
  LOCAL_FILE_CHANGED: {
    text: (reason, ctx) => ({
      title: "고른 뒤에 폴더 안 파일이 바뀌었습니다",
      file: ctx.path,
      fix: `파일을 옮기거나 지웠거나 다시 만들었습니다. 저장소가 다 만들어진 뒤 폴더를 ${RESELECT}`,
    }),
  },
  ALREADY_PUBLISHED: {
    check: "version",
    step: "versions",
    text: (reason, ctx) => ({
      title: "이미 게시된 저장소입니다",
      file: "metadata/timestamp.json",
      short: `v${liveVersion(ctx)} = 게시본 v${liveVersion(ctx)}`,
      details: [["게시본", `v${liveVersion(ctx)}, 고른 저장소와 모든 파일이 같습니다`]],
      fix: `게시할 것이 없습니다. 새 저장소라면 plan의 version을 ${nextVersion(ctx)} 이상으로 두고 ${REBUILD}`,
    }),
  },

  // File composition.
  FORBIDDEN_FILE: {
    check: "files",
    step: "files",
    text: (reason) => ({
      title: "서버로 보내면 안 되는 파일이 있습니다",
      file: reason,
      short: `${reason} (키 · 비밀번호 · 계획 파일)`,
      fix: `키와 비밀번호는 %USERPROFILE%\\.thread-trust에만 둡니다. 폴더에서 이 파일을 지우고 ${RESELECT}`,
    }),
  },
  INVALID_PATH: {
    check: "files",
    step: "files",
    text: (reason) => ({
      title: "쓸 수 없는 파일 경로입니다",
      file: reason,
      short: reason || "허용되지 않는 경로",
      fix: `저장소 폴더 안 이름을 바꾸지 말고 ${REBUILD}`,
    }),
  },
  EMPTY_FILE: {
    check: "files",
    step: "files",
    text: (reason) => ({
      title: "빈 파일이 있습니다",
      file: reason,
      short: `${reason}: 0 B`,
      fix: `저장소를 만들다 멈췄거나 복사가 끊긴 폴더입니다. ${REBUILD}`,
    }),
  },
  FILE_TOO_LARGE: {
    check: "files",
    step: "files",
    text: (reason, ctx) => ({
      title: "파일이 너무 큽니다",
      file: reason,
      short: `${reason}: 한도 초과`,
      details: [
        ["크기", formatSize(ctx.sorted?.repository.find((file) => file.path === reason)?.size ?? 0)],
        ["한도", LIMITS],
      ],
      fix: `맞는 파일인지 확인하고 ${REBUILD}`,
    }),
  },
  TOO_MANY_FILES: {
    check: "files",
    step: "files",
    text: () => ({
      title: "파일이 너무 많습니다",
      short: "한 번에 256개까지",
      fix: `한 번에 올릴 수 있는 파일은 256개입니다. repo-N 폴더가 맞는지 확인하고 ${RESELECT}`,
    }),
  },
  REQUIRED_FILE_MISSING: {
    check: "files",
    step: "files",
    text: (reason) => ({
      title: "필요한 파일이 없습니다",
      file: reason,
      short: `${reason} 없음`,
      details: [["필요한 파일", "metadata의 root · targets · snapshot · timestamp.json과 targets/releases.json"]],
      fix: `저장소를 만들다 멈췄을 수 있습니다. READY 파일이 있는 폴더인지 확인하고, 없으면 ${REBUILD}`,
    }),
  },
  INVALID_PUBLIC_ARTIFACT: {
    check: "files",
    step: "files",
    text: (reason) => ({
      title: "파일을 읽을 수 없거나 크기가 맞지 않습니다",
      file: reason,
      short: `${reason || "메타데이터"}: 비었거나 한도 초과`,
      details: [["한도", LIMITS]],
      fix: REBUILD,
    }),
  },

  // The published repository itself.
  PUBLISHED_REPOSITORY_MISSING: {
    text: (reason) => ({
      title: "서버에 게시된 저장소가 없습니다",
      file: reason,
      fix: "이 화면은 이미 게시된 root를 기준으로만 검증합니다. docs/production.md 6.4 절차(SSH)로 먼저 게시하세요.",
    }),
  },
  PUBLISHED_REPOSITORY_INVALID: {
    text: (reason) => ({
      title: "서버의 게시본을 읽을 수 없습니다",
      file: reason,
      fix: `고른 폴더가 아니라 서버의 문제입니다. 서버에서 ${CHECK_COMMAND}로 확인하세요.`,
    }),
  },

  // Root.
  INVALID_ROOT_SIZE: { check: "root", step: "root", text: rootFormat("root.json이 비었거나 1 MB보다 큼") },
  INVALID_ROOT_METADATA: { check: "root", step: "root", text: rootFormat("root.json의 형식이 맞지 않음") },
  INVALID_ROOT_POLICY: { check: "root", step: "root", text: rootFormat("root가 만료됐거나 consistent_snapshot을 씀") },
  INVALID_ROOT_ROLE: { check: "root", step: "root", text: rootFormat("역할마다 키가 하나가 아님") },
  INVALID_ROOT_KEY: { check: "root", step: "root", text: rootFormat("ed25519가 아닌 키가 있음") },
  ROOT_ROLE_KEYS_MUST_DIFFER: { check: "root", step: "root", text: rootFormat("역할끼리 같은 키를 씀") },
  ROOT_ROLLBACK: {
    check: "root",
    step: "root",
    text: (reason, ctx) => {
      const live = ctx.published?.versions.root ?? "?";
      const next = ctx.staged?.root?.version ?? "?";
      return {
        title: live === next ? "같은 버전의 root가 게시본과 다릅니다" : "root 버전이 게시본보다 낮습니다",
        file: "metadata/root.json",
        short: live === next ? `root v${next}의 내용이 게시본과 다름` : `root v${next} < 게시본 v${live}`,
        details: [["게시된 root", `v${live}`], ["고른 저장소", `v${next}`]],
        fix: `지금 앱에 들어 있는 root.json(apps/desktop/public/resources/update-trust)과 그 trust 폴더로 ${REBUILD}`,
      };
    },
  },
  ROOT_VERSION_GAP: {
    check: "root",
    step: "root",
    text: (reason, ctx) => {
      const live = ctx.published?.versions.root ?? "?";
      const next = ctx.staged?.root?.version ?? "?";
      return {
        title: "root 버전을 건너뛰었습니다",
        file: "metadata/root.json",
        short: `root v${live} 다음은 v${ctx.published ? live + 1 : "?"}인데 v${next}`,
        details: [["게시된 root", `v${live}`], ["고른 저장소", `v${next}`]],
        fix: "root는 한 번에 한 버전씩만 올릴 수 있습니다. 중간 버전 root로 만든 저장소를 먼저 게시하세요.",
      };
    },
  },
  ROOT_UPDATE_REJECTED: { check: "root", step: "root", text: rootSignature },
  ROOT_CHAIN_BROKEN: { check: "root", step: "root", text: rootSignature },
  ROOT_HISTORY_MISSING: { check: "root", step: "root", text: rootHistory("이전 버전 root 파일이 없음") },
  ROOT_HISTORY_MISMATCH: { check: "root", step: "root", text: rootHistory("파일 이름과 root 버전이 다름") },
  VERSIONED_ROOT_MISMATCH: { check: "root", step: "root", text: rootHistory("root.json이 마지막 버전 파일과 다름") },

  // Signatures, versions, expiry.
  TIMESTAMP_REJECTED: { check: "signature", step: "signatures", text: signature },
  SNAPSHOT_REJECTED: { check: "signature", step: "signatures", text: signature },
  TARGETS_REJECTED: { check: "signature", step: "signatures", text: signature },
  UNPINNED_METADATA: {
    check: "signature",
    step: "lists",
    text: (reason) => ({
      title: "메타데이터에 해시가 빠져 있습니다",
      file: reason && `metadata/${reason}`,
      short: `${reason}: 길이 · 해시로 고정되지 않음`,
      fix: `다른 도구로 만든 메타데이터는 게시할 수 없습니다. updateRepository로 ${REBUILD}`,
    }),
  },
  DELEGATIONS_NOT_SUPPORTED: {
    check: "signature",
    step: "lists",
    text: () => ({
      title: "위임된 targets는 쓸 수 없습니다",
      file: "metadata/targets.json",
      short: "targets.json에 위임(delegations)이 있음",
      fix: `다른 도구로 만든 메타데이터는 게시할 수 없습니다. updateRepository로 ${REBUILD}`,
    }),
  },
  METADATA_EXPIRED: {
    check: "expiry",
    step: "signatures",
    text: (reason, ctx) => {
      const role = /(\w+)\.json/.exec(reason)?.[1] ?? "timestamp";
      const expires = ctx.staged?.[role]?.expires;
      const days = Math.floor((ctx.now - Date.parse(expires)) / 86400000);
      return {
        title: "이미 만료된 메타데이터가 있습니다",
        file: `metadata/${role}.json`,
        short: `${role}.json ${formatDateTime(expires)} 만료`,
        details: [
          ["만료", `${formatDateTime(expires)}${days > 0 ? ` (${days}일 전)` : ""}`],
          ["지금", formatDateTime(ctx.now)],
        ],
        fix: "다시 서명해 만료일을 새로 정하세요. plan에서 expires를 빼면 1년입니다.",
      };
    },
  },
  VERSION_ROLLBACK: {
    check: "version",
    step: "versions",
    text: (reason, ctx) => {
      const live = liveVersion(ctx);
      const s = ctx.staged ?? {};
      const next = s.timestamp?.version ?? "?";
      const role = /^(\w+) published/.exec(reason)?.[1] ?? "timestamp";
      return {
        title: "메타데이터 버전이 게시본보다 크지 않습니다",
        file: `metadata/${role}.json`,
        short: `v${next} ≤ 게시본 v${live}`,
        details: [
          ["게시본", `v${live}${ctx.publishedAt ? ` (${formatDate(ctx.publishedAt)} 게시)` : ""}`],
          ["고른 저장소", `${ctx.sorted?.name ?? ""}: targets ${s.targets?.version ?? "?"} · snapshot ${s.snapshot?.version ?? "?"} · timestamp ${next}`],
        ],
        fix: `이전에 만든 저장소를 고른 것 같습니다. 가장 최근 저장소를 고르거나, plan의 version을 ${nextVersion(ctx)} 이상으로 · previous를 repo-${live}${ro(live)} 두고 다시 만드세요.`,
      };
    },
  },

  // Release list.
  RELEASE_CATALOG_MISSING: { check: "unlisted", step: "lists", text: releaseList("targets.json에 releases.json이 없음") },
  INVALID_RELEASE_CATALOG: { check: "unlisted", step: "lists", text: releaseList("releases.json의 형식이 맞지 않음") },
  INVALID_RELEASE: { check: "unlisted", step: "lists", text: releaseList("릴리스 항목의 형식이 맞지 않음") },
  INVALID_RELEASE_TARGET: { check: "unlisted", step: "lists", text: releaseList("releases.json의 항목이 targets.json과 다름") },
  DUPLICATE_RELEASE: { check: "unlisted", step: "lists", text: releaseList("같은 릴리스가 두 번 있음") },
  UNLISTED_TARGET: { check: "unlisted", step: "lists", text: releaseList("targets.json에만 있는 파일이 있음") },
  BETA_CANNOT_BE_MANDATORY: {
    check: "unlisted",
    step: "lists",
    text: (reason) => ({
      title: "베타 버전은 필수 업데이트로 게시할 수 없습니다",
      file: "metadata/targets.json",
      short: `${reason}: 베타인데 필수`,
      fix: `plan에서 이 릴리스의 mandatory를 false로 바꾸고 ${REBUILD}`,
    }),
  },
  UNEXPECTED_FILE: {
    check: "unlisted",
    step: "unlisted",
    text: (reason, ctx) => {
      const size = ctx.sorted?.repository.find((file) => file.path === reason)?.size;
      const root = /^metadata\/(\d+)\.root\.json$/.exec(reason);
      return {
        title: root ? "지금 root보다 높은 버전의 root 파일이 있습니다" : "targets.json에 없는 파일이 들어 있습니다",
        file: reason,
        short: root ? `${fileName(reason)} (root.json은 v${ctx.staged?.root?.version ?? "?"})` : `${fileName(reason)} (targets.json에 없음)`,
        details: [
          size !== undefined && ["크기", formatSize(size)],
          ["서명된 목록", "releases.json, win/x64/<버전>/installer.exe만 게시할 수 있습니다"],
        ],
        fix: `서명 목록에 없는 파일은 게시할 수 없습니다. 폴더에서 이 파일을 지우고 ${RESELECT}`,
      };
    },
  },
  UNLISTED_FILE: {
    check: "unlisted",
    step: "unlisted",
    text: (reason, ctx) => ({
      title: "targets.json에 없는 설치 파일이 들어 있습니다",
      file: reason,
      short: `${versionIn(reason) ?? ""} ${fileName(reason)} (targets.json에 없음)`.trim(),
      details: [["크기", formatSize(ctx.sorted?.repository.find((file) => file.path === reason)?.size ?? 0)]],
      fix: `이 버전을 게시하려면 plan의 releases에 넣어 저장소를 다시 만들고, 아니면 폴더에서 지우고 ${RESELECT}`,
    }),
  },

  // Published releases, file hashes.
  PUBLISHED_FILE_CHANGED: {
    check: "published",
    step: "changed",
    text: (reason, ctx) => (/^metadata\/\d+\.root\.json$/.test(reason) ? changedRoot : changedRelease)(reason, ctx),
  },
  PUBLISHED_RELEASE_CHANGED: { check: "published", step: "releases", text: changedRelease },
  PUBLISHED_RELEASE_REMOVED: {
    check: "published",
    step: "releases",
    text: (reason, ctx) => ({
      title: "이미 게시된 릴리스가 빠졌습니다",
      file: reason,
      short: `${versionIn(reason) ?? fileName(reason)}${eun(versionIn(reason) ?? 0)} 게시본에 있는데 새 저장소에 없음`,
      details: [["게시본", `릴리스 ${ctx.published?.releases.length ?? "?"}개`], ["고른 저장소", `릴리스 ${ctx.staged?.entries ? [...ctx.staged.entries.keys()].filter((name) => name !== "targets/releases.json").length : "?"}개`]],
      fix: `게시한 버전은 목록에서 뺄 수 없습니다. previous로 가장 최근에 게시한 repo 폴더(repo-${liveVersion(ctx)})를 넣어 ${REBUILD}`,
    }),
  },
  RELEASE_CATALOG_MISMATCH: {
    check: "hash",
    step: "lists",
    text: () => ({
      title: "releases.json이 서명된 내용과 다릅니다",
      file: "targets/releases.json",
      short: "releases.json의 길이나 해시가 targets.json과 다름",
      fix: `서명한 뒤 releases.json이 바뀌었습니다. 손으로 고치지 말고 ${REBUILD}`,
    }),
  },
  TARGET_FILE_MISSING: {
    check: "hash",
    step: "hash",
    text: installer("목록에 있는 설치 파일이 없습니다", "없음",
      `targets.json에 있지만 게시본에도, 고른 폴더에도 없는 파일입니다. 설치 파일까지 들어 있는 폴더인지 확인하고 ${RESELECT}`),
  },
  TARGET_FILE_MISMATCH: {
    check: "hash",
    step: "hash",
    text: installer("설치 파일이 서명된 내용과 다릅니다", "길이나 해시가 targets.json과 다름",
      `서명한 뒤 설치 파일이 바뀌었거나 덜 복사됐습니다. 빌드한 설치 파일로 ${REBUILD}`),
  },

  // Upload session and transport.
  SESSION_NOT_FOUND: {
    text: session("올려 둔 파일이 서버에 없습니다",
      "올린 파일은 마지막으로 쓴 뒤 24시간이 지나면 지워집니다. 같은 폴더를 다시 올리세요."),
  },
  SESSION_CHANGED: { text: session("검증하는 사이 올린 파일이 바뀌었습니다", "같은 폴더를 다시 올리세요.") },
  SESSION_PUBLISHED: { text: session("이미 게시를 마친 업로드입니다", "처음 화면의 현재 게시본과 게시 기록을 확인하세요.") },
  SESSION_TOO_LARGE: {
    text: (reason, ctx) => ({
      title: "한 번에 올릴 수 있는 크기를 넘었습니다",
      details: [["올릴 파일", formatSize(ctx.plan?.bytes ?? 0)], ["한도", "4 GB (TUF_UPLOAD_MAX_BYTES)"]],
      fix: "새 릴리스를 나눠서 게시하거나, 큰 파일이 잘못 들어 있지 않은지 확인하세요.",
    }),
  },
  TOO_MANY_SESSIONS: {
    text: () => ({
      title: "끝나지 않은 업로드가 이미 4개 있습니다",
      fix: "다른 창이나 다른 PC에서 올리는 중이면 끝내거나 취소하세요. 창이 갑자기 닫힌 업로드는 24시간 뒤에 저절로 지워집니다.",
      again: true,
    }),
  },
  NOT_VERIFIED: { text: session("검증을 통과한 상태가 아닙니다", "같은 폴더를 다시 올려 검증하세요.") },
  VERIFICATION_MISMATCH: { text: session("화면의 검증 결과가 최신이 아닙니다", "같은 폴더를 다시 올려 검증하세요.") },
  UPLOAD_NOT_FOUND: { text: broken("서버에 이 파일의 조각이 없습니다.") },
  UPLOAD_MISMATCH: { text: broken("같은 파일을 다른 크기로 올리고 있었습니다.") },
  UPLOAD_INCOMPLETE: { text: broken("서버에 빠진 조각이 있습니다.") },
  UPLOAD_SIZE_MISMATCH: { text: broken("합친 파일의 크기가 다릅니다.") },
  INVALID_FILE_SIZE: { text: broken("파일 크기가 맞지 않습니다.") },
  INVALID_TOTAL_CHUNKS: { text: broken("조각 수가 맞지 않습니다.") },
  INVALID_CHUNK_INDEX: { text: broken("조각 번호가 맞지 않습니다.") },
  CHUNK_SIZE_MISMATCH: { text: broken("조각의 크기가 다릅니다.") },
  CHUNK_FILE_MISSING: { text: broken("조각의 내용이 오지 않았습니다.") },
  INVALID_MULTIPART: { text: broken("조각의 형식을 읽지 못했습니다.") },
  NETWORK_ERROR: {
    text: (reason) => ({
      title: "서버에 연결하지 못했습니다",
      details: reason ? [["응답", reason]] : [],
      fix: "인터넷 연결과 RMS(https://rms.threadapp.kr) 상태를 확인하고 다시 해 보세요.",
      again: true,
    }),
  },
  AUTH_UNAVAILABLE: {
    text: () => ({
      title: "관리자 로그인을 확인하지 못했습니다",
      fix: "RMS가 API 서버의 답을 받지 못했습니다. API 서버(app-server) 상태를 확인하고 다시 해 보세요.",
      again: true,
    }),
  },
  SIGNED_OUT: {
    text: () => ({
      title: "로그인이 만료되었습니다",
      fix: "다시 로그인한 뒤 같은 폴더를 올리세요. 서버에 남은 임시 파일은 24시간 뒤에 저절로 지워집니다.",
      signIn: true,
    }),
  },

  // Publishing.
  PUBLISH_IN_PROGRESS: {
    text: () => ({
      title: "다른 게시가 진행 중입니다",
      fix: "관리자 웹의 다른 창이나 SSH 게시가 끝난 뒤 다시 검증하세요. 진행 중인 게시가 없는데 계속되면 docs/production.md 11장의 잠금(.publish.lock) 항목을 보세요.",
    }),
  },
  PUBLISH_FAILED: {
    text: (reason) => ({
      title: "파일을 옮기다가 실패해 되돌렸습니다",
      details: [["서버가 알린 이유", reason.replace("; the published repository was left unchanged", "")]],
      fix: "디스크 여유 등 서버 상태를 확인하고 다시 검증한 뒤 게시하세요.",
    }),
  },
  PUBLISH_ROLLBACK_FAILED: {
    damaged: true,
    text: (reason) => ({
      title: "게시에 실패했고 되돌리지도 못했습니다",
      details: [["서버가 알린 이유", reason]],
      fix: `게시본이 섞여 있을 수 있습니다. 다시 게시하기 전에 서버에서 ${CHECK_COMMAND}로 게시본을 확인하세요.`,
    }),
  },
  PUBLISH_INTERRUPTED: {
    damaged: true,
    text: () => ({
      title: "게시하는 중에 서버가 다시 시작됐습니다",
      fix: `옮기던 파일은 다음 게시를 시작할 때 되돌립니다. 서버에서 ${CHECK_COMMAND}로 게시본을 확인하고 다시 검증하세요.`,
    }),
  },
  RECOVERY_FAILED: {
    damaged: true,
    text: (reason) => ({
      title: "이전에 중단된 게시를 되돌리지 못했습니다",
      details: [["남은 작업 폴더", reason]],
      fix: `새 게시를 시작하지 않았습니다. 서버에서 ${CHECK_COMMAND}로 게시본을 확인하고 게시 볼륨의 .staging을 살펴보세요.`,
    }),
  },
  STAGED_FILE_CHANGED: {
    text: () => ({
      title: "게시용 사본이 올린 파일과 다릅니다",
      fix: "서버 디스크의 문제일 수 있습니다. 게시본은 바뀌지 않았습니다. 다시 검증하세요.",
    }),
  },
  PUBLISH_UNKNOWN: {
    // reason: SIGNED_OUT when the login ended before the result was known.
    text: (reason) => reason === "SIGNED_OUT" ? {
      title: "로그인이 만료되어 게시 결과를 확인하지 못했습니다",
      fix: "서버에서는 게시가 끝났을 수 있습니다. 다시 로그인한 뒤 현재 게시본과 게시 기록을 확인하세요.",
      signIn: true,
    } : {
      title: "게시 결과를 확인하지 못했습니다",
      fix: "서버에서는 게시가 계속되고 있을 수 있습니다. 연결을 확인하고 결과를 다시 확인하세요. 게시 기록에서도 볼 수 있습니다.",
    },
  },
  INTERNAL_ERROR: {
    text: (reason, ctx) => ({
      title: "서버에서 알 수 없는 오류가 났습니다",
      details: [["서버가 알린 이유", reason]],
      fix:
        ctx.published && ctx.staged?.root?.version > ctx.published.versions.root
          ? `새 root(v${ctx.staged.root.version})에 자기 서명이 없을 때도 이렇게 나옵니다. pnpm cert:desktop:renew로 만든 root인지 확인하세요. 아니면 RMS 로그를 확인하세요.`
          : "RMS 로그의 [tuf] 줄을 확인하고 다시 해 보세요.",
      again: true,
    }),
  },
};
FAILURES.INVALID_PUBLIC_PATH = FAILURES.INVALID_PATH;
export const KNOWN_CODES = Object.keys(FAILURES);
// The repository was refused (not: the server or the connection failed).
export const isRefusal = (code) => Boolean(FAILURES[code]?.check);

const unknown = {
  text: (reason, ctx, code) => ({
    title: code === "ENOSPC" ? "서버의 디스크가 가득 찼습니다" : "서버가 처리하지 못했습니다",
    details: [["서버가 알린 이유", reason]],
    fix: "서버의 디스크 여유와 RMS 로그의 [tuf] 줄을 확인하고 다시 해 보세요.",
    again: true,
  }),
};

// ctx: { published, publishedAt, staged, sorted, plan, now, path, metadataChecked }.
// metadataChecked: the metadata check had passed and the failure came while sending the rest.
export function describeFailure({ code, reason = "" }, ctx = {}) {
  const entry = FAILURES[code] ?? unknown;
  const text = entry.text(reason, ctx, code);
  const check = text.check ?? entry.check ?? null;
  const failed = STEPS.indexOf(entry.step);
  const passed = CHECKS.map(([id]) => id).filter((id) => {
    if (!check || id === check) return false;
    if (ctx.metadataChecked) return id !== "hash";
    return STEPS.indexOf(LAST_STEP[id]) < failed;
  });
  // targets.json is the last file whose signature is checked before its expiry.
  if (code === "METADATA_EXPIRED" && /targets\.json/.test(reason)) passed.push("signature");
  return {
    code,
    check,
    passed,
    damaged: Boolean(entry.damaged),
    again: Boolean(text.again),
    signIn: Boolean(text.signIn),
    title: text.title,
    file: text.file || ctx.path || null,
    short: text.short ?? "",
    details: (text.details ?? []).filter((row) => row && row[1]),
    fix: text.fix,
  };
}

// Files that stop the upload in the browser, by kind.
const STOPPED = {
  key: {
    label: "개인키",
    step: "키 파일이 있어 멈춤",
    title: "폴더 안에 개인키 파일이 있습니다",
    fix: `키는 %USERPROFILE%\\.thread-trust의 trust 폴더에만 둡니다. repo 폴더에 복사된 키를 지우고 ${RESELECT}`,
  },
  passphrase: {
    label: "키 비밀번호",
    step: "비밀번호 파일이 있어 멈춤",
    title: "폴더 안에 키 비밀번호 파일이 있습니다",
    fix: `비밀번호 파일은 %USERPROFILE%\\.thread-trust에만 둡니다. repo 폴더에 복사된 파일을 지우고 ${RESELECT}`,
  },
  plan: {
    label: "릴리스 계획",
    step: "계획 파일이 있어 멈춤",
    title: "폴더 안에 릴리스 계획 파일이 있습니다",
    fix: `plan-N.json은 repo-N 폴더 밖(.local\\release)에 둡니다. .local\\release가 아니라 그 안의 repo-N 폴더를 ${RESELECT}`,
  },
  env: {
    label: "환경 변수",
    step: "환경 변수 파일이 있어 멈춤",
    title: "폴더 안에 환경 변수 파일이 있습니다",
    fix: `비밀값이 들어 있을 수 있는 파일입니다. 폴더에서 지우고 ${RESELECT}`,
  },
  secret: {
    label: "비밀 파일",
    step: "비밀 파일이 있어 멈춤",
    title: "폴더 안에 비밀로 보이는 파일이 있습니다",
    fix: `이름에 secret이나 private이 들어 있는 파일은 보내지 않습니다. 폴더에서 지우고 ${RESELECT}`,
  },
};
export const stoppedLabel = (kind) => STOPPED[kind].label;
// For the number of files: their kind when they are all alike.
export const stoppedFilesLabel = (forbidden) =>
  forbidden.every(({ kind }) => kind === forbidden[0].kind) ? `${stoppedLabel(forbidden[0].kind)} 파일` : "보내면 안 되는 파일";

export function describeStop(sorted) {
  const [first, ...rest] = sorted.forbidden;
  if (!first) return { ...describeFailure({ code: "NOT_A_REPOSITORY" }, { sorted }), step: "repo-N 폴더가 아님", label: null };
  const { label, step, title, fix } = STOPPED[first.kind];
  const type = first.kind === "key" ? `${first.path.split(".").pop().toUpperCase()} ${label}` : label;
  return {
    code: "FORBIDDEN_FILE",
    label,
    step,
    title,
    file: first.path,
    fix,
    details: [
      ["찾은 파일", `${first.path} (${type}, ${formatSize(first.size)})${rest.length ? ` 외 ${rest.length}개` : ""}`],
      ["서버로 보낸 것", "없음 (폴더를 확인하는 단계에서 멈춤)"],
    ],
  };
}
