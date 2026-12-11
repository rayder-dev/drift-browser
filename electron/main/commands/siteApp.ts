import type { BrowserEngine } from "../engine/BrowserEngine";
import { record, str, optStr } from "../ipc/validate";
import { titleFor } from "../siteApp/icon";
import { websiteUrl, type SiteApps } from "../siteApp";
import { showFailure } from "../lib/dialogs";
import { tr } from "../ui/text";

const UI = ["chrome", "overlay", "internal"] as const;

export function registerSiteAppCommands(engine: BrowserEngine, siteApps: SiteApps, russian: () => boolean = () => false): void {
  const args = (raw: unknown) => ({ url: str(record(raw).url, 8192), title: optStr(record(raw).title, 300) });

  engine.commands.register("open_site_as_app", {
    allow: UI,
    validate: args,
    handler: (a) => {
      siteApps.open(websiteUrl(a.url), a.title);
    },
  });

  engine.commands.register("create_site_app_shortcut", {
    allow: UI,
    validate: args,
    handler: async (a) => {
      const url = websiteUrl(a.url);
      const title = a.title?.trim() || titleFor(url);
      try {
        return await siteApps.createShortcut(url, title);
      } catch (e) {
        const ru = russian();
        showFailure(tr(ru, "The shortcut was not made"), tr(ru, e instanceof Error ? e.message : String(e)), tr(ru, "OK"));
        throw e;
      }
    },
  });
}
