// The delete questions of the main screen (#102 mock confirmDialog(), confirmed by the user),
// as ConfirmDialog props, so every caller asks with the same words. A task is deleted without a
// question since #107 (the undo notice takes it back).
const quoted = (name) => `'${name ?? ""}'`;

// 을/를 after a name: by the last Hangul syllable's final consonant; both when it does not end
// in Hangul.
export function objectParticle(name) {
  const code = String(name ?? "").trim().slice(-1).charCodeAt(0);
  if (!(code >= 0xac00 && code <= 0xd7a3)) return "을(를)";
  return (code - 0xac00) % 28 ? "을" : "를";
}

// Whether a name ends in a consonant when it is read aloud in Korean: Hangul by its last syllable,
// digits as they are said (3 = 삼), Latin letters by how such words are usually written in Hangul
// (Desktop 데스크톱, Copilot 코파일럿; Codex 코덱스, Cursor 커서). Marks at the end are not read.
function endsClosed(name) {
  const tail = String(name ?? "").replace(/[^가-힣A-Za-z0-9]+$/, ""), last = tail.slice(-1), code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 > 0;
  if (/[0-9]/.test(last)) return "013678".includes(last);
  if (/(^|[^A-Za-z]|[A-Z])[A-Z]$/.test(tail)) return /[LMNR]/.test(last);
  return /([lmn]|ng|(^|[^aeiou])([aeiou]|oo)(pp|ck|tt|[pkt]))$/i.test(tail);
}
// 이/가 and 은/는 after a name (#117).
export const subjectParticle = (name) => (endsClosed(name) ? "이" : "가");
export const topicParticle = (name) => (endsClosed(name) ? "은" : "는");

// A category, with the number of its tasks the user can see (utils/menuFilters
// categoryTaskCount). A secret one with tasks offers to keep or delete them:
// onChoose gets "category" (take it off the tasks) or "tasks" (delete them too); a plain one
// gets "delete".
export function categoryDeleteConfirm({ title, secret = false, color }, count) {
  const head = `${quoted(title)} 카테고리를 지울까요?`;
  if (secret && count > 0) {
    return {
      icon: "shield",
      iconColor: color,
      title: head,
      body: `할 일 ${count}개에 쓰이고 있어요.`,
      choices: [
        { id: "category", label: "카테고리만 지우기", note: `할 일 ${count}개는 다른 화면에도 보여요` },
        { id: "tasks", label: "할 일까지 지우기", danger: true },
      ],
      defaultId: "category",
    };
  }
  return {
    icon: secret ? "shield" : "trash",
    iconColor: secret ? color : "var(--danger)",
    title: head,
    body: count > 0 ? `할 일 ${count}개에서 빠져요. 할 일은 남아요.` : "이 카테고리를 쓰는 할 일은 없어요.",
    choices: [{ id: "delete", label: "삭제", danger: true }],
  };
}
