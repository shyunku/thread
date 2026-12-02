// The three AI companies' APIs for the quick add's AI mode (#114.5), called from main only (the
// renderer CSP blocks other hosts, and the key never reaches the renderer). Fixed official hosts,
// no custom base URL; requests ask for structured JSON (aiPrompt.SCHEMA).
// OpenAI and Google are plain HTTPS (no SDK in this app):
//   request({ model, key, system, text, images, schema }) -> { url, init }
//   check(key) -> { url, init } of a free call that only a valid key answers (the model list)
//   error(status, json) -> an AI_* code for a failed HTTP answer
// Anthropic uses its official SDK (sdk: true): create(...), checkKey(...), sdkError(error).
// Every provider: read(answer) -> the answer's JSON text, or Error AI_REFUSED / AI_BAD_RESPONSE / …
// images: [{ bytes: Buffer, mime }]. Formats checked against the docs in December 2026:
//   OpenAI Responses API (developers.openai.com/api/docs/guides/structured-outputs, /images-vision),
//   Anthropic Messages API 2026-10-21 through @anthropic-ai/sdk 1.14.0 (output_config.format,
//   base64 image blocks; Anthropic's TypeScript SDK docs and the SDK's client source),
//   Google Interactions API (aistudio.google.com/api-reference/interactions-api, /docs/structured-output).
const { curated } = require("./aiCatalog");

const HOSTS = Object.freeze({ openai: "api.openai.com", anthropic: "api.anthropic.com", google: "generativelanguage.googleapis.com" });
const MAX_OUTPUT = 8000;
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const json = (headers, body) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

// Codes shared by the providers: the HTTP status as most APIs use it.
function statusCode(status) {
  if (status === 401) return "AI_KEY_INVALID";
  if (status === 402) return "AI_QUOTA";
  if (status === 403) return "AI_FORBIDDEN";
  if (status === 404) return "AI_MODEL_NOT_FOUND";
  if (status === 408 || status === 504) return "AI_TIMEOUT";
  if (status === 413) return "AI_TOO_LARGE";
  if (status === 429) return "AI_RATE_LIMIT";
  if (status >= 500) return "AI_UNAVAILABLE";
  return "AI_BAD_REQUEST";
}
const errorOf = (body) => (body && typeof body.error === "object" && body.error) || {};
const text = (value) => (typeof value === "string" ? value : "");

const openai = {
  name: "openai",
  // The full image would be sent at its own size ("auto" is "original" on the newest models);
  // "high" caps it at the 2,500-patch budget, plenty for reading text in a screenshot.
  imageMax: 10 * 1024 * 1024,
  totalMax: 40 * 1024 * 1024,
  request({ model, key, system, text: note, images, schema }) {
    return {
      url: `https://${HOSTS.openai}/v1/responses`,
      init: json({ authorization: `Bearer ${key}` }, {
        model,
        instructions: system,
        input: [{
          role: "user",
          content: [
            { type: "input_text", text: note },
            ...images.map((image) => ({ type: "input_image", image_url: `data:${image.mime};base64,${b64(image.bytes)}`, detail: "high" })),
          ],
        }],
        text: { format: { type: "json_schema", name: "thread_tasks", schema, strict: true } },
        max_output_tokens: MAX_OUTPUT,
        // Not kept on OpenAI's side for later retrieval.
        store: false,
        ...(curated("openai", model) ? { reasoning: { effort: "low" } } : {}),
      }),
    };
  },
  read(body) {
    if (body?.status === "incomplete") throw Error(body?.incomplete_details?.reason === "content_filter" ? "AI_REFUSED" : "AI_BAD_RESPONSE");
    if (body?.status === "failed") throw Error("AI_UNAVAILABLE");
    let out = "";
    for (const item of Array.isArray(body?.output) ? body.output : []) {
      if (item?.type !== "message") continue;
      for (const part of Array.isArray(item.content) ? item.content : []) {
        if (part?.type === "refusal") throw Error("AI_REFUSED");
        if (part?.type === "output_text") out += text(part.text);
      }
    }
    if (!out && typeof body?.output_text === "string") out = body.output_text;
    if (!out) throw Error("AI_BAD_RESPONSE");
    return out;
  },
  check(key) {
    return { url: `https://${HOSTS.openai}/v1/models`, init: { method: "GET", headers: { authorization: `Bearer ${key}` } } };
  },
  error(status, body) {
    const e = errorOf(body), code = text(e.code), type = text(e.type);
    if (code === "insufficient_quota" || type === "insufficient_quota") return "AI_QUOTA";
    if (code === "invalid_api_key") return "AI_KEY_INVALID";
    if (code === "model_not_found" || (status === 400 && e.param === "model")) return "AI_MODEL_NOT_FOUND";
    return statusCode(status);
  },
};

// Anthropic goes through the official SDK (@anthropic-ai/sdk, which sends API version 2026-10-21).
// The client is made per request with the key and the fixed host passed in code, so no
// ANTHROPIC_* variable, profile or credential file can change where it sends or which key it uses
// (a credential passed in code is the client's only one, and an explicit baseURL wins over the
// environment and any profile). Its own retries, logging and OpenTelemetry are off, and its HTTP
// goes through `fetch` from aiService (the fixed host only, no redirects, no cache, a size cap,
// only the SDK's known headers). Esc, the time limit and a vault lock stop it through `signal`.
const SILENT = Object.freeze({ error() {}, warn() {}, info() {}, debug() {} });
const sdk = () => require("@anthropic-ai/sdk");
function anthropicClient({ key, fetch, timeout }) {
  const { Anthropic } = sdk();
  return new Anthropic({
    apiKey: key,
    baseURL: `https://${HOSTS.anthropic}`,
    fetch,
    maxRetries: 0,
    timeout,
    // ANTHROPIC_CUSTOM_HEADERS is merged over the key's own header; this keeps the key's.
    defaultHeaders: { Authorization: `Bearer ${key}` },
    logLevel: "off",
    logger: SILENT,
    openTelemetry: { propagation: false, traces: false },
  });
}
// The request headers the SDK may send; anything else (e.g. from ANTHROPIC_CUSTOM_HEADERS) is
// dropped by aiService's fetch.
const anthropicHeader = (name) => ["accept", "content-type", "anthropic-version", "anthropic-beta", "authorization", "user-agent"].includes(name) || name.startsWith("x-stainless-");
// The models that support the server-side refusal fallback, turned on for them: a
// policy decline is retried on the model's default substitute inside the same call (beta
// endpoint, `fallbacks: "default"`). Claude Haiku 5.5 has none; other names typed by hand stay
// on the plain endpoint.
const FALLBACK_MODELS = Object.freeze(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

const anthropic = {
  name: "anthropic",
  sdk: true,
  host: HOSTS.anthropic,
  allowHeader: anthropicHeader,
  // A base64 image over 5 MB is refused; the raw bytes stay below that once encoded.
  imageMax: Math.floor((5 * 1024 * 1024 * 3) / 4) - 1024,
  totalMax: 24 * 1024 * 1024,
  // The Message the SDK returns: client.messages.create, or client.beta.messages.create with the
  // server-side fallback for FALLBACK_MODELS. A model that declined and its substitute show as a
  // `fallback` block in the content; read() takes only the text, and a final stop_reason
  // "refusal" (the whole chain declined) is still AI_REFUSED.
  async create({ model, key, system, text: note, images, schema }, { fetch, signal, timeout }) {
    const client = anthropicClient({ key, fetch, timeout });
    const params = {
      model,
      max_tokens: MAX_OUTPUT,
      system,
      messages: [{
        role: "user",
        content: [
          ...images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mime, data: b64(image.bytes) } })),
          { type: "text", text: note },
        ],
      }],
      // Thinking stays as the model has it (adaptive on the current models); low effort keeps
      // the answer quick. A model typed by hand gets no effort (older ones refuse it).
      output_config: { format: { type: "json_schema", schema }, ...(curated("anthropic", model) ? { effort: "low" } : {}) },
    };
    if (FALLBACK_MODELS.includes(model)) return client.beta.messages.create({ ...params, betas: [FALLBACK_BETA], fallbacks: "default" }, { signal });
    return client.messages.create(params, { signal });
  },
  read(body) {
    if (body?.stop_reason === "refusal") throw Error("AI_REFUSED");
    if (body?.stop_reason === "max_tokens") throw Error("AI_BAD_RESPONSE");
    const out = (Array.isArray(body?.content) ? body.content : []).filter((b) => b?.type === "text").map((b) => text(b.text)).join("");
    if (!out) throw Error("AI_BAD_RESPONSE");
    return out;
  },
  // A free call only a valid key answers: the first page of the model list.
  async checkKey(key, { fetch, signal, timeout }) {
    await anthropicClient({ key, fetch, timeout }).models.list({ limit: 1 }, { signal });
  },
  // An error the SDK threw as an AI_* code. run: { timedOut } of this request; signal: its abort.
  sdkError(error, { timedOut = false, aborted = false } = {}) {
    const E = sdk();
    const cause = error?.cause?.message;
    if (error instanceof E.APIUserAbortError) return timedOut ? "AI_TIMEOUT" : "AI_CANCELLED";
    if (error instanceof E.APIConnectionTimeoutError) return "AI_TIMEOUT";
    if (error instanceof E.APIConnectionError) {
      if (cause === "AI_BLOCKED_HOST") return "AI_BAD_REQUEST";
      if (cause === "AI_ANSWER_TOO_LARGE") return "AI_BAD_RESPONSE";
      if (aborted) return timedOut ? "AI_TIMEOUT" : "AI_CANCELLED";
      return "AI_NETWORK";
    }
    if (error instanceof E.AuthenticationError) return "AI_KEY_INVALID";
    if (error instanceof E.PaymentRequiredError) return "AI_QUOTA";
    if (error instanceof E.PermissionDeniedError) return "AI_FORBIDDEN";
    if (error instanceof E.NotFoundError) return "AI_MODEL_NOT_FOUND";
    if (error instanceof E.RateLimitError) return "AI_RATE_LIMIT";
    if (error instanceof E.ContentTooLargeError) return "AI_TOO_LARGE";
    if (error instanceof E.RequestTimeoutError || error instanceof E.GatewayTimeoutError) return "AI_TIMEOUT";
    if (error instanceof E.OverloadedError || error instanceof E.InternalServerError) return "AI_UNAVAILABLE";
    if (error instanceof E.APIError && error.status) {
      // By the error's type where the status says less (a 400 for an empty prepaid balance).
      const type = text(error.type), message = text(error.apiMessage);
      if (type === "authentication_error") return "AI_KEY_INVALID";
      if (type === "billing_error" || /credit balance/i.test(message)) return "AI_QUOTA";
      if (type === "permission_error") return "AI_FORBIDDEN";
      if (type === "not_found_error") return "AI_MODEL_NOT_FOUND";
      if (type === "rate_limit_error") return "AI_RATE_LIMIT";
      if (type === "request_too_large") return "AI_TOO_LARGE";
      if (type === "overloaded_error" || type === "api_error") return "AI_UNAVAILABLE";
      return statusCode(error.status);
    }
    // Our own codes (from read) pass through; anything else is an answer we could not read.
    return /^AI_[A-Z_]+$/.test(error?.message ?? "") ? error.message : "AI_BAD_RESPONSE";
  },
};

const google = {
  name: "google",
  imageMax: 4 * 1024 * 1024,
  totalMax: 14 * 1024 * 1024,
  request({ model, key, system, text: note, images, schema }) {
    return {
      url: `https://${HOSTS.google}/v1beta/interactions`,
      init: json({ "x-goog-api-key": key }, {
        model,
        system_instruction: system,
        input: [
          { type: "text", text: note },
          ...images.map((image) => ({ type: "image", data: b64(image.bytes), mime_type: image.mime })),
        ],
        response_format: { type: "text", mime_type: "application/json", schema },
        generation_config: { max_output_tokens: MAX_OUTPUT, ...(curated("google", model) ? { thinking_level: "low" } : {}) },
        // Not kept on Google's side for later retrieval.
        store: false,
      }),
    };
  },
  read(body) {
    const status = body?.status;
    if (status === "failed") throw Error("AI_UNAVAILABLE");
    if (status === "incomplete" || status === "cancelled") throw Error("AI_BAD_RESPONSE");
    let out = "";
    for (const step of Array.isArray(body?.steps) ? body.steps : []) {
      if (step?.type !== "model_output") continue;
      for (const part of Array.isArray(step.content) ? step.content : []) if (part?.type === "text") out += text(part.text);
    }
    // Older shapes of the same answer.
    if (!out) for (const part of Array.isArray(body?.outputs) ? body.outputs : []) if (part?.type === "text") out += text(part.text);
    if (!out) for (const part of body?.candidates?.[0]?.content?.parts ?? []) out += text(part?.text);
    if (!out) throw Error(body?.promptFeedback?.blockReason ? "AI_REFUSED" : "AI_BAD_RESPONSE");
    return out;
  },
  check(key) {
    return { url: `https://${HOSTS.google}/v1beta/models?pageSize=1`, init: { method: "GET", headers: { "x-goog-api-key": key } } };
  },
  error(status, body) {
    const e = errorOf(body), state = text(e.status), message = text(e.message);
    const reasons = (Array.isArray(e.details) ? e.details : []).map((d) => text(d?.reason));
    if (reasons.includes("API_KEY_INVALID") || state === "UNAUTHENTICATED" || /api key (is )?not valid|invalid api key/i.test(message)) return "AI_KEY_INVALID";
    if (state === "RESOURCE_EXHAUSTED") return "AI_RATE_LIMIT";
    if (state === "NOT_FOUND") return "AI_MODEL_NOT_FOUND";
    if (state === "PERMISSION_DENIED" || state === "FAILED_PRECONDITION") return "AI_FORBIDDEN";
    return statusCode(status);
  },
};

const PROVIDER = Object.freeze({ openai, anthropic, google });
// Only these hosts are ever called (checked before every request).
const allowedURL = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && Object.values(HOSTS).includes(u.hostname) && !u.port && !u.username && !u.password;
  } catch { return false; }
};
module.exports = { PROVIDER, HOSTS, FALLBACK_MODELS, allowedURL, statusCode };
