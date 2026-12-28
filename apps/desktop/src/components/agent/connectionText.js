import { IoAppsOutline, IoChatbubbleEllipsesOutline, IoCodeSlashOutline, IoTerminalOutline } from "react-icons/io5";
import { sortCategories } from "utils/categoryOrder";

// What is said about a connected AI app in more than one place (#117.3 mock NAMES, permTxt, canDo,
// SENDS, LOCKNOTE).
export const APP_NAMES = { claude: "Claude Code", codex: "Codex", desktop: "Claude Desktop", other: "그 밖의 앱" };
const APP_ICONS = { claude: IoTerminalOutline, codex: IoCodeSlashOutline, desktop: IoChatbubbleEllipsesOutline, other: IoAppsOutline };
export function AppIcon({ app, size = 16 }) {
  const Icon = APP_ICONS[app] ?? IoAppsOutline;
  return <Icon size={size} aria-hidden="true" />;
}

// "읽기, 추가·수정", "읽기만"
export function rightsText({ read, write, delete: del }) {
  if (read && !write && !del) return "읽기만";
  return [read && "읽기", write && "추가·수정", del && "삭제"].filter(Boolean).join(", ");
}

// Said wherever a secret category can be allowed.
export const SENDS = "허용하면 이 카테고리의 할 일이 그 AI 앱을 만든 회사로 전송돼요. 나중에 꺼도 이미 읽어 간 내용은 되돌릴 수 없어요.";
// What an allowed AI app can do there follows the connection's rights.
export function canDoText({ read, write, delete: del }) {
  const can = !read ? "추가할" : write && del ? "읽고, 고치고, 완료하고, 지울" : write ? "읽고, 고치고, 완료할" : del ? "읽고 지울" : "읽을";
  return `이 AI 앱은 허용한 카테고리의 할 일을 ${can} 수 있어요. 앞으로 적는 할 일도 포함돼요.`;
}
export const lockNote = (where) => `위쪽 자물쇠로 비밀 카테고리를 잠가도 허용한 AI 앱은 계속 볼 수 있어요. 막으려면 ${where} 끄세요.`;

// The secret categories in the order of the sidebar.
export const secretCategories = (categories) => sortCategories(Object.values(categories ?? {}).filter((category) => category?.secret));

// Counted by characters, so an emoji is never cut in half.
export function shorten(text, max) {
  const chars = Array.from(text ?? "");
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : text;
}
