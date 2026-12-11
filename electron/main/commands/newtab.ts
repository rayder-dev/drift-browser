import type { BrowserEngine } from "../engine/BrowserEngine";
import type { HistoryStore } from "../history/storage";
import { record, str } from "../ipc/validate";
import { isNavigable } from "../lib/urlPolicy";
import type { NewTabShortcutsStore } from "../newtab/storage";

export function registerNewTabCommands(engine: BrowserEngine, shortcuts: NewTabShortcutsStore, history: HistoryStore): void {
  const everywhere = ["chrome", "overlay", "internal"] as const;

  engine.commands.register("get_new_tab_shortcuts", {
    allow: everywhere,
    validate: (raw) => {
      const limit = record(raw).limit;
      if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0) throw new Error("expected a limit");
      return { limit: Math.min(200, Math.floor(limit)) };
    },
    handler: (a) => {
      const hidden = shortcuts.hidden();
      const seen = new Set<string>();
      const sites: { url: string; label: string; pinned: boolean }[] = [];
      for (const p of shortcuts.pinned()) {
        if (sites.length >= a.limit) break;
        if (seen.has(p.url)) continue;
        seen.add(p.url);
        sites.push({ url: p.url, label: p.label, pinned: true });
      }
      if (sites.length < a.limit) {
        for (const site of history.topSites(a.limit + hidden.size + seen.size)) {
          if (sites.length >= a.limit) break;
          if (hidden.has(site.url) || seen.has(site.url)) continue;
          seen.add(site.url);
          sites.push({ url: site.url, label: site.label, pinned: false });
        }
      }
      return sites;
    },
  });

  engine.commands.register("add_new_tab_shortcut", {
    allow: everywhere,
    validate: (raw) => ({ url: str(record(raw).url, 8192), label: str(record(raw).label, 200) }),
    handler: (a) => {
      if (!isNavigable(a.url)) throw new Error(`refusing to navigate to unsupported URL: ${a.url}`);
      shortcuts.pin(a.url, a.label);
    },
  });

  engine.commands.register("remove_new_tab_shortcut", {
    allow: everywhere,
    validate: (raw) => ({ url: str(record(raw).url, 8192) }),
    handler: (a) => shortcuts.remove(a.url),
  });
}
