import { neighbourIsPrivate } from "../../lib/stripNeighbour";
import { RefObject, useEffect, useRef } from "react";
import { useDragReorder } from "../../lib/dragManager";
import { detachTab } from "../../lib/ipcApi";
import { cursorPosition, getCurrentWindow } from "@ipc/window";
import { Columns2, Plus, X } from "lucide-react";
import { openNewTabMenu } from "../../lib/newTabMenu";
import { RAIL_EXPANDED_WIDTH_PX, setRailHover, useRailHover } from "../../lib/railHover";
import { useDragRegionArmed } from "../../lib/dragRegionReady";
import { useTabSystem } from "../../state/useTabSystem";
import { viewTabUrls } from "../Toolbar/PluginView";
import { buttonsOf } from "../Toolbar/PluginButtons";
import { PluginStartButton } from "../Toolbar/PluginPopup";
import { usePluginUi } from "../../lib/usePluginUi";
import { TabCard } from "../TabCard/TabCard";
import styles from "./CollapsedTabRail.module.css";
import { t } from "../../i18n";

const RAIL_OPEN_DELAY_MS = 350;
const RAIL_EDGE_ZONE_PX = 42;

export function CollapsedTabRail() {
  const { tabs, activeTabId, selectTab, closeTab, newTab, groups, pinnedTabIds, reorderTabs, setDraggedSource, splitView } = useTabSystem();
  const dragArmed = useDragRegionArmed();
  const pluginUi = usePluginUi();
  const viewUrls = viewTabUrls(pluginUi);
  const activeIncognito = tabs.find((tab) => tab.id === activeTabId)?.incognito ?? false;
  const footButtons = activeIncognito
    ? []
    : pluginUi.flatMap((plugin) =>
        buttonsOf(plugin)
          .filter((button) => button.placement === "tabsStart")
          .map((button) => ({ pluginId: plugin.pluginId, button })),
      );
  const shown = tabs.filter((tab) => !viewUrls.has(tab.url));
  const groupOf = new Map(groups.flatMap((g) => g.tabIds.map((id) => [id, g] as const)));

  const ids = shown.map((tab) => tab.id);
  const { containerRef, draggingId, getDragProps } = useDragReorder(ids, {
    orientation: "vertical",
    onReorder: reorderTabs,
    locked: pinnedTabIds,
    onDetach: ids.length > 1 ? (id, x, y) => void detachTab(id, x, y).catch(() => {}) : undefined,
    onContentDrag: ids.length > 1 ? (id, inContent) => setDraggedSource(inContent ? { tabId: id, fromPaneIndex: null } : null) : undefined,
  });

  const open = useRailHover();
  const openTimer = useRef(0);
  useEffect(() => () => {
    window.clearTimeout(openTimer.current);
    setRailHover(false);
  }, []);
  function arm(e: { clientX: number }) {
    if (open || e.clientX >= RAIL_EDGE_ZONE_PX) return;
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(() => setRailHover(true), RAIL_OPEN_DELAY_MS);
  }
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const appWindow = getCurrentWindow();
    const timer = window.setInterval(() => {
      void Promise.all([cursorPosition(), appWindow.innerPosition()])
        .then(([cursor, origin]) => {
          if (cancelled) return;
          const x = (cursor.x - origin.x) / window.devicePixelRatio;
          const y = (cursor.y - origin.y) / window.devicePixelRatio;
          if (x < 0 || x > RAIL_EXPANDED_WIDTH_PX + 8 || y < 0 || y > window.innerHeight) setRailHover(false);
        })
        .catch(() => {});
    }, 120);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open]);

  return (
    <div
      className={open ? `${styles.rail} ${styles.railOpen}` : styles.rail}
      onMouseEnter={arm}
      onMouseMove={(e) => (e.clientX >= RAIL_EDGE_ZONE_PX ? window.clearTimeout(openTimer.current) : arm(e))}
      onMouseLeave={() => window.clearTimeout(openTimer.current)}
    >
      <div className={styles.header} data-drag-region={dragArmed || undefined} />
      <div
        className={styles.list}
        ref={containerRef as RefObject<HTMLDivElement>}
        role="tablist"
        data-drop-target="strip"
        aria-orientation="vertical"
        aria-label={t("Open tabs")}
      >
        <button
          className={open ? `${styles.button} ${styles.newTabOpen}` : styles.button}
          onClick={(e) => void newTab(neighbourIsPrivate(e.currentTarget, "after", tabs))}
          onContextMenu={openNewTabMenu}
          title={t("New tab")}
          aria-label={t("New tab")}
        >
          <Plus size={16} strokeWidth={2.25} />
          {open && <span className={styles.label}>{t("New tab")}</span>}
        </button>
        {splitView.layout !== "1x1" && (
          <button
            className={open ? `${styles.button} ${styles.newTabOpen} ${styles.splitEnd}` : `${styles.button} ${styles.splitEnd}`}
            onClick={splitView.exitSplit}
            title={t("End split view")}
            aria-label={t("End split view")}
          >
            <Columns2 size={16} strokeWidth={2.25} />
            {open && <span className={styles.label}>{t("Split view")}</span>}
            {open && <X size={13} strokeWidth={2.5} className={styles.splitCross} />}
          </button>
        )}
        {shown.map((tab) => {
          const group = groupOf.get(tab.id);
          const classNames = [styles.button];
          if (tab.id === activeTabId) classNames.push(styles.active);
          if (pinnedTabIds.has(tab.id)) classNames.push(styles.pinned);
          if (draggingId === tab.id) classNames.push(styles.dragging);
          return (
            <div
              key={tab.renderKey ?? tab.id}
              className={classNames.join(" ")}
              style={{ boxShadow: group ? `inset 2px 0 0 0 ${group.color}` : undefined }}
              {...getDragProps(tab.id)}
            >
              <TabCard
                tab={tab}
                onSelect={() => void selectTab(tab.id)}
                onClose={() => void closeTab(tab.id)}
                rowClassName={styles.row}
                titleClassName={open ? styles.title : styles.hidden}
                closeButtonClassName={open ? styles.close : styles.hidden}
                previewDirection="right"
              />
            </div>
          );
        })}
      </div>
      {footButtons.length > 0 && (
        <div className={styles.foot}>
          {footButtons.map(({ pluginId, button }) => (
            <PluginStartButton
              key={`${pluginId}:${button.command}`}
              pluginId={pluginId}
              button={button}
              className={styles.button}
              direction="right"
            />
          ))}
        </div>
      )}
    </div>
  );
}
