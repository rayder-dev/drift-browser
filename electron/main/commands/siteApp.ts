import type { BrowserEngine } from "../engine/BrowserEngine";
import { record, str, optStr } from "../ipc/validate";
import { titleFor } from "../siteApp/icon";
import { websiteUrl, type SiteApps } from "../siteApp";

const UI = ["chrome", "overlay", "internal"] as const;

/** "Open site as an app" and its desktop shortcut. Port of the matching commands in commands/window.rs. */
export function registerSiteAppCommands(engine: BrowserEngine, siteApps: SiteApps): void {
  const args = (raw: unknown) => ({ url: str(record(raw).url, 8192), title: optStr(record(raw).title, 300) });

  engine.commands.register("open_site_as_app", {
    allow: UI,
    validate: args,
    handler: (a) => {
      siteApps.open(websiteUrl(a.url), a.title);
    },
  });

  // Writes a desktop shortcut that opens the page as an app, and returns the file it wrote so the UI can name it.
  engine.commands.register("create_site_app_shortcut", {
    allow: UI,
    validate: args,
    handler: (a) => {
      const url = websiteUrl(a.url);
      const title = a.title?.trim() || titleFor(url);
      return siteApps.createShortcut(url, title);
    },
  });
}
