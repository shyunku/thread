import axios from "axios";
import api, { ApiError, isRetriable } from "./api";

jest.mock("axios");

const answer = (code, data) => axios.mockResolvedValueOnce({ data: { code, data, msg: "" } });

beforeEach(() => {
  process.env.REACT_APP_RMS_ENTRY = "https://rms.example.test/";
});

test("unwraps the answer and builds the addresses of the admin API", async () => {
  answer(200, { id: "a" });
  await expect(api.createSession()).resolves.toEqual({ id: "a" });
  expect(axios).toHaveBeenLastCalledWith({ method: "post", url: "https://rms.example.test/admin/tuf/sessions" });
  answer(200, {});
  await api.putChunk("a", { path: "metadata/root.json", index: 0, total: 1, size: 3, blob: new Blob(["abc"]) });
  expect(axios).toHaveBeenLastCalledWith(expect.objectContaining({ method: "put", url: "https://rms.example.test/admin/tuf/sessions/a/chunk",
    params: { path: "metadata/root.json", chunk_index: 0, total_chunks: 1, file_size: 3 } }));
  answer(200, {});
  await api.publish("a", "v");
  expect(axios).toHaveBeenLastCalledWith({ method: "post", url: "https://rms.example.test/admin/tuf/sessions/a/publish", data: { verification_id: "v" } });
});

test("a refused verification is an answer, not an error", async () => {
  const refused = { ok: false, failure: { code: "VERSION_ROLLBACK", reason: "" } };
  answer(200, refused);
  await expect(api.verify("a")).resolves.toEqual(refused);
});

test.each([
  [401, null, "SIGNED_OUT", false],
  [403, null, "SIGNED_OUT", false],
  [300, null, "AUTH_UNAVAILABLE", true],
  [409, { failure: { code: "PUBLISH_IN_PROGRESS", reason: "" } }, "PUBLISH_IN_PROGRESS", false],
  [500, { failure: { code: "INTERNAL_ERROR", reason: "EIO" } }, "INTERNAL_ERROR", true],
  [500, null, "NETWORK_ERROR", true],
])("RMS code %s in an HTTP 200 answer", async (code, data, expected, retriable) => {
  answer(code, data);
  const error = await api.published().catch((reason) => reason);
  expect(error).toBeInstanceOf(ApiError);
  expect(error.code).toBe(expected);
  expect(isRetriable(error)).toBe(retriable);
});

test("a gateway error, no answer and a page that is not RMS are connection errors", async () => {
  axios.isCancel.mockReturnValue(false);
  axios.mockRejectedValueOnce({ response: { status: 502 } });
  await expect(api.history()).rejects.toMatchObject({ code: "NETWORK_ERROR", reason: "HTTP 502" });
  axios.mockRejectedValueOnce(Error("Network Error"));
  await expect(api.history()).rejects.toMatchObject({ code: "NETWORK_ERROR", reason: "" });
  axios.mockResolvedValueOnce({ data: "<html>" });
  await expect(api.history()).rejects.toMatchObject({ code: "NETWORK_ERROR" });
  axios.isCancel.mockReturnValue(true);
  axios.mockRejectedValueOnce(Error("canceled"));
  await expect(api.history()).rejects.toMatchObject({ code: "CANCELLED" });
});
