import { act, render } from "@testing-library/react";
import { ApiError } from "static/js/tuf/api";
import tuf from "static/js/tuf/api";
import { published } from "static/js/tuf/testFixtures";
import Dashboard from "./Dashboard";

jest.mock("axios", () => ({ __esModule: true, default: { get: () => Promise.reject(Error("offline")) } }));

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  console.error.mockRestore();
  jest.useRealTimers();
});
const poll = () => act(async () => { jest.advanceTimersByTime(10000); });

test("a poll that fails keeps the last published version and its age", async () => {
  const answer = jest.spyOn(tuf, "published").mockImplementation(async () => published());
  const { container } = render(<Dashboard />);
  await poll();
  const card = container.querySelector(".stat");
  expect(card).toHaveTextContent("2.7.2metadata v31");
  answer.mockRejectedValue(new ApiError("NETWORK_ERROR"));
  await poll();
  expect(card).toHaveTextContent("2.7.2metadata v31");
  expect(card).toHaveTextContent("10 seconds ago");
  // The server did answer: there is nothing published.
  answer.mockRejectedValue(new ApiError("PUBLISHED_REPOSITORY_MISSING"));
  await poll();
  expect(card).toHaveTextContent("?Currently Published VersionUnknown");
});
