import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { agentCall, loadAgentView, setAgentHome, useAgentView } from "../../../components/agent/agentStore";
import { CATEGORIES, CLAUDE, CODEX, connection, installAgentMain, NEXT, settle, WithStore } from "../../../components/agent/agentTestMain";
import useAgentCheck from "../../../components/agent/useAgentCheck";
import Toast from "../../../molecules/Toast";
import AddDialog from "./AddDialog";
import { ClearDialog, CommandDialog, CutDialog, RenameDialog, RightsDialog, SecretDialog } from "./ConnectionDialogs";

jest.mock("../../../molecules/Toast", () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));

// The dialogs of 설정 > MCP (#117.3): what each asks of main, when it checks the user, and what
// happens when main refuses.
let main, copied, onClose;
beforeEach(() => {
  copied = [];
  onClose = jest.fn();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { copied.push(text); } } });
});
afterEach(() => main.restore());

const press = async (name, root = screen) => { fireEvent.click(root.getByRole("button", { name })); await settle(); };
const flip = async (name) => { fireEvent.click(screen.getByRole("switch", { name })); await settle(); };
const tick = async (name) => { fireEvent.click(screen.getByRole("checkbox", { name })); await settle(); };

/* ------------------------------ Connecting ------------------------------ */
function Add({ check }) {
  const [ask, element] = useAgentCheck();
  return <WithStore><AddDialog check={check} ask={ask} onClose={onClose} />{element}</WithStore>;
}
async function add(options) {
  main = installAgentMain(options);
  await loadAgentView(); // the page has it before the dialog opens
  const { ticket, newId } = await agentCall("verify", { purpose: "connect", method: "os" });
  main.calls.length = 0;
  const utils = render(<Add check={{ ticket, newId }} />);
  await settle();
  return utils;
}
const command = (id) => `claude mcp add --scope user thread "--" "C:\\T\\agent\\thread-mcp.exe" ${id}`;

test("closing before anything was copied leaves nothing behind", async () => {
  const { unmount } = await add();
  expect(document.querySelector(".ag-cmd").textContent).toBe(command(NEXT));
  expect(screen.getByRole("radio", { name: "Claude Code" })).toBeChecked();
  fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
  await tick(/^삭제/);
  await settle();
  expect(main.called("connect")).toEqual([]);
  await press("취소");
  expect(onClose).toHaveBeenCalledTimes(1);
  unmount();
  expect(main.called("release")).toEqual(["ticket-1"]);
  expect(main.view.connections).toEqual([]);
});
test("the first copy makes the connection; the AI app and the rights chosen after it follow", async () => {
  await add();
  await press("명령 복사");
  expect(main.called("connect")).toEqual([{ ticket: "ticket-1", app: "claude", read: true, write: true, delete: false }]);
  expect(copied).toEqual([command(NEXT)]);
  expect(screen.getByRole("button", { name: "복사했어요" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "나중에 하기" })).toBeInTheDocument();
  await tick(/^추가·수정/);
  expect(main.called("connect")[1]).toMatchObject({ app: "claude", read: true, write: false });
  fireEvent.click(screen.getByRole("radio", { name: "그 밖의 앱" }));
  await settle();
  expect(main.called("connect")[2]).toMatchObject({ app: "other", write: false });
  await press("파일 뒤의 값 복사");
  expect(copied[1]).toBe(NEXT);
  expect(main.view.connections).toHaveLength(1);
});
test("one right always stays, and without reading nothing can be deleted", async () => {
  await add();
  await tick(/^삭제/);
  expect(screen.getByText(/지운 것은 이 PC에서 14일 동안 되돌릴 수 있어요/)).toBeInTheDocument();
  await tick(/^읽기/);
  expect(screen.getByRole("checkbox", { name: /^삭제/ })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: /^삭제/ })).not.toBeChecked();
  expect(screen.getByText(/읽기를 끄면 새로 추가하는 것만 할 수 있어요/)).toBeInTheDocument();
  await tick(/^추가·수정/);
  expect(screen.getByRole("checkbox", { name: /^추가·수정/ })).toBeChecked();
  expect(screen.getByText("권한은 하나 이상 켜 두어야 해요.")).toBeInTheDocument();
});
test("the AI app came: what to say to it, and its rights change as those of any connection", async () => {
  await add();
  await press("명령 복사");
  await main.push({ connections: main.view.connections.map((item) => ({ ...item, client: { name: "claude-code", version: "2" } })) });
  expect(screen.getByText("연결됐어요 · claude-code")).toBeInTheDocument();
  expect(screen.getByText("이제 Claude Code에 이렇게 말해 보세요")).toBeInTheDocument();
  expect(screen.queryByRole("radio")).toBeNull();
  await tick(/^추가·수정/);
  expect(main.called("update")).toEqual([{ id: NEXT, patch: { read: true, write: false, delete: false } }]);
  await tick(/^삭제/); // more: asks
  expect(main.called("verify").pop()).toEqual({ purpose: "rights", connection: NEXT, method: "os", why: "새로 만든 연결의 권한을 늘리려면 확인이 필요해요." });
  expect(main.called("update")[1]).toEqual({ id: NEXT, patch: { read: true, write: false, delete: true }, ticket: "ticket-2" });
  expect(main.called("connect")).toHaveLength(1);
  await press("완료");
  expect(onClose).toHaveBeenCalled();
});
test("after ten minutes the user is asked again; the command has the new id and the unused connection goes", async () => {
  await add();
  await press("명령 복사");
  main.expire();
  await press("복사했어요"); // the same button
  expect(main.called("verify").map((input) => input.purpose)).toEqual(["connect", "connect"]);
  const made = main.view.connections;
  expect(made).toHaveLength(1);
  expect(made[0].id).not.toBe(NEXT);
  expect(main.called("cut")).toEqual([NEXT]);
  // Main named it while the old one was still there ("Claude Code 2"): it gets the name of that one.
  expect(main.called("update")).toEqual([{ id: made[0].id, patch: { name: made[0].name } }]);
  expect(copied[1]).toBe(command(made[0].id));
  expect(document.querySelector(".ag-cmd").textContent).toBe(command(made[0].id));
});
const box = (name) => screen.getByRole("checkbox", { name });
const joins = () => main.push({ connections: main.view.connections.map((item) => (item.id === NEXT ? { ...item, client: { name: "claude-code", version: "2" } } : item)) });
test("a right changed after ten minutes: the command is a new one, and that is said", async () => {
  await add();
  await press("명령 복사");
  await tick(/^삭제/);
  expect(Toast.warn).not.toHaveBeenCalled(); // the same id
  main.expire();
  await tick(/^삭제/);
  const [made] = main.view.connections;
  expect(made.id).not.toBe(NEXT);
  expect(document.querySelector(".ag-cmd").textContent).toBe(command(made.id));
  expect(Toast.warn).toHaveBeenCalledWith("시간이 지나서 명령이 바뀌었어요. 다시 복사해 주세요.");
});
test("the AI app comes while the user is asked again: its connection stays, the new one goes", async () => {
  await add();
  await press("명령 복사");
  main.expire();
  let hello;
  main.answer.verify = ({ method }) => (method === "password" ? { verified: false, osAvailable: true, passwordAvailable: true }
    : new Promise((resolve) => { hello = () => { main.tickets.set("ticket-9", "connect"); resolve({ verified: true, method, ticket: "ticket-9", newId: "9".padStart(22, "N") }); }; }));
  await tick(/^삭제/);
  await joins();
  expect(screen.getByText("연결됐어요 · claude-code")).toBeInTheDocument();
  await act(async () => hello());
  await settle();
  expect(main.called("cut")).toEqual(["9".padStart(22, "N")]);
  expect(main.view.connections.map((item) => item.id)).toEqual([NEXT]);
  expect(main.called("release")).toEqual(["ticket-9"]);
  expect(screen.getByText("연결됐어요 · claude-code")).toBeInTheDocument();
  expect(box(/^삭제/)).not.toBeChecked(); // as main has it
  expect(Toast.warn).not.toHaveBeenCalled();
});
test("the AI app comes at the moment a right is changed: the page goes on from what main has", async () => {
  await add();
  await press("명령 복사");
  main.answer.connect = () => { main.view.connections = main.view.connections.map((item) => ({ ...item, client: { name: "claude-code", version: "2" } })); return main.view; };
  await tick(/^추가·수정/); // off, too late
  expect(box(/^추가·수정/)).toBeChecked();
  expect(screen.getByText("“밀린 일 전부 내일로 옮겨 줘”")).toBeInTheDocument();
  main.calls.length = 0;
  await tick(/^추가·수정/); // one press, and it is fewer rights: no check
  expect(main.called("verify")).toEqual([]);
  expect(main.called("update")).toEqual([{ id: NEXT, patch: { read: true, write: false, delete: false } }]);
  expect(box(/^추가·수정/)).not.toBeChecked();
  expect(screen.queryByText("“밀린 일 전부 내일로 옮겨 줘”")).toBeNull();
});
test("nothing is copied when the connection could not be made or the user cancelled", async () => {
  await add();
  main.fail("connect", "AGENT_TOO_MANY");
  await press("명령 복사");
  expect(Toast.error).toHaveBeenCalledWith("연결은 20개까지 만들 수 있어요. 쓰지 않는 연결을 끊어 주세요.");
  expect(copied).toEqual([]);
  main.ok("connect");
  main.expire();
  main.os = false;
  await press("명령 복사");
  await press("취소", within(screen.getByRole("alertdialog", { name: "본인 확인" })));
  expect(copied).toEqual([]);
  expect(main.view.connections).toEqual([]);
  expect(screen.getByRole("dialog", { name: "AI 앱 연결" })).toBeInTheDocument();
});
test("a clipboard that refuses says so", async () => {
  await add();
  navigator.clipboard.writeText = async () => { throw Error("denied"); };
  await press("명령 복사");
  expect(Toast.error).toHaveBeenCalledWith("복사하지 못했어요. 다시 눌러 주세요.");
  expect(screen.getByRole("button", { name: "명령 복사" })).toBeInTheDocument();
});
test("the command selected and copied by hand makes the connection too", async () => {
  await add();
  const body = document.querySelector(".add-dlg__body"), selection = jest.spyOn(document, "getSelection");
  selection.mockReturnValue({ toString: () => "할 일, 메모, 날짜" });
  fireEvent.copy(body);
  await settle();
  expect(main.called("connect")).toEqual([]);
  selection.mockReturnValue({ toString: () => command(NEXT) });
  fireEvent.copy(body);
  await settle();
  expect(main.called("connect")).toHaveLength(1);
  selection.mockRestore();
});
test("another connection of the same AI app is told, with what has to be done first there", async () => {
  await add({ server: "thread-dev", connections: [connection(CLAUDE, "회사 Claude", "claude"), connection(CODEX, "Codex", "codex"), connection("D".repeat(22), "Claude Desktop", "desktop")] });
  const said = () => document.querySelector(".step-dialog__callout--info");
  // Claude Code refuses a second registration of the name: how to delete the first one is open.
  expect(said()).toHaveTextContent("이미 연결한 회사 Claude가 있어요. 전에 만든 등록을 먼저 지워야 새 연결을 쓸 수 있어요. 지우는 명령은 아래에 있어요. 전에 만든 연결은 “연결됐어요”가 나온 뒤에 끊어 주세요.");
  expect(screen.getByText("claude mcp remove --scope user thread-dev")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
  expect(said()).toHaveTextContent("이미 연결한 Codex가 있어요. 새로 등록하면 전에 만든 연결은 쓰이지 않으니 연결 목록에서 끊어 주세요.");
  expect(screen.getByRole("button", { name: "이미 등록돼 있다고 나오면" })).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(screen.getByRole("radio", { name: "Claude Desktop" }));
  expect(said()).toHaveTextContent("이미 연결한 Claude Desktop이 있어요. 설정 파일에 전에 넣은 “thread-dev” 부분을 먼저 지워야 새 연결을 쓸 수 있어요.");
  fireEvent.click(screen.getByRole("radio", { name: "그 밖의 앱" }));
  expect(said()).toBeNull();
  // Once it is connected, the old one is out of use whatever the AI app is.
  fireEvent.click(screen.getByRole("radio", { name: "Claude Code" }));
  fireEvent.click(screen.getAllByRole("button", { name: "명령 복사" })[0]); // the other one is in the open fold
  await settle();
  await joins();
  expect(said()).toHaveTextContent("이미 연결한 회사 Claude가 있어요. 새로 등록하면 전에 만든 연결은 쓰이지 않으니 연결 목록에서 끊어 주세요.");
});
test("the first connection of an AI app has no such note, and the fold is closed", async () => {
  await add({ connections: [connection(CODEX, "Codex", "codex")] });
  expect(document.querySelector(".step-dialog__callout--info")).toBeNull();
  expect(screen.getByRole("button", { name: /이미 등록돼 있다고 나오면/ })).toHaveAttribute("aria-expanded", "false");
});
test("Claude Desktop: the steps and the lines for a file that has something already", async () => {
  await add();
  fireEvent.click(screen.getByRole("radio", { name: "Claude Desktop" }));
  await press("내용 복사");
  expect(JSON.parse(copied[0]).mcpServers.thread.args).toEqual([NEXT]);
  const fold = screen.getByRole("button", { name: "파일에 이미 내용이 있으면" });
  expect(fold).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(fold);
  fireEvent.click(screen.getAllByRole("button", { name: "추가할 줄 복사" })[0]);
  await settle();
  expect(copied[1]).toMatch(/^"thread": \{.*\},$/);
  // A file with nothing in it but { } is replaced; one that has Thread already or an empty list is told apart.
  expect(document.querySelector(".ag-steps")).toHaveTextContent("파일이 비어 있거나 { }만 있으면 아래 내용으로 모두 바꾸세요. 다른 내용이 있으면 바꾸지 말고");
  expect(document.querySelector(".ag-fold")).toHaveTextContent("이미 “thread” 부분이 있으면 먼저 지우세요.");
  expect(document.querySelector(".ag-fold")).toHaveTextContent("“mcpServers”가 비어 있으면 { } 안에 넣고, 끝의 쉼표는 빼세요.");
});

/* ------------------------------ One connection ------------------------------ */
function One({ dialog: Dialog, id = CLAUDE }) {
  const [ask, element] = useAgentCheck(), view = useAgentView(), one = view.connections.find((item) => item.id === id);
  return <WithStore>{one && <Dialog connection={one} place={view} ask={ask} onClose={onClose} />}{element}</WithStore>;
}
async function dialog(Dialog, extra, app = "claude") {
  main = installAgentMain({ connections: [connection(CLAUDE, "Claude Code", app, extra)] });
  const utils = render(<One dialog={Dialog} />);
  await settle();
  return utils;
}

test("the name: Enter saves it without the spaces around it; an empty one cannot be saved", async () => {
  await dialog(RenameDialog);
  const field = screen.getByRole("textbox", { name: "연결 이름" });
  expect(field).toHaveFocus();
  expect(field).toHaveAttribute("maxlength", "40");
  fireEvent.change(field, { target: { value: "   " } });
  expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.change(field, { target: { value: " 집 Claude " } });
  fireEvent.keyDown(field, { key: "Enter", isComposing: true }); // still writing Korean
  await settle();
  expect(main.called("update")).toEqual([]);
  fireEvent.keyDown(field, { key: "Enter" });
  await settle();
  expect(main.called("update")).toEqual([{ id: CLAUDE, patch: { name: "집 Claude" } }]);
  expect(onClose).toHaveBeenCalledTimes(1);
});
test("the name: the same one asks nothing, and a refusal keeps the dialog", async () => {
  await dialog(RenameDialog);
  main.fail("update", "VAULT_BUSY");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "새 이름" } });
  await press("저장");
  expect(Toast.error).toHaveBeenCalledWith("다른 작업이 끝나지 않았어요. 잠시 뒤에 다시 해 주세요.");
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox")).toHaveValue("새 이름");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Claude Code" } });
  await press("저장");
  expect(main.called("update")).toHaveLength(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("the rights: fewer are saved at once, more ask for the check", async () => {
  await dialog(RightsDialog);
  expect(screen.getByText(/줄이는 것은 본인 확인 없이 바로 저장돼요/)).toBeInTheDocument();
  await flip("추가·수정");
  await flip("읽기"); // the last one
  expect(screen.getByRole("switch", { name: "읽기" })).toBeChecked();
  expect(screen.getByText("권한은 하나 이상 켜 두어야 해요. 모두 막으려면 연결을 끊으세요.")).toBeInTheDocument();
  await press("저장");
  expect(main.called("update")).toEqual([{ id: CLAUDE, patch: { read: true, write: false, delete: false } }]);
  expect(main.called("verify")).toEqual([]);
  await flip("삭제");
  expect(screen.getByText(/새로 켠 권한이 있어서 저장할 때 본인 확인을 해요/)).toBeInTheDocument();
  await press("저장");
  expect(main.called("update")[1]).toMatchObject({ patch: { read: true, delete: true }, ticket: "ticket-1" });
  expect(main.called("release")).toEqual(["ticket-1"]);
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("secret categories: names after the check, one on with it, off without", async () => {
  const { unmount } = await dialog(SecretDialog, { grants: ["money"] });
  act(() => setAgentHome({ categories: CATEGORIES, taskMap: {}, secretOpen: false }));
  expect(screen.getByText("허용한 비밀 카테고리 1개")).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/건강|재무/);
  await press("이름 보고 고르기");
  expect(main.called("verify").pop()).toEqual({ purpose: "secret", connection: CLAUDE, method: "os", why: "비밀 카테고리 이름을 보려면 확인이 필요해요." });
  expect(screen.getAllByRole("switch").map((item) => item.getAttribute("aria-label"))).toEqual(["건강", "재무", "비밀 카테고리 요청 받기"]);
  await flip("재무");
  expect(main.called("update")[0]).toEqual({ id: CLAUDE, patch: { grants: [] } });
  await flip("건강");
  expect(main.called("update")[1]).toEqual({ id: CLAUDE, patch: { grants: ["health"] }, ticket: "ticket-1" });
  main.expire();
  await flip("재무"); // the check ran out: asked again
  expect(main.called("update").pop()).toEqual({ id: CLAUDE, patch: { grants: ["health", "money"] }, ticket: "ticket-2" });
  await flip("비밀 카테고리 요청 받기");
  expect(main.called("update").pop()).toEqual({ id: CLAUDE, patch: { ask: false } });
  unmount();
  expect(main.called("release")).toContain("ticket-2");
});
test("secret categories: all off without seeing a name; names show while their lock is open; none at all", async () => {
  await dialog(SecretDialog, { grants: ["money", "health"] });
  act(() => setAgentHome({ categories: CATEGORIES, taskMap: {}, secretOpen: false }));
  await press("모두 끄기");
  expect(main.called("update")).toEqual([{ id: CLAUDE, patch: { grants: [] } }]);
  expect(main.called("verify")).toEqual([]);
  expect(screen.queryByRole("button", { name: "모두 끄기" })).toBeNull();
  act(() => setAgentHome({ categories: CATEGORIES, taskMap: {}, secretOpen: true }));
  expect(screen.getByRole("switch", { name: "건강" })).not.toBeChecked();
  act(() => setAgentHome({ categories: { work: CATEGORIES.work }, taskMap: {}, secretOpen: true }));
  expect(screen.getByText("비밀 카테고리가 없어요")).toBeInTheDocument();
});

test("the command again: of an AI app that has not come yet, and of one without a command", async () => {
  await dialog(CommandDialog, { client: null }, "codex");
  expect(screen.getByRole("dialog", { name: "명령 다시 보기" })).toHaveTextContent("Claude Code는 아직 연결 안 됐어요. 아래대로 하면 연결돼요.");
  await press("명령 복사");
  expect(copied[0]).toMatch(/^codex mcp add/);
  expect(main.called("connect")).toEqual([]);
  await main.push({ connections: [connection(CLAUDE, "커서", "other")] });
  expect(screen.getByRole("dialog", { name: "연결 방법 다시 보기" })).toHaveTextContent("커서의 연결 정보예요.");
});

test("cutting: the command that is left to run, and a refusal keeps the dialog", async () => {
  await dialog(CutDialog, undefined, "codex");
  await press("지우는 명령 복사");
  expect(copied).toEqual(["codex mcp remove thread"]);
  main.fail("cut", "AGENT_FAILED");
  await press("연결 끊기");
  expect(Toast.error).toHaveBeenCalledWith("처리하지 못했어요. 다시 해 주세요.");
  expect(onClose).not.toHaveBeenCalled();
  main.ok("cut");
  await press("연결 끊기");
  expect(main.called("cut")).toEqual([CLAUDE, CLAUDE]);
  expect(onClose).toHaveBeenCalledTimes(1);
});
test("cutting an AI app with a settings file names the part to delete", async () => {
  await dialog(CutDialog, undefined, "desktop");
  expect(screen.getByRole("dialog")).toHaveTextContent("Claude Desktop의 설정 파일에서 thread 부분을 지우세요.");
});

test("clearing the records", async () => {
  main = installAgentMain({ connections: [connection(CODEX, "Codex", "codex")] });
  const onCleared = jest.fn(), { rerender } = render(<ClearDialog undoable={0} onCleared={onCleared} onClose={onClose} />);
  expect(screen.queryByText(/아직 되돌릴 수 있는 기록/)).toBeNull();
  rerender(<ClearDialog undoable={3} onCleared={onCleared} onClose={onClose} />);
  expect(screen.getByText(/아직 되돌릴 수 있는 기록이 3개 있어요/)).toBeInTheDocument();
  main.fail("clear", "VAULT_BUSY");
  await press("모두 지우기");
  expect(onCleared).not.toHaveBeenCalled();
  main.ok("clear");
  await press("모두 지우기");
  expect(onCleared).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});
