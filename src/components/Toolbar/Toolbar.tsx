import { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject, useEffect, useRef } from "react";
import { emitTo } from "@ipc/event";
import { ArrowLeft, ArrowRight, Download, House, Puzzle, RotateCw, X } from "lucide-react";
import { AddressBar, AddressBarHandle } from "../AddressBar/AddressBar";
import { AdblockIndicator } from "./AdblockIndicator";
import { MediaButton } from "./MediaButton";
import { OverflowMenu } from "./OverflowMenu";
import { PictureInPictureButton } from "./PictureInPictureButton";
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
import {
  DOWNLOADS_URL,
  PLUGINS_URL,
  getNavigationHistory,
  goToHistoryEntry,
  hideOverlay,
  showOverlay,
} from "../../lib/ipcApi";
import { listen } from "../../lib/events";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { useDownloadDot } from "../../lib/downloadActivity";
import { useTabSystem } from "../../state/useTabSystem";
import styles from "./Toolbar.module.css";

import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

const NAV_HISTORY_KIND = "nav-history";
const NAV_HISTORY_MAX = 15;
const NAV_HISTORY_ROW = 28;
const NAV_HISTORY_CHROME = 16 + 13 + NAV_HISTORY_ROW;
const LONG_PRESS_MS = 450;
const STAYS_IN_NARROW: readonly ToolId[] = ["downloads", "media", "translate"];

interface ToolbarProps {
  addressInput: string;
  onAddressChange: (value: string) => void;
  onAddressEditEnd?: () => void;
  onNavigate: (value: string) => void;
  onBack: () => void;
  onForward: () => void;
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
  addressBarRef?: RefObject<AddressBarHandle | null>;
  activeTabId: string | null;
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
  addressBarRef,
  activeTabId,
  part = "full",
}: ToolbarProps) {
  const { settings, mediaTabIds, audibleTabIds, tabs } = useTabSystem();
  const incognito = tabs.some((t) => t.id === activeTabId && t.incognito);
  const downloadDot = useDownloadDot();
  const historyOpen = useOverlayOpen(NAV_HISTORY_KIND);
  const pressOpenedRef = useRef(false);
  const pressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function openHistory(direction: "back" | "forward", button: HTMLElement): Promise<boolean> {
    if (!activeTabId) return false;
    if (historyOpen) {
      void hideOverlay();
      return false;
    }
    let history;
    try {
      history = await getNavigationHistory(activeTabId);
    } catch {
      return false;
    }
    const all = history.entries.map((e) => ({ id: e.id, url: e.url, title: e.title }));
    const entries = (direction === "back" ? all.slice(0, history.currentIndex).reverse() : all.slice(history.currentIndex + 1))
      .filter((e) => !e.url.startsWith("data:"))
      .slice(0, NAV_HISTORY_MAX);
    if (entries.length === 0) return false;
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
    return true;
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
      void openHistory(direction, button).then((shown) => {
        if (!shown) pressOpenedRef.current = false;
      });
    }, LONG_PRESS_MS);
  }

  useEffect(() => () => {
    if (pressTimerRef.current) clearTimeout(pressTimerRef.current);
  }, []);

  useEffect(() => {
    if (part === "actions") return;
    const unlisten = listen<{ tabId: string; entryId: number }>("nav-history-go", (e) => {
      void goToHistoryEntry(e.payload.tabId, e.payload.entryId).catch(() => {});
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [part]);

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

  const downloadsButton = (
    <button
      className={styles.navButton}
      title={downloadDot === "busy" ? t("Downloads (in progress)") : downloadDot === "error" ? t("Downloads (a download failed)") : t("Downloads")}
      onClick={() => void emitTo(windowLabel(), "open-new-tab", { url: DOWNLOADS_URL })}
    >
      <span className={styles.buttonIcon}>
        <Download size={15} strokeWidth={2.25} />
        {downloadDot !== "none" && <span className={`${styles.activityDot} ${downloadDot === "busy" ? styles.activityBusy : ""} ${downloadDot === "error" ? styles.activityError : ""}`} />}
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
      <div className={part === "actions" ? styles.sideRow : styles.inline}>
        <AdblockIndicator count={blockedCount} tabId={activeTabId} />
      </div>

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
        active={shelfItems.includes("media") && audibleTabIds.size > 0}
      />

      <OverflowMenu />

      <ThemeSwitcher />

      {!incognito && (
        <div className={part === "actions" ? styles.sideCell : styles.inline}>
          <ProfileSwitcher />
        </div>
      )}
    </>
  );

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
