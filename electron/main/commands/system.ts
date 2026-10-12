import { app, shell } from "electron";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { HiddenLock } from "../bookmarks/lock";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, optStr, record, str } from "../ipc/validate";

const run = promisify(execFile);
const UI = ["chrome", "overlay", "internal"] as const;
const APP_NAME = "Drift";
/** ProgID for pages this browser opens; must be unique to this app. */
const PROG_ID = "DriftHTML";

/** Everything written to the registry to be listed as a browser, as (key, value name or null for the default, data). */
export function browserRegistration(exe: string): [key: string, name: string | null, data: string][] {
  const client = `Software\\Clients\\StartMenuInternet\\${APP_NAME}`;
  const caps = `${client}\\Capabilities`;
  const prog = `Software\\Classes\\${PROG_ID}`;
  const icon = `${exe},0`;
  return [
    [client, null, APP_NAME],
    [`${client}\\DefaultIcon`, null, icon],
    [`${client}\\shell\\open\\command`, null, `"${exe}"`],
    [caps, "ApplicationName", APP_NAME],
    [caps, "ApplicationDescription", "Drift browser"],
    [`${caps}\\URLAssociations`, "http", PROG_ID],
    [`${caps}\\URLAssociations`, "https", PROG_ID],
    [`${caps}\\FileAssociations`, ".htm", PROG_ID],
    [`${caps}\\FileAssociations`, ".html", PROG_ID],
    [prog, null, "Drift HTML Document"],
    [`${prog}\\DefaultIcon`, null, icon],
    [`${prog}\\shell\\open\\command`, null, `"${exe}" "%1"`],
    ["Software\\RegisteredApplications", APP_NAME, caps],
  ];
}

/**
 * The launch password, split screen and "make Drift the default browser". Port of commands/app_lock.rs,
 * the split-view commands of commands/tabs.rs and default_browser.rs.
 */
export function registerSystemCommands(engine: BrowserEngine, appLock: HiddenLock): void {
  // ---- launch password --------------------------------------------------------------------------

  const lockStatus = () => ({ enabled: appLock.isSet(), unlocked: appLock.isOpen() });
  const lockChanged = () => engine.broadcast("app-lock-changed", lockStatus());
  engine.commands.register("get_app_lock_status", { allow: UI, validate: noArgs, handler: lockStatus });
  engine.commands.register("unlock_app", {
    allow: UI,
    validate: (raw) => ({ password: str(record(raw).password, 1024) }),
    handler: async (a) => {
      const ok = await appLock.unlock(a.password);
      if (ok) lockChanged();
      return ok;
    },
  });
  engine.commands.register("set_app_lock_password", {
    allow: UI,
    validate: (raw) => ({ current: optStr(record(raw).current, 1024), next: optStr(record(raw).next, 1024) }),
    handler: async (a) => {
      await appLock.setPassword(a.current, a.next);
      lockChanged();
    },
  });

  // ---- split view -------------------------------------------------------------------------------

  const fraction = (v: unknown): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("expected a fraction");
    return Math.min(1, Math.max(0, v));
  };
  engine.commands.register("set_split_panes", {
    allow: ["chrome"],
    validate: (raw) => {
      const panes = record(raw).panes;
      if (!Array.isArray(panes) || panes.length > 8) throw new Error("expected up to eight panes");
      return {
        panes: panes.map((p) => {
          const r = record(p);
          return { tabId: str(r.tabId, 64), leftFrac: fraction(r.leftFrac), topFrac: fraction(r.topFrac), widthFrac: fraction(r.widthFrac), heightFrac: fraction(r.heightFrac) };
        }),
      };
    },
    handler: (a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      if (!win) throw new Error("no browser window for this caller");
      if (a.panes.length === 0) engine.tabs.clearSplit(win.id);
      else engine.tabs.showSplit(win.id, a.panes);
    },
  });
  engine.commands.register("clear_split_panes", {
    allow: ["chrome"],
    validate: noArgs,
    handler: (_a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      if (win) engine.tabs.clearSplit(win.id);
    },
  });

  // ---- default browser --------------------------------------------------------------------------

  engine.commands.register("make_default_browser", {
    allow: UI,
    validate: noArgs,
    // Becoming the default is the person's decision in the system's own settings: the browser registers
    // itself as a candidate and opens that page, as every browser does.
    handler: async () => {
      if (process.platform === "win32") {
        // Registered per user under HKCU: no elevation, undone from the same Settings page.
        for (const [key, name, data] of browserRegistration(process.execPath)) {
          await run("reg.exe", ["add", `HKCU\\${key}`, ...(name === null ? ["/ve"] : ["/v", name]), "/t", "REG_SZ", "/d", data, "/f"]);
        }
        await shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${APP_NAME}`);
      } else if (process.platform === "linux") {
        await run("xdg-settings", ["set", "default-web-browser", `${app.getName().toLowerCase()}.desktop`]);
      } else {
        app.setAsDefaultProtocolClient("http");
        app.setAsDefaultProtocolClient("https");
      }
    },
  });
}
