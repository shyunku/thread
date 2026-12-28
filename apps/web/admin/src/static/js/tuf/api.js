// The TUF publishing API of RMS (services/rms/src/routers/adminTuf.js). RMS answers HTTP 200 with
// { code, data, msg } even for failures, so every call goes through request().
import axios from "axios";

const base = () => (process.env.REACT_APP_RMS_ENTRY || "").replace(/\/+$/, "");
export const publicTimestampUrl = () => `${base()}/tuf/metadata/timestamp.json`;

// code: a failure code of the server, or one of this client: SIGNED_OUT, AUTH_UNAVAILABLE, NETWORK_ERROR,
// CANCELLED, LOCAL_FILE_CHANGED. path: the file that was being sent.
export class ApiError extends Error {
  constructor(code, reason = "", path = null) {
    super(code);
    this.code = code;
    this.reason = reason;
    this.path = path;
  }
}
// Worth trying again: the connection, a gateway or the server itself, not a refusal.
const RETRIABLE = ["NETWORK_ERROR", "AUTH_UNAVAILABLE", "INTERNAL_ERROR"];
export const isRetriable = (error) => RETRIABLE.includes(error?.code);

async function request(config) {
  let response;
  try {
    response = await axios(config);
  } catch (error) {
    if (axios.isCancel(error)) throw new ApiError("CANCELLED");
    throw new ApiError("NETWORK_ERROR", error?.response ? `HTTP ${error.response.status}` : "");
  }
  const { code, data } = response.data ?? {};
  if (code === 200) return data;
  if (code === 401 || code === 403) throw new ApiError("SIGNED_OUT");
  // RMS asks the API server about the session; 300 means that it got no answer.
  if (code === 300) throw new ApiError("AUTH_UNAVAILABLE");
  if (data?.failure?.code) throw new ApiError(data.failure.code, data.failure.reason ?? "");
  throw new ApiError("NETWORK_ERROR", code ? `code ${code}` : "");
}

const admin = (method, path, options) => request({ method, url: `${base()}/admin/tuf${path}`, ...options });
const session = (id, path = "") => `/sessions/${encodeURIComponent(id)}${path}`;

const api = {
  published: () => admin("get", "/published"),
  history: () => admin("get", "/history"),
  createSession: () => admin("post", "/sessions"),
  getSession: (id) => admin("get", session(id)),
  putChunk: (id, { path, index, total, size, blob }, { signal, onProgress } = {}) => {
    const form = new FormData();
    form.append("file", blob, "chunk");
    return admin("put", session(id, "/chunk"), {
      params: { path, chunk_index: index, total_chunks: total, file_size: size },
      data: form,
      signal,
      onUploadProgress: (event) => onProgress?.(event.loaded),
    });
  },
  completeFile: (id, path, { signal } = {}) => admin("post", session(id, "/file"), { params: { path }, signal }),
  // files: { path, size } of what is in the folder but was not uploaded.
  check: (id, files, { signal } = {}) => admin("post", session(id, "/check"), { data: { files }, signal }),
  verify: (id, { signal } = {}) => admin("post", session(id, "/verify"), { signal }),
  publish: (id, verificationId) => admin("post", session(id, "/publish"), { data: { verification_id: verificationId } }),
  deleteSession: (id) => admin("delete", session(id)),
  // Closing the window: a normal request would be cut off with the page.
  deleteSessionOnExit: (id) => {
    const authorization = axios.defaults.headers.common.Authorization;
    window
      .fetch(`${base()}/admin/tuf${session(id)}`, {
        method: "DELETE",
        keepalive: true,
        headers: authorization ? { Authorization: authorization } : {},
      })
      .catch(() => {});
  },
  // What installed apps see. The file time is when it was published; the API does not tell it.
  publicTimestamp: async () => {
    const response = await window.fetch(publicTimestampUrl(), { cache: "no-store" });
    if (!response.ok) throw new ApiError("NETWORK_ERROR", `HTTP ${response.status}`);
    const { signed } = await response.json();
    return { version: signed.version, at: response.headers.get("Last-Modified") };
  },
};

export default api;
