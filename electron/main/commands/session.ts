import { app } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import type { SessionStore, WorkspaceGroup, WorkspaceTab } from "../workspaces/session";

const MAX_TABS = 5000;

function tabs(v: unknown): WorkspaceTab[] {
  if (!Array.isArray(v) || v.length > MAX_TABS) throw new Error("expected a list of tabs");
  return v.map((raw) => {
    const t = record(raw);
    if (typeof t.pinned !== "boolean") throw new Error("expected pinned flag");
    const groupId = t.groupId === undefined || t.groupId === null ? null : str(t.groupId, 64);
    return { url: str(t.url, 8192), title: str(t.title, 2000), pinned: t.pinned, groupId };
  });
}

function groups(v: unknown): WorkspaceGroup[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_TABS) throw new Error("expected a list of groups");
  return v.map((raw) => {
    const g = record(raw);
    if (typeof g.collapsed !== "boolean") throw new Error("expected collapsed flag");
    return { id: str(g.id, 64), name: str(g.name, 200), color: str(g.color, 64), collapsed: g.collapsed };
  });
}

export function registerSessionCommands(engine: BrowserEngine, session: SessionStore): void {
  let quitting = false;
  app.on("before-quit", () => {
    quitting = true;
  });
  engine.windows.onClosed((win) => {
    if (!quitting && engine.windows.all().some((w) => !w.incognito)) session.forgetWindow(win.label);
  });
  engine.commands.register("save_session", {
    allow: ["chrome"],
    validate: (raw) => ({ tabs: tabs(record(raw).tabs), groups: groups(record(raw).groups) }),
    handler: (a, ctx) => session.saveWindow(engine.labelOf(ctx.sender), a.tabs, a.groups),
  });
  engine.commands.register("get_last_session", { allow: ["chrome"], validate: noArgs, handler: () => session.get() });
  engine.commands.register("clear_session", { allow: ["chrome"], validate: noArgs, handler: () => session.clear() });
}
