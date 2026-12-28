import { sortFolder } from "./folder";
import { describeFailure } from "./failures";
import { planUpload, readStaged } from "./plan";
import { NOW, published, release, repository, verified } from "./testFixtures";
import { describeNew, earliestExpiry, failedChecks, foldText, historyRows, newestVersion, passedChecks, publishOrder, typedVersionFor,
  uploadProgress } from "./view";

test("finds the newest version, not the last one in the list", () => {
  expect(newestVersion([release("2.9.0"), release("2.10.0"), release("2.2.0")])).toBe("2.10.0");
  expect(newestVersion([release("2.8.0-beta.1"), release("2.8.0")])).toBe("2.8.0");
  expect(newestVersion([])).toBeNull();
  expect(earliestExpiry({ root: "2031-01-01T00:00:00Z", timestamp: "2028-01-07T00:00:00Z" })).toBe("2028-01-07T00:00:00Z");
});

test("asks for the metadata version only for a new root or a mandatory release", () => {
  expect(typedVersionFor(verified())).toBeNull();
  expect(typedVersionFor(verified({ rootRotation: { from: 1, to: 2 } }))).toBe("32");
  expect(typedVersionFor(verified({ releases: [release("2.8.0", { status: "new", mandatory: true })] }))).toBe("32");
  // A mandatory release that is already published asks nothing.
  expect(typedVersionFor(verified({ releases: [release("2.8.0", { status: "new" }), release("2.4.1", { mandatory: true })] }))).toBeNull();
  expect(typedVersionFor(verified({ releases: [release("2.7.2")] }))).toBeNull();
});

test("describes the releases that are added", () => {
  expect(describeNew([release("2.7.2")])).toBeNull();
  const added = describeNew([release("2.8.0", { status: "new" }), release("2.7.3", { status: "new", mandatory: true }), release("2.7.2")]);
  expect(added).toMatchObject({ version: "2.8.0", others: 1, mandatory: true, mandatoryVersion: "2.7.3", platforms: "win x64", size: "20 B" });
});

async function folder() {
  const sorted = sortFolder(repository());
  const staged = await readStaged(sorted.repository);
  return { sorted, staged, plan: planUpload(sorted.repository, staged, published()), published: published(), now: NOW };
}

test("a passed verification fills all eight checks", async () => {
  const { plan } = await folder();
  const rows = passedChecks(verified(), plan, NOW);
  expect(rows).toHaveLength(8);
  expect(rows.every((row) => row.state === "ok" && row.text)).toBe(true);
  expect(rows.find((row) => row.id === "files").text).toBe("metadata 5개 · targets 4개, 허용된 파일만");
  expect(rows.find((row) => row.id === "version").text).toBe("v31 → v32");
  expect(rows.find((row) => row.id === "published").text).toBe("2개 모두 게시본과 해시 같음");
  expect(rows.find((row) => row.id === "hash").text).toBe("새 파일 2개 일치 (installer.exe · releases.json)");
});

test("says which keys a new root changes, and does not call the old ones new", async () => {
  const { plan } = await folder();
  const texts = (changedKeys) => {
    const next = { root: 2, targets: 32, snapshot: 32, timestamp: 32 };
    const rows = passedChecks(verified({ next, rootRotation: { from: 1, to: 2, changedKeys } }), plan, NOW);
    return ["root", "signature"].map((id) => rows.find((row) => row.id === id).text);
  };
  const [renewed, sameKeys] = texts([]);
  expect(renewed).toContain("키는 그대로, 만료일만 바뀜");
  expect(sameKeys).toContain("(root v2에 등록된 키)");
  const [rotated, newKeys] = texts(["root", "targets"]);
  expect(rotated).toContain("바뀐 키: root · targets");
  expect(newKeys).toContain("(root v2에 등록된 새 키)");
  expect(texts(["root"])[1]).toContain("(root v2에 등록된 키)");
  expect(passedChecks(verified(), plan, NOW).find((row) => row.id === "root").text).toBe("게시된 root v1과 같음");
});

test("a refusal shows one failed check, the passed ones and the rest as not checked", async () => {
  const context = await folder();
  const described = describeFailure({ code: "VERSION_ROLLBACK", reason: "" }, context);
  const states = Object.fromEntries(failedChecks(described, context).map((row) => [row.id, row.state]));
  expect(states).toEqual({ files: "ok", root: "ok", signature: "ok", version: "bad", expiry: "ok", unlisted: "skip", published: "skip", hash: "skip" });
});

test("lists what moves in which order", () => {
  expect(publishOrder(verified().plan)).toEqual({
    installers: "targets/win/x64/2.8.0/installer.exe · targets/releases.json",
    metadata: "metadata/1.root.json (같음) · metadata/targets.json" });
  expect(publishOrder([{ path: "targets/releases.json", phase: "catalog", action: "unchanged" }]).installers).toBeNull();
});

test("folds the published releases into one line", () => {
  expect(foldText([release("2.7.2"), release("2.4.1", { mandatory: true }), release("2.10.0")]))
    .toBe("게시된 릴리스 3개 그대로 (2.4.1 ~ 2.10.0, 필수 2.4.1) · 펼치기");
});

const attempt = (id, at, to, extra) => ({ id, at, source: "admin", outcome: "published", code: null, from: to - 1, to, releases: [], rootRotated: false, ...extra });

test("history shows publishes and failures, with the root version of that time", () => {
  const live = { ...published(33), versions: { ...published(33).versions, root: 2 } };
  const rows = historyRows([
    attempt("c", "2027-01-10T00:00:00Z", 33, { releases: [{ version: "2.8.0" }] }),
    attempt("b", "2027-01-09T00:00:00Z", 32, { rootRotated: true, source: "ssh" }),
    attempt("a", "2027-01-08T00:00:00Z", 32, { outcome: "rejected", code: "TARGETS_REJECTED" }),
  ], live, "2027-01-10T00:00:00Z");
  expect(rows.map((row) => [row.id, row.result, row.code, row.version, row.release, row.root, row.who])).toEqual([
    ["c", "published", null, "v33", "2.8.0", "v2", "admin"],
    ["b", "published", null, "v32", "—", "v2", "SSH"],
    ["a", "failed", "TARGETS_REJECTED", "v32", "—", "v1", "admin"]]);
});

test("a publish from before the history stands as a base row, in time order", () => {
  const at = "2027-01-07T00:00:00Z";
  expect(historyRows([], published(), at).map((row) => [row.id, row.version, row.release])).toEqual([["base", "v31", "2.7.2"]]);
  const refused = (id, time) => attempt(id, time, 32, { outcome: "rejected", code: "TARGETS_REJECTED" });
  const rows = historyRows([refused("after", "2027-01-08T00:00:00Z"), refused("before", "2027-01-06T00:00:00Z")], published(), at);
  expect(rows.map((row) => row.id)).toEqual(["after", "base", "before"]);
  expect(historyRows([attempt("x", at, 31)], published(), at).map((row) => row.id)).toEqual(["x"]);
});

test("shows the last 20 rows", () => {
  const many = Array.from({ length: 40 }, (_, index) => attempt(String(index), "2027-01-01T00:00:00Z", 31 - index));
  expect(historyRows(many, published(), null)).toHaveLength(20);
});

test("progress counts bytes and estimates the time from the installers", () => {
  const path = "targets/win/x64/2.8.0/installer.exe";
  const plan = { bytes: 1100, installers: [{ path, size: 1000 }] };
  const upload = { files: { [path]: { state: "sending", sent: 250, chunk: 1, chunks: 4 } }, sent: 350, installerBytes: 1000, startedAt: 0 + NOW };
  expect(uploadProgress(upload, plan, NOW + 10000)).toMatchObject({ percent: 31, sent: 350, total: 1100, left: "약 30초 남음", retry: 0 });
  expect(uploadProgress(upload, plan, NOW + 60000).left).toBe("약 3분 남음");
  expect(uploadProgress({ ...upload, startedAt: null }, plan, NOW).left).toBe("");
});
