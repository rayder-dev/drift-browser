import { BaseWindow, WebContentsView, app, shell } from "electron";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { appIconPath } from "../engine/WindowManager";
import { LAUNCH_FLAG } from "../launch/launch";
import { fetchSiteIcon, safeFileName, sameSite, titleFor } from "./icon";

// Port of src-tauri/src/site_app.rs: a site in a window of its own, with no tab strip, no address bar and
// no browser around it, and optionally a desktop shortcut that opens it directly.
//
// A real window rather than a tab that hides the chrome: the site gets its own taskbar button, its own
// Alt-Tab entry and a title of its own. It can reach nothing of the browser's: it is plain web content
// with no bridge, as any page in a tab is. Navigation away from the site's own registrable domain is
// handed back to the browser, which is what a person expects of an app window and what stops one being
// turned into a general-purpose browser without the address bar that would show where it had gone.

/** The address a site app or shortcut can be made for: a website, nothing the browser draws itself. */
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

/** A window label unique to the whole URL, not just its host: a.b.com and a-b.com must not share one. */
export function labelFor(url: URL): string {
  const readable = url.hostname.toLowerCase().replace(/[^a-z0-9]/g, "-");
  return `site-app-${readable}-${createHash("sha256").update(url.href).digest("hex").slice(0, 12)}`;
}

export class SiteApps {
  private readonly windows = new Map<string, BaseWindow>();

  /**
   * `openInBrowser` receives the addresses the app window hands back; `profileDir` is where the site
   * icons for shortcuts are kept.
   */
  constructor(
    private readonly engine: BrowserEngine,
    private readonly profileDir: string,
    private readonly openInBrowser: (url: string) => void,
  ) {}

  /** Opens `url` in its own window and returns its label. A second request for the same site focuses the window already open. */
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

    // Another site is the browser's business; so is every address that is not a web page.
    const handBack = (target: string): boolean => {
      let next: URL;
      try {
        next = new URL(target);
      } catch {
        return true;
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") return true;
      if (sameSite(next, url)) return false;
      this.openInBrowser(next.href);
      return true;
    };
    wc.on("will-navigate", (e, target) => {
      if (handBack(target)) e.preventDefault();
    });
    wc.setWindowOpenHandler(({ url: target }) => {
      if (!handBack(target)) setImmediate(() => !wc.isDestroyed() && void wc.loadURL(target));
      return { action: "deny" };
    });

    // The page scripts must be in place before the first byte is read; the protocol answers only once the page has one.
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

  /** Puts a shortcut to `url` on the desktop, wearing the site's icon when one can be had. Returns the file written. */
  async createShortcut(url: URL, title: string): Promise<string> {
    const label = labelFor(url);
    const icon = await fetchSiteIcon(url, path.join(this.profileDir, "site-app-icons"), label, this.engine.sessions.get({ kind: "regular" }).getUserAgent());
    const desktop = app.getPath("desktop");
    // The title is the page's own: it must not replace a shortcut that is already on the desktop (a site
    // called "Google Chrome" would overwrite the real one). Numbered instead, as downloads are.
    const ext = process.platform === "win32" ? ".lnk" : ".desktop";
    const base = safeFileName(title);
    let file = path.join(desktop, `${base}${ext}`);
    for (let n = 1; fs.existsSync(file) && n < 1000; n++) file = path.join(desktop, `${base} (${n})${ext}`);

    const exe = process.execPath;
    // Unpackaged, the executable is the engine itself and has to be told which app to run.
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
      });
      if (!ok) throw new Error("Couldn’t write the shortcut to the desktop");
    } else if (process.platform === "linux") {
      const quote = (s: string) => `"${s.replace(/(["\\$`])/g, "\\$1")}"`;
      const entry = ["[Desktop Entry]", "Type=Application", `Name=${title.replace(/[\r\n]/g, " ")}`, `Comment=${description.replace(/[\r\n]/g, " ")}`, `Exec=${[exe, ...args].map(quote).join(" ")}`, `Icon=${icon ?? app.getName().toLowerCase()}`, "Terminal=false", "Categories=Network;WebBrowser;"].join("\n");
      fs.writeFileSync(file, entry, { mode: 0o755 });
    } else {
      throw new Error("Desktop shortcuts are only implemented on Windows and Linux.");
    }
    return file;
  }
}
