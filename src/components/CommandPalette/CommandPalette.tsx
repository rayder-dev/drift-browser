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
} from "../../lib/ipcApi";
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
  tabsOnly?: boolean;
}

interface PaletteItem {
  id: string;
  icon: typeof Plus;
  label: string;
  sublabel?: string;
  url?: string;
  run: () => void;
}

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

  useResetOnChange(open, () => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
  });

  const privateTab = tabs.some((tab) => tab.id === activeTabId && tab.incognito);
  useEffect(() => {
    if (!open) return;
    void (privateTab ? Promise.resolve([]) : getHistory(undefined, 30)).then(setHistory).catch(() => undefined);
    void listRecentlyClosed().then(setClosed).catch(() => setClosed([]));
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [open, privateTab]);

  const items = useMemo<PaletteItem[]>(() => {
    const tabItems: PaletteItem[] = tabs.map((tab) => ({
      id: `tab-${tab.id}`,
      icon: Clock,
      label: tabTitle(tab) || tab.url,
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
        if (isBookmarklet(b.url)) {
          if (activeTabId) void runBookmarklet(activeTabId, b.id);
        } else {
          void openNewTab(b.url);
        }
        onClose();
      },
    }));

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

    const privateTab = tabs.some((t) => t.id === activeTabId && t.incognito);
    if (privateTab) {
      const personalCommands = new Set(["cmd-bookmarks", "cmd-history"]);
      return [...commandItems.filter((c) => !personalCommands.has(c.id)), ...tabItems];
    }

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
