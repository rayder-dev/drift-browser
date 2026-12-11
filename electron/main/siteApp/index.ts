import { BaseWindow, WebContentsView, app, shell, type WebContents } from "electron";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { appIconPath } from "../engine/WindowManager";
import { LAUNCH_FLAG } from "../launch/launch";
import { externalScheme } from "../lib/externalLinks";
import { stableExePath } from "../lib/stableExe";
import { fetchSiteIcon, safeFileName, sameSite, titleFor } from "./icon";

export function websiteUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (e) {
    throw new Error(`That isn’t a URL: ${(e as Error).message}`);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.hostname === "") throw new Error("Only a website can be opened as an app");
  return parsed;
}

export function labelFor(url: URL): string {
  const readable = url.hostname.toLowerCase().replace(/[^a-z0-9]/g, "-");
  return `site-app-${readable}-${createHash("sha256").update(url.href).digest("hex").slice(0, 12)}`;
}

export function desktopExec(parts: string[]): string {
  return parts.map((s) => `"${s.replace(/(["\\$`])/g, "\\$1").replace(/%/g, "%%")}"`).join(" ");
}

export type AppWindowKey = "reload" | "hard-reload" | "back" | "forward" | "close";

export function appWindowKey(input: { type: string; key: string; control: boolean; meta: boolean; alt: boolean; shift: boolean }): AppWindowKey | null {
  if (input.type !== "keyDown") return null;
  const mod = input.control || input.meta;
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  if (key === "F5") return mod || input.shift ? "hard-reload" : "reload";
  if (mod && !input.alt && key === "r") return input.shift ? "hard-reload" : "reload";
  if (input.alt && !mod && key === "ArrowLeft") return "back";
  if (input.alt && !mod && key === "ArrowRight") return "forward";
  if (key === "BrowserBack") return "back";
  if (key === "BrowserForward") return "forward";
  if (mod && !input.alt && !input.shift && key === "w") return "close";
  return null;
}

export class SiteApps {
  private readonly windows = new Map<string, BaseWindow>();

  constructor(
    private readonly engine: BrowserEngine,
    private readonly profileDir: string,
    private readonly openInBrowser: (url: string) => void,
    private readonly openExternal: (url: string, page: WebContents, parent: BaseWindow) => void = () => {},
  ) {}

  windowFor(label: string): BaseWindow | undefined {
    const win = this.windows.get(label);
    return win && !win.isDestroyed() ? win : undefined;
  }

  open(url: URL, title?: string): string {
    const label = labelFor(url);
    const existing = this.windows.get(label);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return label;
    }
    const session = this.engine.sessions.get({ kind: "regular" });
    const view = new WebContentsView({ webPreferences: { session, contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const wc = view.webContents;
    const win = new BaseWindow({ width: 1100, height: 760, minWidth: 400, minHeight: 300, title: title?.trim() || titleFor(url), backgroundColor: "#16171b", icon: appIconPath() });
    win.contentView.addChildView(view);
    const fit = () => {
      const { width, height } = win.getContentBounds();
      view.setBounds({ x: 0, y: 0, width, height });
    };
    fit();
    win.on("resize", fit);
    this.windows.set(label, win);
    win.once("closed", () => {
      this.windows.delete(label);
      if (!wc.isDestroyed()) wc.close();
    });
    wc.once("destroyed", () => {
      if (!win.isDestroyed()) win.close();
    });

    wc.on("before-input-event", (e, input) => {
      const action = appWindowKey(input);
      if (!action) return;
      e.preventDefault();
      if (input.isAutoRepeat) return;
      const history = wc.navigationHistory;
      if (action === "reload") wc.reload();
      else if (action === "hard-reload") wc.reloadIgnoringCache();
      else if (action === "back" && history.canGoBack()) history.goBack();
      else if (action === "forward" && history.canGoForward()) history.goForward();
      else if (action === "close") win.close();
    });

    const handBack = (target: string): boolean => {
      let next: URL;
      try {
        next = new URL(target);
      } catch {
        return true;
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") {
        if (externalScheme(target)) this.openExternal(target, wc, win);
        return true;
      }
      if (sameSite(next, url)) return false;
      this.openInBrowser(next.href);
      return true;
    };
    wc.on("will-navigate", (e, target) => {
      if (handBack(target)) e.preventDefault();
    });
    wc.on("will-redirect", (e, target) => {
      if (handBack(target)) e.preventDefault();
    });
    wc.setWindowOpenHandler(({ url: target }) => {
      if (!handBack(target)) setImmediate(() => !wc.isDestroyed() && void wc.loadURL(target));
      return { action: "deny" };
    });

    const ctx = { tabId: label, incognito: false, windowId: label };
    void wc
      .loadURL("about:blank")
      .then(() => this.engine.scripts.install(wc, ctx))
      .catch((e) => console.error("could not install page scripts in the app window:", e))
      .then(() => {
        if (!wc.isDestroyed()) void wc.loadURL(url.href);
      });
    return label;
  }

  async createShortcut(url: URL, title: string): Promise<string> {
    const label = labelFor(url);
    const icon = await fetchSiteIcon(url, path.join(this.profileDir, "site-app-icons"), label, this.engine.sessions.get({ kind: "regular" }).getUserAgent());
    const desktop = app.getPath("desktop");
    const ext = process.platform === "win32" ? ".lnk" : ".desktop";
    const base = safeFileName(title);
    let file = path.join(desktop, `${base}${ext}`);
    for (let n = 1; fs.existsSync(file) && n < 1000; n++) file = path.join(desktop, `${base} (${n})${ext}`);

    const exe = stableExePath();
    if (!exe) throw new Error("Drift is running from a temporary folder, so a shortcut would stop working. Install Drift or move its folder first.");
    const args = [...(app.isPackaged ? [] : [app.getAppPath()]), `${LAUNCH_FLAG}${url.href}`];
    const description = `${title} – opened as an app in Drift`;
    if (process.platform === "win32") {
      const ok = shell.writeShortcutLink(file, "create", {
        target: exe,
        args: args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" "),
        description,
        icon: icon ?? exe,
        iconIndex: 0,
        cwd: path.dirname(exe),
        appUserModelId: "app.drift.browser",
      });
      if (!ok) throw new Error("Couldn’t write the shortcut to the desktop");
    } else if (process.platform === "linux") {
      const entry = ["[Desktop Entry]", "Type=Application", `Name=${title.replace(/[\r\n]/g, " ")}`, `Comment=${description.replace(/[\r\n]/g, " ")}`, `Exec=${desktopExec([exe, ...args])}`, `Icon=${icon ?? app.getName().toLowerCase()}`, "Terminal=false", "Categories=Network;WebBrowser;"].join("\n");
      fs.writeFileSync(file, entry, { mode: 0o755 });
    } else {
      throw new Error("Desktop shortcuts are only implemented on Windows and Linux.");
    }
    return file;
  }
}
