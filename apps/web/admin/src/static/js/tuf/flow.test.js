import { ApiError } from "./api";
import PublishFlow from "./flow";
import { NOW, entry, fakeClient, installerPath, lost, published, repository, verified } from "./testFixtures";

// Nothing really waits; a wait still ends when the work was cancelled.
const wait = async (ms, signal) => {
  if (signal?.aborted) throw new ApiError("CANCELLED");
};
async function open(answers, folder = repository()) {
  const client = fakeClient(answers);
  const flow = new PublishFlow({ client, now: () => NOW, wait });
  await flow.load();
  await flow.pick(async () => folder);
  client.calls.length = 0;
  return { client, flow };
}
const sent = (client) => client.calls.filter((call) => call.startsWith("completeFile")).map((call) => call.split(" ")[1]);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const never = () => new Promise(() => {});

test("a folder is sorted against the published state and nothing is sent yet", async () => {
  const { client, flow } = await open();
  expect(flow.state.screen).toBe("picked");
  expect(flow.state.plan.skipped).toHaveLength(2);
  expect(client.calls).toEqual([]);
  expect(client.sessions.size).toBe(0);
});

test("a key anywhere, or a folder that is no repository, stops before anything is sent", async () => {
  for (const folder of [repository({ extra: [entry("metadata/root.pem")] }), { name: "dist", files: [entry("index.js")] }]) {
    const { client, flow } = await open({}, folder);
    expect(flow.state.screen).toBe("stopped");
    expect(client.calls).toEqual([]);
  }
});

test("says why a drop or a folder cannot be used and stays on the first screen", async () => {
  const flow = new PublishFlow({ client: fakeClient(), now: () => NOW, wait });
  await flow.load();
  await flow.pickEntry(null);
  expect(flow.state).toMatchObject({ screen: "entry", notice: expect.stringContaining("폴더 하나") });
  await flow.pick(async () => ({ name: "empty", files: [] }));
  expect(flow.state).toMatchObject({ screen: "entry", reading: false, notice: expect.stringContaining("빈 폴더") });
  await flow.pick(async () => { throw Error("gone"); });
  expect(flow.state).toMatchObject({ screen: "entry", reading: false, notice: expect.stringContaining("읽지 못했습니다") });
});

test("metadata goes up and is checked before the new installer; published ones stay out", async () => {
  const { client, flow } = await open();
  await flow.upload();
  expect(flow.state.screen).toBe("result");
  const check = client.calls.indexOf("check");
  const isInstaller = (call) => call.includes("installer.exe");
  expect(client.calls.slice(0, check).some(isInstaller)).toBe(false);
  expect(client.calls.slice(0, check).filter((call) => call.startsWith("completeFile"))).toHaveLength(6);
  expect(sent(client).filter((path) => path.includes("installer"))).toEqual([installerPath("2.8.0")]);
  expect(client.calls.filter((call) => call.startsWith(`putChunk ${installerPath("2.8.0")}`))).toHaveLength(3); // 10 bytes by 4
  expect(client.calls[client.calls.length - 1]).toBe("verify");
  expect(client.calls).not.toContain("publish");
  expect(flow.holdsUpload).toBe(true);
});

test("a refused metadata check ends the upload without the installer and deletes the session", async () => {
  const { client, flow } = await open({ check: () => ({ ok: false, failure: { code: "TARGETS_REJECTED", reason: "targets was signed by 0/1 keys" } }) });
  await flow.upload();
  expect(flow.state).toMatchObject({ screen: "failed", failure: { code: "TARGETS_REJECTED", stage: "verify", uploaded: 6, partial: false, cleaned: true } });
  expect(client.calls.some((call) => call.includes("installer.exe"))).toBe(false);
  expect(client.calls).not.toContain("verify");
  expect(client.sessions.size).toBe(0);
});

test("the server refuses HTTP 200 with ok false: shown as a failed verification", async () => {
  const { client, flow } = await open({ verify: () => ({ ok: false, failure: { code: "TARGET_FILE_MISMATCH", reason: installerPath("2.8.0") } }) });
  await flow.upload();
  expect(flow.state).toMatchObject({ screen: "failed", result: null, failure: { code: "TARGET_FILE_MISMATCH", stage: "verify", uploaded: 7 } });
  expect(client.sessions.size).toBe(0);
});

// A copy of a key under a name that no pattern knows, among others: its name goes to RMS, never its content.
test.each([
  ["metadata/targets.pem.bak", "UNEXPECTED_FILE"], ["metadata/root.pem.txt", "UNEXPECTED_FILE"], ["metadata/root.key~", "UNEXPECTED_FILE"],
  ["metadata/id_ed25519", "UNEXPECTED_FILE"], ["targets/prod.env", "UNEXPECTED_FILE"], ["targets/win/x64/2.8.0/notes.txt", "UNEXPECTED_FILE"],
  [installerPath("9.9.9"), "UNLISTED_FILE"], ["metadata/2.root.json", "EMPTY_FILE", ""],
])("%s is refused by the server (%s) without being sent", async (name, code, content = "synthetic") => {
  const checked = [];
  const { client, flow } = await open({ check: (id, files) => {
    checked.push(files);
    return { ok: false, failure: { code, reason: name } };
  } }, repository({ extra: [entry(name, content)] }));
  expect(flow.state.plan.refused.map((item) => item.path)).toEqual([name]);
  await flow.upload();
  expect(checked).toEqual([[{ path: name, size: content.length }, { path: installerPath("2.8.0"), size: 10 }]]);
  expect(client.calls.some((call) => call.includes(name))).toBe(false);
  expect(client.calls.some((call) => call.includes("installer.exe"))).toBe(false);
  expect(flow.state.failure).toMatchObject({ code, reason: name, stage: "verify", uploaded: 6, cleaned: true });
});

test("the published repository again is not offered for publishing", async () => {
  const { flow } = await open({ check: () => ({ ok: true, missing: [] }), verify: () => verified({ alreadyPublished: true }) });
  await flow.upload();
  expect(flow.state.failure.code).toBe("ALREADY_PUBLISHED");
});

test("cancel stops the upload, deletes the session and keeps the folder", async () => {
  const { client, flow } = await open({ putChunk: (id, chunk) => (chunk.path.includes("installer") ? never() : {}) });
  flow.upload();
  while (!client.calls.some((call) => call.includes("installer.exe"))) await settle();
  expect(flow.state.screen).toBe("upload");
  await flow.cancel();
  await settle();
  expect(flow.state).toMatchObject({ screen: "picked", upload: null, failure: null });
  expect(client.sessions.size).toBe(0);
  expect(flow.holdsUpload).toBe(false);
});

test("a session that opens after the cancel is deleted, not the one of the next upload", async () => {
  let release;
  const { client, flow } = await open();
  const { answers } = client;
  answers.createSession = () => new Promise((resolve) => { release = resolve; });
  const first = flow.upload();
  await settle();
  await flow.cancel();
  delete answers.createSession;
  await flow.upload();
  expect(flow.state.screen).toBe("result");
  client.sessions.add("late");
  release({ id: "late", limits: { chunkSize: 4 } });
  await first;
  await settle();
  expect([...client.sessions]).toEqual(["session-1"]);
  expect(flow.holdsUpload).toBe(true);
});

test("a session that could not be deleted is deleted before the next upload", async () => {
  const { client, flow } = await open({ deleteSession: lost, check: () => ({ ok: false, failure: { code: "TARGETS_REJECTED", reason: "" } }) });
  await flow.upload();
  expect(flow.state.failure.cleaned).toBe(false);
  expect(client.sessions.size).toBe(1);
  delete client.answers.deleteSession;
  delete client.answers.check;
  await flow.upload();
  expect([...client.sessions]).toEqual(["session-2"]);
});

test("a login that ends in the middle says so and keeps nothing running", async () => {
  const { flow } = await open({ putChunk: () => { throw new ApiError("SIGNED_OUT"); }, deleteSession: () => { throw new ApiError("SIGNED_OUT"); } });
  await flow.upload();
  expect(flow.state).toMatchObject({ screen: "failed", failure: { code: "SIGNED_OUT", stage: "upload", uploaded: 0, cleaned: false } });
  expect(flow.holdsUpload).toBe(false);
});

test("publishing shows the outcome, checks the public address and removes the session", async () => {
  const { client, flow } = await open();
  await flow.upload();
  client.answers.published = () => published(32);
  client.answers.publicTimestamp = () => ({ version: 32, at: "Thu, 14 Jan 2027 01:43:00 GMT" });
  await flow.publish();
  expect(flow.state).toMatchObject({ screen: "done", publicCheck: { status: "ok", version: 32 }, published: { data: { versions: { timestamp: 32 } } } });
  expect(client.sessions.size).toBe(0);
  expect(flow.holdsUpload).toBe(false);
});

test("a lost answer to the publish is settled by asking the session, then the same publish again", async () => {
  let tries = 0;
  const states = ["publishing", "published"];
  const { client, flow } = await open({
    publish: () => (++tries === 1 ? lost() : { next: verified().next, repeated: true, servedMatches: true }),
    getSession: () => ({ state: states.shift(), files: [], verification: { id: "verification-1" }, lastFailure: null }),
  });
  await flow.upload();
  await flow.publish();
  expect(flow.state).toMatchObject({ screen: "done", outcome: { repeated: true } });
  expect(client.calls.filter((call) => call === "getSession")).toHaveLength(2);
});

test("a publish that broke tells the server's reason and can be verified again without sending", async () => {
  const { client, flow } = await open({ publish: () => { throw new ApiError("PUBLISH_FAILED", "ENOSPC"); } });
  await flow.upload();
  await flow.publish();
  expect(flow.state).toMatchObject({ screen: "failed", failure: { code: "PUBLISH_FAILED", stage: "publish", keepsUpload: true } });
  expect(client.sessions.size).toBe(1);
  client.calls.length = 0;
  await flow.verifyAgain();
  expect(flow.state.screen).toBe("result");
  expect(client.calls).toEqual(["verify"]);
});

test("without any answer the result stays unknown and can be asked for again", async () => {
  const { client, flow } = await open({ publish: lost, getSession: lost });
  await flow.upload();
  await flow.publish();
  expect(flow.state.failure.code).toBe("PUBLISH_UNKNOWN");
  expect(client.sessions.size).toBe(1);
  delete client.answers.publish;
  client.answers.getSession = () => ({ state: "published", files: [], lastFailure: null });
  await flow.checkOutcome();
  expect(flow.state.screen).toBe("done");
});

test("closing the window deletes the upload, but never touches a running publish", async () => {
  const { client, flow } = await open();
  flow.leave();
  expect(client.calls).toEqual([]);
  await flow.upload();
  flow.leave();
  expect(client.calls[client.calls.length - 1]).toBe("deleteSessionOnExit");
  expect(client.sessions.size).toBe(0);

  const second = await open({ publish: never });
  await second.flow.upload();
  second.flow.publish();
  await settle();
  second.flow.leave();
  await second.flow.signOut();
  expect(second.client.sessions.size).toBe(1);
  expect(second.client.calls).not.toContain("deleteSessionOnExit");
});

test("signing out deletes the upload first", async () => {
  const { client, flow } = await open();
  await flow.upload();
  await flow.signOut();
  expect(client.sessions.size).toBe(0);
});

test("tells an empty server from one that does not answer", async () => {
  const flow = new PublishFlow({ client: fakeClient({ published: () => { throw new ApiError("PUBLISHED_REPOSITORY_MISSING"); } }), wait });
  await flow.load();
  expect(flow.state.published.status).toBe("none");
  const other = new PublishFlow({ client: fakeClient({ published: lost, history: lost }), wait });
  await other.load();
  expect(other.state).toMatchObject({ published: { status: "error", failure: { code: "NETWORK_ERROR" } }, history: { status: "error" } });
});

test("a published state that cannot be loaded again keeps the last one", async () => {
  const { client, flow } = await open();
  client.answers.published = lost;
  await flow.load();
  expect(flow.state.published).toMatchObject({ status: "error", failure: { code: "NETWORK_ERROR" }, data: { versions: { timestamp: 31 } } });
  expect(flow.state.published.at).toBeTruthy();
  client.answers.published = () => { throw new ApiError("PUBLISHED_REPOSITORY_MISSING"); };
  await flow.load();
  expect(flow.state.published).toEqual({ status: "none", failure: { code: "PUBLISHED_REPOSITORY_MISSING", reason: "" } });
});

test("a login that ends while the result is unknown asks to sign in and does not count as an upload to delete", async () => {
  const signedOut = () => { throw new ApiError("SIGNED_OUT"); };
  const { client, flow } = await open({ publish: lost, getSession: signedOut });
  await flow.upload();
  expect(flow.holdsUpload).toBe(true);
  await flow.publish();
  expect(flow.state.failure).toMatchObject({ code: "PUBLISH_UNKNOWN", reason: "SIGNED_OUT" });
  expect(flow.holdsUpload).toBe(false);
  await flow.signOut();
  flow.leave();
  expect(client.sessions.size).toBe(1); // the publish may still be running there
});
