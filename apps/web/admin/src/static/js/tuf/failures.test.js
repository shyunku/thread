import fs from "fs";
import path from "path";
import { sortFolder } from "./folder";
import { CHECKS, KNOWN_CODES, describeFailure, describeStop, isRefusal, stoppedFilesLabel, stoppedLabel } from "./failures";
import { planUpload, readStaged } from "./plan";
import { NOW, entry, installerPath, published, repository } from "./testFixtures";

// Every SOME_CODE in quotes in the RMS code that answers the admin API.
function serverCodes() {
  const rms = path.resolve(process.cwd(), "../../../services/rms/src");
  const files = ["modules/tufPublish.js", "modules/tufRepositoryRules.cjs", "modules/tufUploads.js", "routers/adminTuf.js"];
  const codes = new Set();
  for (const file of files) {
    const source = fs.readFileSync(path.join(rms, file), "utf8");
    for (const [, code] of source.matchAll(/["'`]([A-Z]+(?:_[A-Z0-9]+)+)(?=["'`:])/g)) codes.add(code);
    for (const [code] of source.matchAll(/\b[A-Z]+(?:_[A-Z]+)+(?=: \d{3})/g)) codes.add(code); // STATUS
  }
  codes.delete("EXPIRES_SOON"); // a warning of a passed verification
  return [...codes].sort();
}

let ctx;
beforeAll(async () => {
  const sorted = sortFolder(repository());
  const staged = await readStaged(sorted.repository);
  ctx = { published: published(), publishedAt: "2027-01-07T07:20:00Z", sorted, staged, now: NOW,
    plan: planUpload(sorted.repository, staged, published()), path: null };
});

test("finds the server's codes, so the next test means something", () => {
  const codes = serverCodes();
  expect(codes.length).toBeGreaterThan(50);
  expect(codes).toEqual(expect.arrayContaining(["VERSION_ROLLBACK", "TARGETS_REJECTED", "METADATA_EXPIRED", "UNLISTED_FILE",
    "TOO_MANY_SESSIONS", "PUBLISH_ROLLBACK_FAILED", "INVALID_MULTIPART", "INTERNAL_ERROR"]));
});

test("every code the server can answer has its own Korean text", () => {
  const missing = serverCodes().filter((code) => !KNOWN_CODES.includes(code));
  expect(missing).toEqual([]);
});

test("every text is complete, with and without context", () => {
  for (const code of KNOWN_CODES) {
    for (const context of [ctx, {}, { published: null, staged: null, sorted: null, plan: null, now: NOW }]) {
      for (const reason of ["", installerPath("2.8.0"), "metadata/2.root.json", "targets was signed by 0/1 keys", "timestamp published 31, staged 30"]) {
        const text = describeFailure({ code, reason }, context);
        const shown = [text.title, text.fix, text.short, text.file ?? "", ...text.details.flat()].join("\n");
        expect(`${code}: ${text.title}`).toMatch(/[가-힣]/);
        expect(`${code}: ${text.fix}`).toMatch(/[가-힣]/);
        expect(`${code}: ${shown}`).not.toMatch(/undefined|NaN|null|\[object/);
        if (text.check) expect(`${code}: ${text.short}`).not.toBe(`${code}: `);
      }
    }
  }
});

test("a code from a newer server is shown as it is, with what the server said", () => {
  expect(KNOWN_CODES).not.toContain("SOMETHING_NEW");
  const text = describeFailure({ code: "SOMETHING_NEW", reason: "details" }, ctx);
  expect(text).toMatchObject({ code: "SOMETHING_NEW", check: null, again: true, details: [["서버가 알린 이유", "details"]] });
});

test("refusals of the repository belong to a check, broken connections do not", () => {
  const checks = CHECKS.map(([id]) => id);
  for (const code of ["VERSION_ROLLBACK", "TARGETS_REJECTED", "TARGET_FILE_MISMATCH", "FORBIDDEN_FILE"]) {
    expect(isRefusal(code)).toBe(true);
    expect(checks).toContain(describeFailure({ code }, ctx).check);
  }
  for (const code of ["NETWORK_ERROR", "SIGNED_OUT", "TOO_MANY_SESSIONS", "PUBLISH_FAILED"]) {
    expect(isRefusal(code)).toBe(false);
    expect(describeFailure({ code }, ctx).check).toBeNull();
  }
});

// RMS works through files, root, signatures and expiry, lists, versions, published releases, unlisted
// files, hashes. A row counts as passed only when RMS had finished it.
test.each([
  ["FORBIDDEN_FILE", "", []],
  ["ROOT_UPDATE_REJECTED", "root was signed by 0/1 keys", ["files"]],
  ["TARGETS_REJECTED", "targets was signed by 0/1 keys", ["files", "root"]],
  ["METADATA_EXPIRED", "Final timestamp.json is expired", ["files", "root"]],
  ["METADATA_EXPIRED", "targets.json is expired", ["files", "root", "signature"]],
  ["VERSION_ROLLBACK", "timestamp published 31, staged 30", ["files", "root", "signature", "expiry"]],
  ["PUBLISHED_RELEASE_CHANGED", installerPath("2.7.2"), ["files", "root", "signature", "version", "expiry"]],
  ["UNLISTED_FILE", installerPath("9.9.9"), ["files", "root", "signature", "version", "expiry", "published"]],
  ["TARGET_FILE_MISMATCH", `${installerPath("2.8.0")}: Expected hash`, ["files", "root", "signature", "version", "expiry", "unlisted", "published"]],
])("%s (%s) shows what had passed", (code, reason, passed) => {
  expect(new Set(describeFailure({ code, reason }, ctx).passed)).toEqual(new Set(passed));
});

test("names the file, the numbers and the way out", () => {
  expect(describeFailure({ code: "VERSION_ROLLBACK", reason: "targets published 31, staged 30" }, ctx)).toMatchObject({
    file: "metadata/targets.json", short: "v32 ≤ 게시본 v31", fix: expect.stringContaining("plan의 version을 32 이상") });
  expect(describeFailure({ code: "TARGET_FILE_MISMATCH", reason: `${installerPath("2.8.0")}: Expected hash` }, ctx)).toMatchObject({
    file: installerPath("2.8.0"), short: "2.8.0 installer.exe 길이나 해시가 targets.json과 다름" });
  expect(describeFailure({ code: "NETWORK_ERROR" }, { ...ctx, path: "targets/releases.json" })).toMatchObject({
    file: "targets/releases.json", again: true });
  expect(describeFailure({ code: "SIGNED_OUT" }, ctx).signIn).toBe(true);
  expect(describeFailure({ code: "PUBLISH_ROLLBACK_FAILED", reason: "ENOSPC; check" }, ctx).damaged).toBe(true);
});

test("every kind of file that stops the upload has its text", () => {
  for (const [name, kind] of [["root.pem", "key"], ["release-passphrases.json", "passphrase"], ["plan-32.json", "plan"], [".env", "env"], ["client_secret.json", "secret"]]) {
    const sorted = sortFolder({ name: "repo-32", files: [entry(`metadata/${name}`, "abc"), entry("targets/private.txt")] });
    const text = describeStop(sorted);
    expect(sorted.forbidden[0].kind).toBe(kind);
    expect(stoppedLabel(kind)).toBe(text.label);
    expect(text).toMatchObject({ code: "FORBIDDEN_FILE", file: `metadata/${name}`, title: expect.stringMatching(/[가-힣]/), fix: expect.stringMatching(/[가-힣]/) });
    expect(text.details[0][1]).toContain("외 1개");
  }
  const notRepository = describeStop(sortFolder({ name: "dist", files: [entry("metadata/root.json")] }));
  expect(notRepository).toMatchObject({ code: "NOT_A_REPOSITORY", details: [["없는 폴더", "targets/"]] });
});

test("different kinds of forbidden files are not all called by the first one", () => {
  const forbidden = (...names) => sortFolder({ name: "repo-32", files: names.map((name) => entry(name)) }).forbidden;
  expect(stoppedFilesLabel(forbidden("a.pem", "b.key"))).toBe("개인키 파일");
  const mixed = forbidden(".env", "plan-32.json", "a.pem");
  expect(stoppedFilesLabel(mixed)).toBe("보내면 안 되는 파일");
  const text = describeStop({ forbidden: mixed, missing: [] });
  expect(text).toMatchObject({ file: "a.pem", title: "폴더 안에 개인키 파일이 있습니다" });
  expect(text.details[0][1]).toMatch(/^a\.pem .* 외 2개$/);
});

test("a changed root file is a matter of the root, not of the version number of a release", () => {
  const root = describeFailure({ code: "PUBLISHED_FILE_CHANGED", reason: "metadata/1.root.json" }, ctx);
  expect(root).toMatchObject({ check: "root", file: "metadata/1.root.json", passed: ["files"] });
  expect(root.fix).toContain("cert:desktop:renew");
  expect(root.fix).toContain("previous");
  expect(root.fix).not.toContain("새 버전 번호");
  const release = describeFailure({ code: "PUBLISHED_FILE_CHANGED", reason: installerPath("2.7.2") }, ctx);
  expect(release).toMatchObject({ check: "published", fix: expect.stringContaining("새 버전 번호") });
});

test("an unknown result says when the login is what is missing", () => {
  expect(describeFailure({ code: "PUBLISH_UNKNOWN" }, ctx).signIn).toBe(false);
  expect(describeFailure({ code: "PUBLISH_UNKNOWN", reason: "SIGNED_OUT" }, ctx)).toMatchObject({ signIn: true, fix: expect.stringContaining("다시 로그인") });
});
