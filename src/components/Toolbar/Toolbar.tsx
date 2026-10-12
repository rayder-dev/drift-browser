import { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject, useEffect, useRef } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { ArrowLeft, ArrowRight, Download, House, Puzzle, RotateCw, X } from "lucide-react";
import { AddressBar, AddressBarHandle } from "../AddressBar/AddressBar";
import { AdblockIndicator } from "./AdblockIndicator";
import { MediaButton } from "./MediaButton";
import { OverflowMenu } from "./OverflowMenu";
import { PictureInPictureButton } from "./PictureInPictureButton";
import { SplitViewButton } from "./SplitViewButton";
import { TranslateButton } from "./TranslateButton";
import { PluginButton, PluginButtonIcon, buttonsOf } from "./PluginButtons";import { usePluginUi } from "../../lib/usePluginUi";
import { ToolShelf } from "./ToolShelf";
import {
  AnyToolId,
  TOOL_IDS,
  ToolId,
  beginToolDrag,
  pluginToolId,
  usePinnedTools,
  useShelvedPluginTools,
  useToolDrag,
} from "../../lib/toolbarShelf";
import { ThemeSwitcher } from "../ThemeSwitcher/ThemeSwitcher";
import { ProfileSwitcher } from "../ProfileSwitcher/ProfileSwitcher";
import { GridLayout } from "../../lib/splitView";
import {
  DOWNLOADS_URL,
  PLUGINS_URL,
  getNavigationHistory,
  goToHistoryEntry,
  hideOverlay,
  showOverlay,
} from "../../lib/tauriApi";
import { listen } from "../../lib/events";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { useDownloadActivity } from "../../lib/downloadActivity";
import { useTabSystem } from "../../state/useTabSystem";
import styles from "./Toolbar.module.css";

import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

const NAV_HISTORY_KIND = "nav-history";
/** Chrome shows about this many; past it the list stops being quicker
 * than the History page. */
const NAV_HISTORY_MAX = 15;
const NAV_HISTORY_ROW = 28;
/** Padding, the divider and the "Show full history" row. */
const NAV_HISTORY_CHROME = 16 + 13 + NAV_HISTORY_ROW;
const LONG_PRESS_MS = 450;
/** Tools that keep their place when the window is narrow; the others step
 * aside for the address bar. */
const STAYS_IN_NARROW: readonly ToolId[] = ["downloads", "media", "translate"];

interface ToolbarProps {
  addressInput: string;
  onAddressChange: (value: string) => void;
  /** The address box lost focus — see `useNavigation`'s `endAddressEdit`. */
  onAddressEditEnd?: () => void;
  onNavigate: (value: string) => void;
  onBack: () => void;
  onForward: () => void;
  /** Whether the active tab has a page behind / ahead of it. */
  canGoBack?: boolean;
  canGoForward?: boolean;
  onReload: () => void;
  onStop: () => void;
  onHome: () => void;
  isLoading: boolean;
  zoom: number;
  onZoomReset: () => void;
  blockedCount: number;
  currentUrl?: string;
  currentTitle?: string;
  gridLayout: GridLayout;
  /** Lets App's Ctrl+L / Ctrl+D shortcuts drive the address bar — see
   * `AddressBarHandle`. */
  addressBarRef?: RefObject<AddressBarHandle | null>;
  activeTabId: string | null;
  /** "full" is the horizontal layout's one row. The vertical layout renders
   * the navigation buttons + address bar ("nav") and the remaining buttons
   * ("actions") as two separate instances inside the sidebar. */
  part?: "full" | "nav" | "actions";
}

export function Toolbar({
  addressInput,
  onAddressChange,
  onAddressEditEnd,
  onNavigate,
  onBack,
  onForward,
  canGoBack = true,
  canGoForward = true,
  onReload,
  onStop,
  onHome,
  isLoading,
  zoom,
  onZoomReset,
  blockedCount,
  currentUrl,
  currentTitle,
  gridLayout,
  addressBarRef,
  activeTabId,
  part = "full",
}: ToolbarProps) {
  const { settings, mediaTabIds, audibleTabIds, tabs } = useTabSystem();
  // Private tab in front: the profile belongs to the ordinary session and is
  // left out.
  const incognito = tabs.some((t) => t.id === activeTabId && t.incognito);
  const downloadActive = useDownloadActivity();
  // Streams the page has loaded that could be downloaded; the video tool's dot.
  const historyOpen = useOverlayOpen(NAV_HISTORY_KIND);
  // Set when a long press opened the list, so the click that ends the same
  // press does not also go back a page.
  const pressOpenedRef = useRef(false);
  const pressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** The pages behind (or ahead of) the active tab, in a list under the
   * button: right-click or hold Back / Forward, as in every browser. */
  async function openHistory(direction: "back" | "forward", button: HTMLElement) {
    if (!activeTabId) return;
    if (historyOpen) {
      void hideOverlay();
      return;
    }
    let history;
    try {
      history = await getNavigationHistory(activeTabId);
    } catch {
      return;
    }
    const all = history.entries.map((e) => ({ id: e.id, url: e.url, title: e.title }));
    const entries = (direction === "back" ? all.slice(0, history.currentIndex).reverse() : all.slice(history.currentIndex + 1))
      // An error page put in by the browser itself (error_page.rs) is not
      // a page anyone went to.
      .filter((e) => !e.url.startsWith("data:"))
      .slice(0, NAV_HISTORY_MAX);
    if (entries.length === 0) return;
    const rect = button.getBoundingClientRect();
    void showOverlay(
      NAV_HISTORY_KIND,
      {
        left: rect.left,
        top: rect.bottom + OVERLAY_GAP_PX,
        width: 300,
        height: entries.length * NAV_HISTORY_ROW + NAV_HISTORY_CHROME,
      },
      { tabId: activeTabId, entries },
    );
  }

  function cancelPress() {
    if (pressTimerRef.current) clearTimeout(pressTimerRef.current);
    pressTimerRef.current = null;
  }

  function clickNav(go: () => void) {
    if (pressOpenedRef.current) {
      pressOpenedRef.current = false;
      return;
    }
    go();
  }

  function contextNav(e: ReactMouseEvent<HTMLButtonElement>, direction: "back" | "forward") {
    e.preventDefault();
    cancelPress();
    void openHistory(direction, e.currentTarget);
  }

  function pressNav(e: ReactPointerEvent<HTMLButtonElement>, direction: "back" | "forward") {
    if (e.button !== 0) return;
    pressOpenedRef.current = false;
    const button = e.currentTarget;
    cancelPress();
    pressTimerRef.current = setTimeout(() => {
      pressTimerRef.current = null;
      pressOpenedRef.current = true;
      void openHistory(direction, button);
    }, LONG_PRESS_MS);
  }

  useEffect(() => () => {
    if (pressTimerRef.current) clearTimeout(pressTimerRef.current);
  }, []);

  // A pick from the list (NavHistoryPanel), sent back here because the
  // panel runs in the overlay webview.
  useEffect(() => {
    // The sidebar's "actions" instance has no Back/Forward buttons; a second
    // listener there would make every pick navigate twice.
    if (part === "actions") return;
    const unlisten = listen<{ tabId: string; entryId: number }>("nav-history-go", (e) => {
      void goToHistoryEntry(e.payload.tabId, e.payload.entryId).catch(() => {});
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [part]);

  // Closed by a click anywhere else in the chrome, as the other menus are.
  useEffect(() => {
    if (!historyOpen) return;
    const close = () => void hideOverlay();
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [historyOpen]);

  const pluginUi = usePluginUi();

  const navGroup = (
    <div className={styles.navGroup}>
        <button
          className={styles.navButton}
          onClick={() => clickNav(onBack)}
          onContextMenu={(e) => contextNav(e, "back")}
          onPointerDown={(e) => pressNav(e, "back")}
          onPointerUp={cancelPress}
          onPointerLeave={cancelPress}
          title={t("Back – right-click or hold to see history")}
          disabled={!canGoBack}
        >
          <ArrowLeft size={15} strokeWidth={2.25} />
        </button>
        <button
          className={styles.navButton}
          onClick={() => clickNav(onForward)}
          onContextMenu={(e) => contextNav(e, "forward")}
          onPointerDown={(e) => pressNav(e, "forward")}
          onPointerUp={cancelPress}
          onPointerLeave={cancelPress}
          title={t("Forward – right-click or hold to see history")}
          disabled={!canGoForward}
        >
          <ArrowRight size={15} strokeWidth={2.25} />
        </button>
        {isLoading ? (
          <button className={styles.navButton} onClick={onStop} title={t("Stop")}>
            <X size={15} strokeWidth={2.25} />
          </button>
        ) : (
          <button className={styles.navButton} onClick={onReload} title={t("Reload")}>
            <RotateCw size={15} strokeWidth={2.25} />
          </button>
        )}
        {/* `Settings::show_home_button` — plenty of people navigate only
            from tabs and the address bar and never want this. */}
        {settings.showHomeButton && (
          <button className={styles.navButton} onClick={onHome} title={t("Home")}>
            <House size={15} strokeWidth={2.25} />
          </button>
        )}
    </div>
  );

  const address = (
    <AddressBar
      value={addressInput}
      onChange={onAddressChange}
      onEditEnd={onAddressEditEnd}
      onSubmit={onNavigate}
      currentUrl={currentUrl}
      currentTitle={currentTitle}
      handleRef={addressBarRef}
      tall={part === "nav"}
    />
  );

  // The movable tools (see lib/toolbarShelf.ts): on the horizontal toolbar they
  // live behind a chevron unless the person has dragged them out. The
  // sidebar's compact strip has no room for a panel and keeps them all in view.

  // Downloads was reachable only through the "More" menu — the button also
  // carries the in-progress dot, which is the part that matters while
  // something is actually downloading.
  const downloadsButton = (
    <button
      className={styles.navButton}
      title={downloadActive ? t("Downloads (in progress)") : t("Downloads")}
      onClick={() => void emitTo(windowLabel(), "open-new-tab", { url: DOWNLOADS_URL })}
    >
      <span className={styles.buttonIcon}>
        <Download size={15} strokeWidth={2.25} />
        {downloadActive && <span className={styles.activityDot} />}
      </span>
    </button>
  );
  const extensionsButton = (
    <button
      className={styles.navButton}
      title={t("Extensions")}
      onClick={() => void emitTo(windowLabel(), "open-new-tab", { url: PLUGINS_URL })}
    >
      <Puzzle size={15} strokeWidth={2.25} />
    </button>
  );
  const pinnedTools = usePinnedTools();
  const toolDrag = useToolDrag();
  const toolAvailable = (id: ToolId) =>
    id === "media"
      ? mediaTabIds.size > 0
      : id === "downloads"
        ? settings.showDownloadsButton
        : true;
  const available = TOOL_IDS.filter(toolAvailable);
  const pinnedAvailable = available.filter((id) => pinnedTools.includes(id));
  // Buttons plugins put on the toolbar move like the tools above. Not offered
  // from a private tab: what a plugin is given, it may write to disk.
  const shelvedPluginTools = useShelvedPluginTools();
  const pluginTools = incognito
    ? []
    : pluginUi.flatMap((plugin) =>
        buttonsOf(plugin)
          .filter((button) => button.placement === "toolbar" && !button.hidden)
          .map((button) => ({ id: pluginToolId(plugin.pluginId, button.command), pluginId: plugin.pluginId, button })),
      );
  const pluginToolById = new Map(pluginTools.map((tool) => [tool.id as string, tool]));
  const pinnedPluginTools = pluginTools.filter((tool) => !shelvedPluginTools.includes(tool.id));
  const shelfItems: AnyToolId[] = [
    ...available.filter((id) => !pinnedTools.includes(id)),
    ...pluginTools.filter((tool) => shelvedPluginTools.includes(tool.id)).map((tool) => tool.id),
  ];
  const renderTool = (id: AnyToolId) => {
    const pluginTool = pluginToolById.get(id);
    if (pluginTool) return <PluginButton pluginId={pluginTool.pluginId} button={pluginTool.button} />;
    switch (id) {
      case "downloads":
        return downloadsButton;
      case "extensions":
        return extensionsButton;
      case "translate":
        return <TranslateButton activeTabId={activeTabId} currentUrl={currentUrl} />;
      case "split":
        return <SplitViewButton layout={gridLayout} />;
      case "pip":
        return <PictureInPictureButton activeTabId={activeTabId} />;
      case "media":
        return <MediaButton mediaTabCount={mediaTabIds.size} audibleTabCount={audibleTabIds.size} />;
    }
  };

  const actions = (
    <>
      {Math.abs(zoom - 1) > 0.001 && (
        <button
          className={styles.navButton}
          onClick={onZoomReset}
          title={t("Reset zoom")}
          style={{ width: "auto", padding: "0 8px", fontSize: 12 }}
        >
          {Math.round(zoom * 100)}%
        </button>
      )}
      {/* In the sidebar's grid the counter gets a row of its own, so a growing
          number never pushes the buttons around it onto another line. */}
      <div className={part === "actions" ? styles.sideRow : styles.inline}>
        <AdblockIndicator count={blockedCount} tabId={activeTabId} />
      </div>

      {/* The tools kept on the toolbar by the person; the rest are behind the
          chevron. Shortcuts, not the only way to these actions — in a narrow
          window most of them step aside so the address bar keeps room to show
          an address (see `.optional` in Toolbar.module.css). The sidebar's
          strip is not squeezed by an address bar, so it keeps them all. */}
      {pinnedAvailable.map((id) => (
        <span
          key={id}
          className={part === "actions" || STAYS_IN_NARROW.includes(id) ? styles.inline : styles.optional}
        >
          <span className={styles.toolWrap} onPointerDown={(e) => beginToolDrag(e, id, "toolbar")}>
            {renderTool(id)}
          </span>
        </span>
      ))}
      {pinnedPluginTools.map((tool) => (
        <span key={tool.id} className={styles.inline}>
          <span className={styles.toolWrap} onPointerDown={(e) => beginToolDrag(e, tool.id, "toolbar")}>
            {renderTool(tool.id)}
          </span>
        </span>
      ))}
      <ToolShelf
        items={shelfItems}
        renderTool={renderTool}
        renderPluginGlyph={(id) => {
          const tool = pluginToolById.get(id);
          return tool ? <PluginButtonIcon pluginId={tool.pluginId} icon={tool.button.icon} /> : null;
        }}
        direction={part === "actions" ? "right" : "down"}
        active={
          (shelfItems.includes("media") && audibleTabIds.size > 0) ||
          (shelfItems.includes("split") && gridLayout !== "1x1")
        }
      />

      <OverflowMenu />

      <div className={part === "actions" ? styles.sideRowWide : styles.inline}>
        <ThemeSwitcher />
      </div>

      {!incognito && (
        <div className={part === "actions" ? styles.sideCell : styles.inline}>
          <ProfileSwitcher />
        </div>
      )}
    </>
  );

  // Vertical-tab mode: the sidebar hosts the toolbar in two pieces, the
  // navigation buttons with the address bar under them at the top, and every
  // other button in a compact strip at the bottom.
  if (part === "nav") {
    return (
      <div className={styles.sideNav}>
        {navGroup}
        {address}
      </div>
    );
  }
  if (part === "actions") {
    return (
      <div
        className={styles.sideActions}
        data-tool-zone="toolbar"
        data-tool-drop={(toolDrag?.from === "shelf" && toolDrag.zone === "toolbar") || undefined}
      >
        {actions}
      </div>
    );
  }

  return (
    <div
      className={styles.toolbar}
      data-tool-zone="toolbar"
      data-tool-drop={(toolDrag?.from === "shelf" && toolDrag.zone === "toolbar") || undefined}
    >
      {navGroup}
      {address}
      {actions}
    </div>
  );
}
