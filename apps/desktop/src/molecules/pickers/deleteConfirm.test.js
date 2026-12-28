import { objectParticle, subjectParticle, topicParticle } from "./index";

// 이/가 and 은/는 after the name of a connection (#117.3): by the last sound of Korean, digits and Latin
// words, also with marks after it.
test.each([
  ["우유", "가", "는"], ["책", "이", "은"], ["Claude Code", "가", "는"], ["Codex", "가", "는"], ["Claude Desktop 채팅", "이", "은"], ["Claude Desktop", "이", "은"],
  ["커서 (개인 프로젝트)", "가", "는"], ["연결 1", "이", "은"], ["Claude Code 2", "가", "는"], ["Claude Code 3", "이", "은"], ["GitHub Copilot", "이", "은"], ["Gemini CLI", "가", "는"], ["", "가", "는"],
])("%s", (name, subject, topic) => {
  expect([subjectParticle(name), topicParticle(name)]).toEqual([subject, topic]);
});
test("을/를 stays as it was: Korean only", () => {
  expect(["우유", "책", "Codex"].map(objectParticle)).toEqual(["를", "을", "을(를)"]);
});
