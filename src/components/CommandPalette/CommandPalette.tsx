import { useEffect, useMemo, useRef, useState } from "react";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import {
  Clock,
  CopyPlus,
  Download,
  X as CloseIcon,
  History as HistoryIcon,
  Keyboard,
  LayoutGrid,
  Plus,
  Puzzle,
  Settings,
  Star,
  VenetianMask, RotateCcw,
} from "lucide-react";
import { useBookmarks } from "../../lib/bookmarks";
import { useTabSystem } from "../../state/useTabSystem";
import {
  BOOKMARKS_URL,
  DOWNLOADS_URL,
  getHistory,
  HistoryEntry,
  HISTORY_URL,
  listRecentlyClosed,
  TabInfo,
  PLUGINS_URL,
  SETTINGS_URL,
  isBookmarklet,
  runBookmarklet,
  runPluginCommand,
} from "../../lib/tauriApi";
import { localizedTitle, usePluginUi } from "../../lib/usePluginUi";
import { filterPaletteItems } from "../../lib/paletteFilter";
import { fuzzyFilter } from "../../lib/fuzzy";
import { ModalShell } from "../Modal/ModalShell";
import { MODAL_LAYER } from "../Modal/modalLayers";
import styles from "./CommandPalette.module.css";
import { t, tabTitle } from "../../i18n";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onOpenShortcuts: () => void;
  onToggleSplit: () => void;
  /** Ctrl+Shift+A: only the open tabs, matched fuzzily on title and
   * address. The full palette stays one keystroke away (Ctrl+K). */
  tabsOnly?: boolean;
}

interface PaletteItem {
  id: string;
  icon: typeof Plus;
  label: string;
  sublabel?: string;
  /** Set on tab rows, which the tab search matches against as well. */
  url?: string;
  run: () => void;
}

/** An address as it is shown under a tab's title: no scheme, no "www.". */
function shortAddress(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\/(www\.)?/i, "");
}

export function CommandPalette({
  open,
  onClose,
  onOpenShortcuts,
  onToggleSplit,
  tabsOnly = false,
}: CommandPaletteProps) {
  const {
    tabs,
    activeTabId,
    selectTab,
    newTab,
    newIncognitoTab,
    openNewTab,
    closeTab,
    duplicateTab,
    pinnedTabIds,
  } = useTabSystem();
  const bookmarks = useBookmarks();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [closed, setClosed] = useState<TabInfo[]>([]);
  const pluginUi = usePluginUi();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Opening is a fresh start: whatever was typed last time is not what this
  // one is for. Cleared as the render notices the palette opening, so the old
  // query is never on screen even for a frame.
  useResetOnChange(open, () => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
  });

  useEffect(() => {
    if (!open) return;
    void getHistory(undefined, 30).then(setHistory);
    void listRecentlyClosed().then(setClosed).catch(() => setClosed([]));
    // Focus after the portal has actually mounted.
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const tabItems: PaletteItem[] = tabs.map((tab) => ({
      id: `tab-${tab.id}`,
      icon: Clock,
      label: tabTitle(tab) || tab.url,
      // The tab search has to tell two tabs with the same title apart, and
      // the address is what does that; the full palette keeps its label.
      sublabel: tabsOnly ? shortAddress(tab.url) : t("Switch to tab"),
      url: tab.url,
      run: () => {
        void selectTab(tab.id);
        onClose();
      },
    }));
    if (tabsOnly) return tabItems;

    const bookmarkItems: PaletteItem[] = bookmarks.map((b) => ({
      id: `bm-${b.id}`,
      icon: Star,
      label: b.title || b.url,
      sublabel: t("Bookmark"),
      run: () => {
        // A bookmarklet runs in the page in front of the person, as it does
        // from the bookmarks bar. Opened as an address it went nowhere:
        // `javascript:` is not something a tab may be navigated to.
        if (isBookmarklet(b.url)) {
          if (activeTabId) void runBookmarklet(activeTabId, b.id);
        } else {
          void openNewTab(b.url);
        }
        onClose();
      },
    }));

    // Tabs closed this session, most recent first.
    //
    // `list_recently_closed` and its binding have existed all along with
    // nothing calling them: the only way back to a closed tab was Ctrl+Shift+T,
    // one at a time, in strict order — no use at all for the tab from twenty
    // closes ago, which is exactly the one worth looking for by name. Listed
    // above history because a tab closed a minute ago is a stronger match for
    // "where did that go" than a page visited last week.
    const closedItems: PaletteItem[] = closed.map((entry, i) => ({
      id: `rc-${i}-${entry.url}`,
      icon: RotateCcw,
      label: entry.title || entry.url,
      sublabel: t("Recently closed"),
      run: () => {
        void openNewTab(entry.url);
        onClose();
      },
    }));

    const historyItems: PaletteItem[] = history.map((h, i) => ({
      id: `h-${i}-${h.url}`,
      icon: HistoryIcon,
      label: h.title || h.url,
      sublabel: t("History"),
      run: () => {
        void openNewTab(h.url);
        onClose();
      },
    }));


    const commandItems: PaletteItem[] = [
      { id: "cmd-new-tab", icon: Plus, label: t("New tab"), run: () => { void newTab(); onClose(); } },
      {
        id: "cmd-new-incognito",
        icon: VenetianMask,
        label: t("New incognito tab"),
        run: () => { void newIncognitoTab(); onClose(); },
      },
      {
        id: "cmd-duplicate-tab",
        icon: CopyPlus,
        label: t("Duplicate tab"),
        run: () => { if (activeTabId) void duplicateTab(activeTabId); onClose(); },
      },
      {
        id: "cmd-close-tab",
        icon: CloseIcon,
        label: t("Close tab"),
        run: () => { if (activeTabId) void closeTab(activeTabId); onClose(); },
      },
      {
        id: "cmd-settings",
        icon: Settings,
        label: t("Open Settings"),
        run: () => { void openNewTab(SETTINGS_URL); onClose(); },
      },
      {
        id: "cmd-shortcuts",
        icon: Keyboard,
        label: t("Open Keyboard Shortcuts"),
        run: () => { onOpenShortcuts(); onClose(); },
      },
      {
        id: "cmd-plugins",
        icon: Puzzle,
        label: t("Open Extensions"),
        run: () => { void openNewTab(PLUGINS_URL); onClose(); },
      },
      {
        id: "cmd-bookmarks",
        icon: Star,
        label: t("Open Bookmarks"),
        run: () => { void openNewTab(BOOKMARKS_URL); onClose(); },
      },
      {
        id: "cmd-history",
        icon: HistoryIcon,
        label: t("Open History"),
        run: () => { void openNewTab(HISTORY_URL); onClose(); },
      },
      {
        id: "cmd-downloads",
        icon: Download,
        label: t("Open Downloads"),
        run: () => { void openNewTab(DOWNLOADS_URL); onClose(); },
      },
      {
        id: "cmd-split",
        icon: LayoutGrid,
        label: t("Toggle split view"),
        run: () => { onToggleSplit(); onClose(); },
      },
    ];

    // From a private tab the palette offers the open tabs and the plain
    // commands, and nothing from the ordinary session: no bookmarks, history,
    // recently closed tabs, and no shortcuts into their pages.
    const privateTab = tabs.some((t) => t.id === activeTabId && t.incognito);
    if (privateTab) {
      const personalCommands = new Set(["cmd-bookmarks", "cmd-history"]);
      return [...commandItems.filter((c) => !personalCommands.has(c.id)), ...tabItems];
    }

    // What plugins add. A command that takes text shows what has been typed
    // (“research”), which is also what lets it match the query it was given.
    const typed = query.trim();
    const pluginItems: PaletteItem[] = pluginUi.flatMap((plugin) => [
      ...plugin.commands.map((command) => {
        const title = localizedTitle(command.title, command.titles);
        return {
          id: `plugin-${plugin.pluginId}-${command.id}`,
          icon: Puzzle,
          label: command.takesText && typed ? `${title} “${typed}”` : title,
          sublabel: plugin.pluginName,
          run: () => {
            void runPluginCommand(
              plugin.pluginId,
              command.id,
              command.takesText ? typed : undefined,
            ).catch(() => {});
            onClose();
          },
        };
      }),
      ...plugin.paletteItems.map((row) => ({
        id: `plugin-${plugin.pluginId}-row-${row.id}`,
        icon: Puzzle,
        label: row.label,
        sublabel: row.sublabel || plugin.pluginName,
        run: () => {
          void runPluginCommand(plugin.pluginId, row.id).catch(() => {});
          onClose();
        },
      })),
    ]);

    // "New tab" first: the empty palette's top row is what a reflexive
    // Ctrl+K, Enter runs.
    return [
      ...commandItems,
      ...pluginItems,
      ...tabItems,
      ...closedItems,
      ...bookmarkItems,
      ...historyItems,
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs, activeTabId, pinnedTabIds, bookmarks, history, closed, query, tabsOnly, pluginUi]);

  const filtered = useMemo(
    () =>
      tabsOnly
        ? fuzzyFilter(items, query, (item) => ({ title: item.label, url: item.url ?? "" })).slice(0, 100)
        : filterPaletteItems(items, query),
    [items, query, tabsOnly],
  );

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      filtered[activeIndex]?.run();
    } else if (e.key === "Escape") {
      onClose();
    }
  }

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      label={tabsOnly ? t("Search tabs") : t("Command palette")}
      layer={MODAL_LAYER.commandPalette}
      className={styles.panel}
    >
      <input
          ref={inputRef}
          className={styles.input}
          placeholder={tabsOnly ? t("Search open tabs by title or address…") : t("Search tabs, bookmarks, history, commands…")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
        />
        <div className={styles.list}>
          {filtered.length === 0 && <div className={styles.empty}>{t("No results")}</div>}
          {filtered.map((item, i) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={i === activeIndex ? `${styles.item} ${styles.itemActive}` : styles.item}
                onMouseEnter={() => setActiveIndex(i)}
                onClick={() => item.run()}
              >
                <Icon size={14} strokeWidth={2.25} className={styles.itemIcon} />
                <span className={styles.itemLabel}>{item.label}</span>
                {item.sublabel && <span className={styles.itemSublabel}>{item.sublabel}</span>}
              </button>
            );
          })}
      </div>
    </ModalShell>
  );
}
