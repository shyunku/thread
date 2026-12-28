// Test data only: a synthetic repository, what is published before it, and an RMS that lives in memory.
import { ApiError } from "./api";

export const NOW = Date.parse("2027-01-14T01:41:20Z");
export const installerPath = (version) => `targets/win/x64/${version}/installer.exe`;
export const hashOf = (text) => text.padEnd(64, "0");
const expires = (role) => (role === "root" ? "2031-09-30T00:00:00.000Z" : "2028-01-07T00:00:00.000Z");
const ROLES = ["root", "targets", "snapshot", "timestamp"];

export const release = (version, { mandatory = false, status = "published", length = 10 } = {}) => ({
  path: installerPath(version), platform: "win", arch: "x64", version, mandatory, length, sha256: hashOf(version), status });

export const published = (version = 31, releases = [release("2.7.2"), release("2.7.1")]) => ({
  versions: { root: 1, targets: version, snapshot: version, timestamp: version },
  expires: Object.fromEntries(ROLES.map((role) => [role, expires(role)])),
  warnings: [],
  releases,
});

export const entry = (path, content = "x") => {
  const file = new File([content], path.split("/").pop());
  return { path, size: file.size, file };
};

// repo-32: 2.8.0 is new, the two older installers are the published ones.
export function repository({ version = 32, versions = ["2.8.0", "2.7.2", "2.7.1"], installers = versions, extra = [], omit = [] } = {}) {
  const metadata = (role) => JSON.stringify({
    signed: {
      version: role === "root" ? 1 : version,
      expires: expires(role),
      ...(role === "targets" && {
        targets: Object.fromEntries([["releases.json", { length: 2, hashes: { sha256: hashOf("catalog") } }],
          ...versions.map((name) => [installerPath(name).slice("targets/".length), { length: 10, hashes: { sha256: hashOf(name) } }])]),
      }),
    },
  });
  return {
    name: `repo-${version}`,
    files: [
      ...installers.map((name) => entry(installerPath(name), "0123456789")),
      entry("targets/releases.json", "{}"),
      ...["timestamp", "snapshot", "targets", "root"].map((role) => entry(`metadata/${role}.json`, metadata(role))),
      entry("metadata/1.root.json", metadata("root")),
      entry("READY", "ok"),
    ].filter((file) => !omit.includes(file.path)).concat(extra),
  };
}

export const verified = (overrides = {}) => ({
  ok: true,
  alreadyPublished: false,
  verificationId: "verification-1",
  current: published().versions,
  next: { root: 1, targets: 32, snapshot: 32, timestamp: 32 },
  rootRotation: null,
  expires: { ...published().expires, targets: "2028-01-14T00:00:00.000Z" },
  releases: [release("2.8.0", { status: "new" }), release("2.7.2"), release("2.7.1")],
  warnings: [],
  plan: [
    { path: installerPath("2.8.0"), phase: "installers", action: "add", size: 10 },
    { path: "targets/releases.json", phase: "catalog", action: "replace", size: 2 },
    { path: "metadata/1.root.json", phase: "root-history", action: "unchanged", size: 9 },
    { path: "metadata/targets.json", phase: "metadata", action: "replace", size: 9 },
    { path: "metadata/timestamp.json", phase: "timestamp", action: "replace", size: 9 },
  ],
  ...overrides,
});

// The client that PublishFlow talks to. answers.<method>: a function that replaces the default answer.
// calls: what was asked for, in order.
export function fakeClient(answers = {}) {
  const calls = [];
  const sessions = new Set();
  let made = 0;
  const server = {
    published: () => published(),
    history: () => ({ entries: [] }),
    publicTimestamp: () => ({ version: 31, at: "Thu, 07 Jan 2027 07:20:00 GMT" }),
    createSession: () => {
      const id = `session-${++made}`;
      sessions.add(id);
      return { id, limits: { chunkSize: 4 } };
    },
    getSession: () => ({ state: "open", files: [], verification: null, lastFailure: null }),
    putChunk: () => ({}),
    completeFile: () => ({}),
    check: () => ({ ok: true, missing: [installerPath("2.8.0")] }),
    verify: () => verified(),
    publish: () => ({ ...verified(), servedMatches: true }),
    deleteSession: (id) => {
      if (!sessions.delete(id)) throw new ApiError("SESSION_NOT_FOUND");
      return null;
    },
    deleteSessionOnExit: (id) => sessions.delete(id),
  };
  const client = { calls, sessions, answers };
  for (const name of Object.keys(server)) {
    client[name] = (...args) => {
      const path = name === "putChunk" ? `${args[1].path}#${args[1].index}` : name === "completeFile" ? args[1] : null;
      calls.push(path ? `${name} ${path}` : name);
      if (name === "deleteSessionOnExit") return server[name](...args);
      return Promise.resolve().then(() => (answers[name] ?? server[name])(...args));
    };
  }
  return client;
}

export const lost = () => {
  throw new ApiError("NETWORK_ERROR");
};
