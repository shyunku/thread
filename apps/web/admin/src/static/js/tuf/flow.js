// The Publish screen's state and its work: load the published state, sort a picked folder, upload,
// verify, publish. One instance lives in Home, so an upload goes on while another menu is open.
import api, { ApiError, isRetriable } from "./api";
import { filesFromEntry, sortFolder } from "./folder";
import { planUpload, readStaged } from "./plan";
import { sleep, uploadFile, withRetry } from "./upload";

const CHUNK_SIZE = 8 * 1024 * 1024; // until the session tells its own
const RECOVER_WAIT = 2000;
const RECOVER_TRIES = 90; // about three minutes

// screen: entry, picked, stopped (a file that must not be sent, or not a repository), upload, verifying,
// result, failed, publishing, done.
const EMPTY = { screen: "entry", reading: false, notice: "", sorted: null, staged: null, plan: null, upload: null,
  result: null, failure: null, outcome: null, publicCheck: null };

export default class PublishFlow {
  constructor({ client = api, now = Date.now, wait = sleep } = {}) {
    this.api = client;
    this.now = now;
    this.wait = wait;
    this.listeners = new Set();
    this.controller = null;
    this.sessionId = null;
    this.leftovers = new Set(); // sessions that could not be deleted yet
    // published: loading, ready, none (nothing published) or error, with { data, at, failure }. An error keeps
    // the data that was read before it, if any.
    this.state = { ...EMPTY, published: { status: "loading" }, history: { status: "loading", entries: [] } };
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  set(patch) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener(this.state));
  }

  // Files are on the server or on their way, so leaving would throw them away. Not once a publish was asked
  // for: it goes on at the server, also when its result could not be read.
  get holdsUpload() {
    const { screen, failure } = this.state;
    return Boolean(this.sessionId) && !["publishing", "done"].includes(screen) && failure?.code !== "PUBLISH_UNKNOWN";
  }

  // ---------- Published state, history ----------
  async load() {
    await Promise.all([this.loadPublished(), this.loadHistory()]);
  }
  async loadPublished() {
    try {
      const [data, served] = await Promise.all([this.api.published(), this.api.publicTimestamp().catch(() => null)]);
      this.set({ published: { status: "ready", data, at: served?.version === data.versions.timestamp ? served.at : null } });
    } catch (error) {
      const failure = { code: error.code, reason: error.reason };
      const { data, at } = this.state.published;
      const none = error.code === "PUBLISHED_REPOSITORY_MISSING";
      this.set({ published: none ? { status: "none", failure } : { status: "error", data, at, failure } });
    }
  }
  async loadHistory() {
    try {
      const { entries } = await this.api.history();
      this.set({ history: { status: "ready", entries } });
    } catch {
      this.set({ history: { status: "error", entries: [] } });
    }
  }

  // ---------- Folder ----------
  // read: () => { name, files }, given by the picker or a drop. null: what was dropped is not one folder.
  async pick(read) {
    if (this.state.screen !== "entry" || this.state.reading) return;
    if (!read) return this.set({ notice: "파일이 아니라 repo-N 폴더 하나를 끌어 놓으세요." });
    this.set({ reading: true, notice: "" });
    let sorted;
    try {
      sorted = sortFolder(await read());
    } catch {
      return this.set({ reading: false, notice: "폴더를 읽지 못했습니다. 다시 고르세요." });
    }
    if (!sorted.count) return this.set({ reading: false, notice: "빈 폴더입니다. repo-N 폴더를 고르세요." });
    try {
      const staged = await readStaged(sorted.repository);
      // Compared with what is published now, not when the page was opened.
      await this.loadPublished();
      const { published } = this.state;
      if (published.status !== "ready") return this.set({ reading: false });
      const stop = sorted.forbidden.length > 0 || sorted.missing.length > 0;
      const plan = planUpload(sorted.repository, staged, published.data);
      this.set({ ...EMPTY, screen: stop ? "stopped" : "picked", sorted, staged, plan });
    } catch {
      this.set({ reading: false, notice: "폴더를 읽지 못했습니다. 다시 고르세요." });
    }
  }
  pickEntry(entry) {
    return this.pick(entry && (() => filesFromEntry(entry)));
  }

  // Back to the first screen: another folder, "취소하고 지우기", "처음으로".
  reset() {
    this.stop();
    this.set(EMPTY);
    this.discard();
    return this.load();
  }

  // ---------- Upload and verification ----------
  stop() {
    this.controller?.abort();
    this.controller = null;
  }
  // Deletes the session. false when the server could not be told; tried again before the next upload.
  discard() {
    const id = this.sessionId;
    this.sessionId = null;
    return this.remove(id);
  }
  async remove(id) {
    if (id) this.leftovers.add(id);
    let cleaned = true;
    for (const leftover of [...this.leftovers]) {
      try {
        await this.api.deleteSession(leftover);
        this.leftovers.delete(leftover);
      } catch (error) {
        if (error.code === "SESSION_NOT_FOUND") this.leftovers.delete(leftover);
        else cleaned = false;
      }
    }
    return cleaned;
  }

  progress(path, file) {
    const { upload } = this.state;
    const files = { ...upload.files, [path]: { ...upload.files[path], ...file } };
    this.set({ upload: { ...upload, files, sent: Object.values(files).reduce((sum, item) => sum + item.sent, 0) } });
  }

  async upload() {
    const { plan } = this.state;
    const controller = new AbortController();
    this.stop();
    this.controller = controller;
    const { signal } = controller;
    const options = { signal, wait: this.wait };
    let stage = "upload";
    let metadataChecked = false;
    this.set({ screen: "upload", failure: null, result: null,
      upload: { phase: "metadata", files: {}, sent: 0, installerBytes: 0, startedAt: null, chunkSize: CHUNK_SIZE } });
    const refuse = (failure) => {
      throw new ApiError(failure.code, failure.reason);
    };
    try {
      await this.discard();
      const session = await this.api.createSession();
      // Cancelled while the session was being made. Another upload may have its own session by now.
      if (signal.aborted) return void this.remove(session.id);
      this.sessionId = session.id;
      const { chunkSize } = session.limits;
      this.set({ upload: { ...this.state.upload, chunkSize } });
      const send = async (item) => {
        this.progress(item.path, { state: "sending", sent: 0 });
        await uploadFile(this.api, session.id, item, { ...options, chunkSize,
          onProgress: (file) => !signal.aborted && this.progress(item.path, { state: "sending", ...file }) });
        this.progress(item.path, { state: "done", sent: item.size, retry: 0 });
      };
      for (const item of plan.first) await send(item);
      const check = await withRetry(() => this.api.check(session.id, plan.unsent, { signal }), options);
      if (!check.ok) {
        stage = "verify";
        refuse(check.failure);
      }
      metadataChecked = true;

      // Only what RMS still lacks. A listed file that is not in the folder cannot be sent; verify() says so.
      const installers = plan.installers.filter((item) => check.missing.includes(item.path));
      const complete = check.missing.every((path) => installers.some((item) => item.path === path));
      this.set({ upload: { ...this.state.upload, phase: "installers", startedAt: this.now(),
        installerBytes: installers.reduce((sum, item) => sum + item.size, 0) } });
      if (complete) for (const item of installers) await send(item);

      stage = "verify";
      metadataChecked = false;
      this.set({ screen: "verifying" });
      const result = await withRetry(() => this.api.verify(session.id, { signal }), options);
      if (!result.ok) refuse(result.failure);
      if (result.alreadyPublished) refuse({ code: "ALREADY_PUBLISHED", reason: "" });
      this.controller = null;
      this.set({ screen: "result", result: { ...result, at: this.now() } });
    } catch (error) {
      // Cancelled: cancel() or reset() already moved on.
      if (signal.aborted) return;
      await this.fail(error, stage, { metadataChecked });
    }
  }

  // stage: upload (before the verification had an answer), verify or publish.
  async fail(error, stage, { metadataChecked = false } = {}) {
    this.controller = null;
    const known = error instanceof ApiError;
    if (!known) console.error(error);
    const files = Object.values(this.state.upload?.files ?? {});
    const uploaded = files.filter((file) => file.state === "done").length;
    const partial = files.some((file) => file.state === "sending" && file.sent > 0);
    const failure = { code: known ? error.code : "NETWORK_ERROR", reason: known ? error.reason : "",
      path: known ? error.path : null, stage, metadataChecked, uploaded, partial, at: this.now(), cleaned: null };
    // After a broken publish the upload is still good: it can be verified and published again.
    failure.keepsUpload = stage === "publish" && Boolean(this.sessionId) &&
      ["PUBLISH_IN_PROGRESS", "PUBLISH_FAILED", "STAGED_FILE_CHANGED", "PUBLISH_INTERRUPTED", "NETWORK_ERROR",
        "AUTH_UNAVAILABLE", "INTERNAL_ERROR"].includes(failure.code);
    const waiting = failure.keepsUpload || failure.code === "PUBLISH_UNKNOWN";
    this.set({ screen: "failed", failure });
    if (!waiting) {
      const cleaned = await this.discard();
      if (this.state.failure === failure) this.set({ failure: { ...failure, cleaned } });
    }
    await this.load();
  }

  cancel() {
    this.stop();
    this.set({ screen: "picked", upload: null });
    return this.discard();
  }

  // The upload is still on the server after a broken publish: check it again without sending it.
  async verifyAgain() {
    const id = this.sessionId;
    const controller = new AbortController();
    this.controller = controller;
    const options = { signal: controller.signal, wait: this.wait };
    this.set({ screen: "verifying", failure: null });
    try {
      const result = await withRetry(() => this.api.verify(id, { signal: controller.signal }), options);
      if (!result.ok) throw new ApiError(result.failure.code, result.failure.reason);
      if (result.alreadyPublished) throw new ApiError("ALREADY_PUBLISHED");
      this.controller = null;
      this.set({ screen: "result", result: { ...result, at: this.now() } });
    } catch (error) {
      if (!controller.signal.aborted) await this.fail(error, "verify");
    }
  }

  // ---------- Publishing ----------
  async publish() {
    const id = this.sessionId;
    const { verificationId } = this.state.result;
    this.set({ screen: "publishing" });
    await this.settle(async () => {
      try {
        return await this.api.publish(id, verificationId);
      } catch (error) {
        if (!isRetriable(error)) throw error;
        return this.recover(id, verificationId);
      }
    });
  }
  async settle(publish) {
    let outcome;
    try {
      outcome = await publish();
    } catch (error) {
      return this.fail(error, "publish");
    }
    return this.finish(outcome);
  }
  // The answer was lost, but the server may have published: ask the session. Publishing twice is safe,
  // RMS returns the first result.
  async recover(id, verificationId) {
    for (let attempt = 0; attempt < RECOVER_TRIES; attempt++) {
      await this.wait(RECOVER_WAIT);
      let session;
      try {
        session = await this.api.getSession(id);
      } catch (error) {
        if (error.code === "SIGNED_OUT") throw new ApiError("PUBLISH_UNKNOWN", error.code);
        if (!isRetriable(error)) throw error;
        continue;
      }
      if (session.state === "publishing") continue;
      // A publish that broke drops the verification and leaves its reason.
      if (session.state === "open" && session.verification?.id !== verificationId && session.lastFailure)
        throw new ApiError(session.lastFailure.code, session.lastFailure.reason);
      try {
        return await this.api.publish(id, verificationId);
      } catch (error) {
        if (error.code === "SIGNED_OUT") throw new ApiError("PUBLISH_UNKNOWN", error.code);
        if (!isRetriable(error)) throw error;
      }
    }
    throw new ApiError("PUBLISH_UNKNOWN");
  }
  async checkOutcome() {
    this.set({ screen: "publishing", failure: null });
    await this.settle(() => this.recover(this.sessionId, this.state.result.verificationId));
  }
  async finish(outcome) {
    this.set({ screen: "done", outcome, publicCheck: { status: "checking" } });
    // RMS keeps a published session for a day, and it would count against the four allowed ones.
    await Promise.all([this.load(), this.checkPublic(outcome.next.timestamp), this.discard()]);
  }
  async checkPublic(expected) {
    this.set({ publicCheck: { status: "checking" } });
    try {
      const { version } = await this.api.publicTimestamp();
      this.set({ publicCheck: { status: version === expected ? "ok" : "different", version } });
    } catch {
      this.set({ publicCheck: { status: "unreachable" } });
    }
  }

  // ---------- Leaving ----------
  // Closing the window: the request has to outlive the page. A publish goes on at the server.
  leave() {
    if (!this.holdsUpload) return;
    this.controller?.abort();
    this.api.deleteSessionOnExit(this.sessionId);
    this.sessionId = null;
    this.set(EMPTY); // in case the browser brings the page back
  }
  // Signing out: delete the upload while the login still works.
  async signOut() {
    if (!this.holdsUpload) return;
    this.stop();
    await this.discard();
  }
}
