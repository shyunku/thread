import fs from "fs";
import path from "path";
import { sortFolder } from "./folder";
import { CATALOG_LIMIT, METADATA_LIMIT, groupSkipped, planUpload, readStaged } from "./plan";
import { entry, installerPath, published, release, repository } from "./testFixtures";

const plan = async (folder, live = published()) => {
  const { repository: files } = sortFolder(folder);
  const staged = await readStaged(files);
  return { staged, ...planUpload(files, staged, live) };
};
const paths = (items) => items.map((item) => item.path);

test("reads versions, expiries and signed entries from the folder", async () => {
  const { staged } = await plan(repository());
  expect(staged.timestamp).toEqual({ version: 32, expires: "2028-01-07T00:00:00.000Z" });
  expect(staged.root.version).toBe(1);
  expect(staged.entries.get(installerPath("2.8.0"))).toMatchObject({ length: 10 });
});

test("skips installers whose signed entry equals the published one, sends the rest", async () => {
  const result = await plan(repository());
  expect(paths(result.skipped)).toEqual([installerPath("2.7.1"), installerPath("2.7.2")]);
  expect(paths(result.installers)).toEqual([installerPath("2.8.0")]);
  expect(result.installers[0].isNew).toBe(true);
  expect(result.skippedBytes).toBe(20);
});

test("sends metadata first, timestamp.json after the roles it covers, then releases.json, installers last", async () => {
  const result = await plan(repository());
  const first = ["metadata/1.root.json", "metadata/root.json", "metadata/targets.json", "metadata/snapshot.json",
    "metadata/timestamp.json", "targets/releases.json"];
  expect(paths(result.first)).toEqual(first);
  expect(paths(result.upload)).toEqual([...first, installerPath("2.8.0")]);
  expect(result.bytes).toBe(result.upload.reduce((sum, item) => sum + item.size, 0));
});

test("a published installer with another hash, length or an unknown entry is not skipped", async () => {
  const live = (change) => published(31, [{ ...release("2.7.2"), ...change }, release("2.7.1")]);
  for (const change of [{ sha256: "f".repeat(64) }, { length: 11 }]) {
    const result = await plan(repository(), live(change));
    expect(paths(result.installers)).toEqual([installerPath("2.7.2"), installerPath("2.8.0")]);
    expect(result.installers[0].isNew).toBe(false);
  }
  // Unreadable targets.json: nothing can be compared, so nothing is skipped.
  const unreadable = repository({ omit: ["metadata/targets.json"], extra: [entry("metadata/targets.json", "{broken")] });
  expect((await plan(unreadable)).skipped).toEqual([]);
});

test("the size of a published installer on disk does not matter, only its signed entry does", async () => {
  // It is not sent, and RMS keeps its own copy.
  const folder = repository({ omit: [installerPath("2.7.1")], extra: [entry(installerPath("2.7.1"), "damaged copy")] });
  expect(paths((await plan(folder)).skipped)).toContain(installerPath("2.7.1"));
});

test("sets aside what the signed list does not know and what cannot be published at all", async () => {
  const folder = repository({ extra: [entry(installerPath("9.9.9")), entry(`${installerPath("2.8.0")}.blockmap`), entry("metadata/notes.txt")] });
  const result = await plan(folder);
  expect(paths(result.unlisted)).toEqual([installerPath("9.9.9")]);
  expect(paths(result.others)).toEqual(["metadata/notes.txt", `${installerPath("2.8.0")}.blockmap`]);
  expect(paths(result.installers)).toEqual([installerPath("2.8.0")]);
  // None of it is uploaded. The server gets a name and a size of each kind, and those of the installers to come.
  expect(paths(result.upload)).toEqual([...paths(result.first), installerPath("2.8.0")]);
  expect(paths(result.refused)).toEqual(["metadata/notes.txt", `${installerPath("2.8.0")}.blockmap`, installerPath("9.9.9")]);
  expect(result.unsent).toEqual([{ path: "metadata/notes.txt", size: 1 }, { path: installerPath("9.9.9"), size: 1 },
    { path: installerPath("2.8.0"), size: 10 }]);
});

test("an empty file and metadata over the limit stay here", async () => {
  const big = { path: "targets/releases.json", size: CATALOG_LIMIT + 1, file: new File(["{}"], "releases.json") };
  const folder = repository({ installers: [], omit: ["metadata/snapshot.json", "targets/releases.json"],
    extra: [entry("metadata/snapshot.json", ""), big, entry(installerPath("2.8.0"), ""), entry(installerPath("2.7.2"), "")] });
  const result = await plan(folder);
  expect(paths(result.unfit)).toEqual(["metadata/snapshot.json", "targets/releases.json", installerPath("2.8.0")]);
  expect(paths(result.skipped)).toEqual([installerPath("2.7.2")]); // not sent anyway
  expect(paths(result.upload)).toEqual(["metadata/1.root.json", "metadata/root.json", "metadata/targets.json", "metadata/timestamp.json"]);
  expect(result.unsent).toEqual([{ path: "metadata/snapshot.json", size: 0 }]);
});

test("has the limits of the server", () => {
  const source = fs.readFileSync(path.resolve(process.cwd(), "../../../services/rms/src/modules/tufRepositoryRules.cjs"), "utf8");
  const limit = (name) => new RegExp(`${name}: ([\\d* ]+)`).exec(source)[1].split("*").reduce((product, factor) => product * Number(factor), 1);
  expect([METADATA_LIMIT, CATALOG_LIMIT]).toEqual([limit("metadata"), limit("catalog")]);
});

test("puts root files in version order", async () => {
  const roots = ["10.root", "2.root", "9.root"].map((name) => entry(`metadata/${name}.json`, "{}"));
  expect(paths((await plan(repository({ extra: roots }))).first).slice(0, 4)).toEqual(
    ["metadata/1.root.json", "metadata/2.root.json", "metadata/9.root.json", "metadata/10.root.json"]);
});

test("folds skipped installers into one line per platform", () => {
  const item = (path) => ({ path, size: 5 });
  expect(groupSkipped([item(installerPath("2.0.0")), item(installerPath("2.7.1")), item("targets/mac/arm64/2.7.1/installer.dmg")])).toEqual([
    { path: "targets/win/x64/2.0.0 ~ 2.7.1/installer.exe (2개)", bytes: 10 },
    { path: "targets/mac/arm64/2.7.1/installer.dmg", bytes: 5 },
  ]);
});
