// What an AI app is told when nothing was done. A text is fixed, or made only from what that
// connection sent or may see: a hidden task and a missing one always get the same one.
const PLACE = "Thread 설정 > 앱 연결";

// Thrown, so the transaction the change runs in rolls back; refusal() is the answer.
function fail(code, message, more) {
  const error = Error(code);
  error.agent = { error: code, message, ...more };
  return error;
}
// Anything else (an error of the shared model, a full outbox) says no more than this: its code
// could tell of rows the connection cannot see.
const refusal = (error) =>
  error?.agent ?? { error: "failed", message: "Thread could not do this. Nothing was changed." };

const badInput = (at, what) => fail("invalid_input", `${at}: ${what} Nothing was changed.`);
const notFound = (what, at) =>
  fail("not_found", `${at}: no ${what} with this id is available to this connection. Read the list again. Nothing was changed.`);
const userOnly = (what) => fail("user_only", `${what} Only the user can do that, in Thread. Nothing was changed.`);

module.exports = { PLACE, fail, refusal, badInput, notFound, userOnly };
