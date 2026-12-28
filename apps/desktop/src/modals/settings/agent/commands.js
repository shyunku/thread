// What the user pastes into an AI app (#117.3 mock cmdOf, RM). `place` is the view: { server, helper,
// home }; id is the connection's. The shapes are those of the AI apps, checked in
// docs/tasks/0117-design.md.
const entry = ({ helper }, id) => ({ command: helper, args: [id] });

export function addCommand(app, place, id) {
  if (app === "claude") return `claude mcp add --scope user ${place.server} "--" "${place.helper}" ${id}`;
  if (app === "codex") return `codex mcp add ${place.server} "--" "${place.helper}" ${id}`;
  return `{\n  "mcpServers": {\n    ${JSON.stringify(place.server)}: {\n      "command": ${JSON.stringify(place.helper)},\n      "args": [${JSON.stringify(id)}]\n    }\n  }\n}`;
}
export function removeCommand(app, { server }) {
  if (app === "claude") return `claude mcp remove --scope user ${server}`;
  if (app === "codex") return `codex mcp remove ${server}`;
  return null;
}
// One line for a settings file that has other servers already, and one for a file without any.
export const entryLine = (place, id) => `${JSON.stringify(place.server)}: ${JSON.stringify(entry(place, id))},`;
export const serversLine = (place, id) => `"mcpServers": { ${entryLine(place, id).slice(0, -1)} },`;
export const helperCommand = ({ helper }, id) => `"${helper}" ${id}`;
export const homeFile = ({ home }, file) => `${String(home ?? "").replace(/[\\/]+$/, "")}\\${file}`;
