import fs from "fs";
import path from "path";
import { droppedFolder, filesFromEntry, filesFromInput, sortFolder } from "./folder";
import { entry, repository } from "./testFixtures";

const sort = (...paths) => sortFolder({ name: "repo-32", files: paths.map((name) => entry(name)) });

test("sends metadata/ and targets/, leaves READY and everything outside them out", () => {
  const sorted = sortFolder(repository({ extra: [entry("memo.txt"), entry("notes/targets/x.txt"), entry("targets/READY")] }));
  expect(sorted.forbidden).toEqual([]);
  expect(sorted.missing).toEqual([]);
  expect(sorted.leftOut.map(({ path: name, reason }) => [name, reason])).toEqual([
    ["READY", "ready"], ["memo.txt", "outside"], ["notes/targets/x.txt", "outside"], ["targets/READY", "ready"]]);
  expect(sorted.repository.every((file) => /^(metadata|targets)\//.test(file.path))).toBe(true);
  expect(sorted.count).toBe(sorted.repository.length + sorted.leftOut.length);
});

test.each([
  ["metadata/root.pem", "key"], ["targets/win/x64/2.8.0/code-sign.PFX", "key"], ["old/timestamp.key", "key"], ["a.p12", "key"],
  ["release-passphrases.json", "passphrase"], ["metadata/Passphrase.txt", "passphrase"],
  ["plan-32.json", "plan"], ["plan.json", "plan"], ["targets/plan_7.json", "plan"],
  [".env", "env"], ["metadata/.env.production", "env"], [".env/file", "env"],
  ["client_secret.json", "secret"], ["private/readme.txt", "secret"], ["private/root.pem", "key"],
])("%s stops everything (%s), wherever it is", (name, kind) => {
  const sorted = sort("metadata/root.json", "targets/releases.json", name);
  expect(sorted.forbidden.map((file) => [file.path, file.kind])).toEqual([[name, kind]]);
  expect(sorted.repository.map((file) => file.path)).toEqual(["metadata/root.json", "targets/releases.json"]);
});

test("names that only look alike are not forbidden", () => {
  const names = ["metadata/targets.json", "targets/keyboard.txt", "planning.json", "environment.txt", "monkey"];
  expect(sort(...names).forbidden).toEqual([]);
});

test("stops at the same names as the server", () => {
  const source = fs.readFileSync(path.resolve(process.cwd(), "../../../services/rms/src/modules/tufPublish.js"), "utf8");
  const [, pattern, flags] = /const FORBIDDEN = \/(.+)\/([a-z]*);/.exec(source);
  const server = new RegExp(pattern, flags);
  const extensions = [...pattern.matchAll(/[a-z0-9]{3,}/g)].map(([word]) => word);
  const names = extensions.flatMap((word) => [word, `x.${word}`, `.${word}`, `${word}-1.json`, `${word}.json`, `a${word}b`]);
  names.push("plan-32.json", "plan_1.json", "plan.1.json", "planet.json", ".env", ".env.local", "env", "READY", "ready", "READY.txt",
    "root.json", "12.root.json", "releases.json", "installer.exe", "installer.dmg", "installer.exe.blockmap");
  for (const name of names) {
    const sorted = sort(`metadata/${name}`);
    const kept = sorted.repository.length === 1;
    expect(`${name} ${kept ? "sent" : "not sent"}`).toBe(`${name} ${server.test(name) ? "not sent" : "sent"}`);
  }
});

test("needs both metadata/ and targets/", () => {
  expect(sort("metadata/root.json").missing).toEqual(["targets"]);
  expect(sort("repo-32/metadata/root.json", "repo-32/targets/releases.json").missing).toEqual(["metadata", "targets"]);
  expect(sort("metadata", "targets").missing).toEqual(["metadata", "targets"]);
});

test("reads the folder of the file input", () => {
  const file = (name) => Object.assign(new File(["abc"], name.split("/").pop()), {});
  const list = ["repo-32/metadata/root.json", "repo-32/READY"].map((name) =>
    Object.defineProperty(file(name), "webkitRelativePath", { value: name }));
  const folder = filesFromInput(list);
  expect(folder.name).toBe("repo-32");
  expect(folder.files.map(({ path: name, size }) => [name, size])).toEqual([["metadata/root.json", 3], ["READY", 3]]);
});

const fileEntry = (name) => ({ isDirectory: false, name, file: (resolve) => resolve(new File(["ab"], name)) });
const directory = (name, children, batch = 100) => ({
  isDirectory: true,
  name,
  createReader: () => {
    let rest = children;
    return { readEntries: (resolve) => { const next = rest.slice(0, batch); rest = rest.slice(batch); resolve(next); } };
  },
});

test("reads a dropped folder to the end, also when the browser hands out 100 entries at a time", async () => {
  const many = Array.from({ length: 250 }, (_, index) => fileEntry(`${index}.txt`));
  const folder = await filesFromEntry(directory("repo-32", [directory("metadata", [fileEntry("root.json")]), directory("targets", many)]));
  expect(folder.name).toBe("repo-32");
  expect(folder.files).toHaveLength(251);
  expect(folder.files[0]).toMatchObject({ path: "metadata/root.json", size: 2 });
  expect(folder.files[250].path).toBe("targets/249.txt");
});

test("takes a drop of exactly one folder", () => {
  const item = (value) => ({ kind: "file", webkitGetAsEntry: () => value });
  const repo = directory("repo-32", []);
  expect(droppedFolder({ items: [item(repo), { kind: "string" }] })).toBe(repo);
  expect(droppedFolder({ items: [item(repo), item(directory("repo-31", []))] })).toBeNull();
  expect(droppedFolder({ items: [item(fileEntry("root.json"))] })).toBeNull();
  expect(droppedFolder({ items: [] })).toBeNull();
});

test("the worst of several forbidden files comes first", () => {
  const sorted = sort(".env", "plan-32.json", "client_secret.json", "release-passphrases.json", "z.pem", "metadata/root.json", "targets/releases.json");
  expect(sorted.forbidden.map((file) => file.kind)).toEqual(["key", "passphrase", "plan", "env", "secret"]);
});
