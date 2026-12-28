import { configureStore } from "@reduxjs/toolkit";
import { act } from "@testing-library/react";
import { Provider } from "react-redux";
import accountReducer from "../../store/accountSlice";
import IpcSender from "../../utils/IpcSender";
import { resetAgentStore } from "./agentStore";

// Tests only: main's side of the app connections (#117.3) as public/electron/agent/agentService.js
// answers it, with synthetic data. main.answer[name] replaces one answer, main.calls has every call.
export const CLAUDE = "C".repeat(22);
export const CODEX = "X".repeat(22);
export const NEXT = "N".repeat(22); // the id of the next connection
export const at = (hour, minute = 0, day = 28) => new Date(2026, 11, day, hour, minute).getTime();

export const connection = (id, name, app, extra) => ({
  id, name, app, read: true, write: true, delete: false, grants: [], ask: true, createdAt: at(9, 0, 20), lastUsedAt: at(14, 0), client: { name: `${app}-app`, version: "1.0.0" }, limited: null, full: false, ...extra,
});
export const task = (id, title, extra) => ({ type: "task", id, kind: "changed", title, ...extra });
export const change = (id, items, extra) => ({
  id, by: { id: CLAUDE, name: "Claude Code" }, at: at(14, 0), kind: "change", tool: "update_tasks", state: "open", items, more: 0, ...extra,
});
export const back = (entry, results = {}) => ({
  ...entry, state: "undone", undone: { at: at(14, 20), by: null, items: entry.items.map((item) => ({ ...item, result: "back", ...results[item.id] })) },
});
const fail = (code, extra) => { throw Object.assign(Error(code), extra); };

const saved = IpcSender.agent;
export function installAgentMain({ connections = [], activity = [], os = true, password = "right", ...rest } = {}) {
  resetAgentStore();
  const listeners = { state: new Set(), changes: new Set(), open: new Set() }, tickets = new Map();
  let count = 0;
  const main = {
    view: { on: true, problem: null, locked: false, visible: true, server: "thread", helper: "C:\\T\\agent\\thread-mcp.exe", home: "C:\\Users\\me", connections, requests: [], ...rest },
    activity, os, password, calls: [], answer: {}, tickets,
    called: (name) => main.calls.filter(([other]) => other === name).map(([, input]) => input),
    emit: (topic, data) => act(async () => { listeners[topic].forEach((fn) => fn(data)); }),
    // Something changed in main: the new view goes out.
    push: (patch) => { Object.assign(main.view, patch); return main.emit("state", copy(main.view)); },
    expire: () => tickets.clear(),
    restore: () => { IpcSender.agent = saved; resetAgentStore(); },
  };
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const of = (id) => main.view.connections.find((item) => item.id === id) ?? fail("AGENT_NOT_FOUND");
  const need = (ticket, purpose) => { if (!purpose.includes(tickets.get(ticket))) fail("AGENT_CHECK_NEEDED"); };
  const patch = (id, next) => { main.view.connections = main.view.connections.map((item) => (item.id === id ? { ...item, ...next } : item)); };
  const actions = {
    state: () => main.view,
    verify: ({ purpose, method, password: typed }) => {
      if (!(method === "os" ? main.os : !!typed && typed === main.password)) return { verified: false, method, code: method === "os" ? "OS_AUTH_CANCELLED" : "PASSWORD_REJECTED", osAvailable: main.os, passwordAvailable: !!main.password };
      const ticket = `ticket-${++count}`;
      tickets.set(ticket, purpose);
      return { verified: true, method, ticket, ...(purpose === "on" || purpose === "connect" ? { newId: count === 1 ? NEXT : `${count}`.padStart(22, "N") } : {}) };
    },
    release: (ticket) => tickets.delete(ticket),
    toggle: ({ on, ticket }) => { if (on) need(ticket, ["on"]); main.view.on = on; return main.view; },
    connect: ({ ticket, app, ...rights }) => {
      need(ticket, ["on", "connect"]);
      const id = Number(ticket.split("-")[1]) === 1 ? NEXT : ticket.split("-")[1].padStart(22, "N");
      if (main.view.connections.some((item) => item.id === id)) patch(id, { app, ...rights });
      else main.view.connections = [...main.view.connections, connection(id, "새로 만든 연결", app, { ...rights, client: null, lastUsedAt: null })];
      return main.view;
    },
    update: ({ id, patch: next, ticket }) => {
      const was = of(id), more = ["read", "write", "delete"].some((key) => next[key] && !was[key]) || (next.grants ?? []).some((grant) => !was.grants.includes(grant));
      if (more) need(ticket, ["rights", "secret", "connect", "on"]);
      patch(id, next);
      return main.view;
    },
    cut: (id) => { of(id); main.view.connections = main.view.connections.filter((item) => item.id !== id); return main.view; },
    activity: ({ limit = 20, ids }) => ({ items: ids ? ids.map((id) => main.activity.find((entry) => entry.id === id)).filter(Boolean) : main.activity.slice(0, limit), more: !ids && main.activity.length > limit, ...(ids ? {} : { undoable: main.activity.filter((entry) => entry.state === "open" || entry.state === "locked").length }) }),
    undo: ({ ids }) => {
      const changes = ids.map((id) => back(main.activity.find((entry) => entry.id === id)));
      main.activity = main.activity.map((entry) => changes.find((item) => item.id === entry.id) ?? entry);
      return { changes, skipped: [] };
    },
    clear: () => { main.activity = []; return main.view; },
    answer: ({ id, answer, categories, ticket }) => {
      if (answer === "allow") { need(ticket, ["request"]); patch(id, { grants: [...of(id).grants, ...categories] }); }
      if (answer === "never") patch(id, { ask: false });
      main.view.requests = main.view.requests.filter((request) => request.id !== id);
      return main.view;
    },
  };
  IpcSender.agent = Object.fromEntries(Object.keys(actions).map((name) => [name, (...args) => {
    const callback = args.pop();
    main.calls.push([name, args[0]]);
    Promise.resolve().then(() => (main.answer[name] ?? actions[name])(args[0])).then(
      (data) => callback({ success: true, data: copy(data) }),
      (error) => callback({ success: false, data: { code: error.message, count: error.count } }),
    );
  }]));
  const on = (topic) => (fn) => { listeners[topic].add(fn); return () => listeners[topic].delete(fn); };
  Object.assign(IpcSender.agent, { onState: on("state"), onChanges: on("changes"), onOpen: on("open") });
  main.fail = (name, code, extra) => { main.answer[name] = () => fail(code, extra); };
  main.ok = (name) => { delete main.answer[name]; };
  return main;
}

// Lets every answer that is on its way arrive.
export const settle = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });

export const CATEGORIES = Object.fromEntries([
  { id: "work", title: "업무", color: "#5588ff", secret: false }, { id: "health", title: "건강", color: "#ff8888", secret: true }, { id: "money", title: "재무", color: "#55cccc", secret: true },
].map((category, i) => [category.id, { ...category, created_at: i + 1 }]));

const store = configureStore({ reducer: { account: accountReducer } });
export const WithStore = ({ children }) => <Provider store={store}>{children}</Provider>;
