import { addCommand, entryLine, helperCommand, homeFile, removeCommand, serversLine } from "./commands";

// What goes into the AI apps (#117.3): the shapes checked against them in docs/tasks/0117-design.md.
const place = { server: "thread", helper: "C:\\Users\\me\\AppData\\Local\\Thread\\agent\\thread-mcp.exe", home: "C:\\Users\\me\\" }, id = "t7Qx2mVb9KpLr4Zs8WcYhg";

test("the commands of the terminal apps", () => {
  expect(addCommand("claude", place, id)).toBe(`claude mcp add --scope user thread "--" "${place.helper}" ${id}`);
  expect(addCommand("codex", place, id)).toBe(`codex mcp add thread "--" "${place.helper}" ${id}`);
  expect(removeCommand("claude", place)).toBe("claude mcp remove --scope user thread");
  expect(removeCommand("codex", place)).toBe("codex mcp remove thread");
  expect(removeCommand("desktop", place)).toBeNull();
  expect(helperCommand(place, id)).toBe(`"${place.helper}" ${id}`);
});
test("the settings file: the whole of it and the lines to add are right JSON", () => {
  const server = { command: place.helper, args: [id] };
  expect(JSON.parse(addCommand("desktop", place, id))).toEqual({ mcpServers: { thread: server } });
  expect(addCommand("desktop", place, id)).toContain(`"args": ["${id}"]`);
  // Put in where the page says: right after the opening brace, before what is there.
  expect(JSON.parse(`{"mcpServers": {\n${entryLine(place, id)}\n"notes": {}}}`)).toEqual({ mcpServers: { thread: server, notes: {} } });
  expect(JSON.parse(`{\n${serversLine(place, id)}\n"theme": "dark"}`)).toEqual({ mcpServers: { thread: server }, theme: "dark" });
  // An empty list: without the comma, as the page says.
  expect(JSON.parse(`{"mcpServers": {${entryLine(place, id).replace(/,$/, "")}}, "theme": "dark"}`)).toEqual({ mcpServers: { thread: server }, theme: "dark" });
});
test("a name of its own (a development build) and the files of other apps", () => {
  expect(addCommand("claude", { ...place, server: "thread-dev" }, id)).toContain("user thread-dev \"--\"");
  expect(homeFile(place, ".cursor\\mcp.json")).toBe("C:\\Users\\me\\.cursor\\mcp.json");
  expect(homeFile({}, "x")).toBe("\\x");
});
