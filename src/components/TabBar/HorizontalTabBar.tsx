import { ReactNode, RefObject, useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Plus } from "lucide-react";
import { openNewTabMenu } from "../../lib/newTabMenu";
import { useDragReorder } from "../../lib/dragManager";
import { detachTab } from "../../lib/ipcApi";
import { saveTabAsBookmark } from "../../lib/bookmarkDrop";
import { useTabSystem } from "../../state/useTabSystem";
import { SPLIT_GROUP_ID } from "../../state/TabSystemContext";
import { GroupHeader } from "./GroupHeader";
import { buttonsOf } from "../Toolbar/PluginButtons";
import { PluginStartButton } from "../Toolbar/PluginPopup";
import { viewTabUrls } from "../Toolbar/PluginView";
import { usePluginUi } from "../../lib/usePluginUi";
import { TabCard } from "../TabCard/TabCard";
import { SPRING, TWEEN, usePrefersReducedMotion, withReducedMotion } from "../../lib/animations";
import styles from "./TabBar.module.css";
import { t } from "../../i18n";

import { effectiveMinTabWidth } from "../../lib/tabLayout";

export function HorizontalTabBar() {
  const {
    tabs,
    activeTabId,
    selectTab,
    closeTab,
    newTab,
    reorderTabs,
    setDraggedSource,
    groups,
    toggleGroupCollapsed,
    renameGroup,
    pinnedTabIds,
    settings,
    splitView,
  } = useTabSystem();
  const reducedMotion = usePrefersReducedMotion();

  const pluginUi = usePluginUi();
  const viewUrls = viewTabUrls(pluginUi);
  const shownTabs = tabs.filter((tab) => !viewUrls.has(tab.url));

  const ids = shownTabs.map((t) => t.id);
  const { containerRef, draggingId, getDragProps } = useDragReorder(ids, {
    orientation: "horizontal",
    onReorder: reorderTabs,
    locked: pinnedTabIds,
    onBookmarkDrop: (id, folderId) => saveTabAsBookmark(shownTabs.find((t) => t.id === id), folderId),
    onDetach: ids.length > 1 ? (id, x, y) => void detachTab(id, x, y).catch(() => {}) : undefined,
    onContentDrag: ids.length > 1 ? (id, inContent) => setDraggedSource(inContent ? { tabId: id, fromPaneIndex: null } : null) : undefined,
  });

  useEffect(() => {
    const strip = containerRef.current;
    if (!strip) return;
    function handleWheel(e: WheelEvent) {
      if (!strip || strip.scrollWidth <= strip.clientWidth) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (delta === 0) return;
      e.preventDefault();
      strip.scrollLeft += delta;
    }
    strip.addEventListener("wheel", handleWheel, { passive: false });
    return () => strip.removeEventListener("wheel", handleWheel);
  }, [containerRef]);

  useEffect(() => {
    const strip = containerRef.current;
    if (!strip || !activeTabId) return;
    const frame = requestAnimationFrame(() => {
      const row = strip.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
      const tab = row?.closest<HTMLElement>(`.${styles.tab}`) ?? row;
      if (!tab) return;
      const rightInset = strip.querySelector<HTMLElement>("[data-strip-end]")?.offsetWidth ?? 0;
      const leftInset = strip.querySelector<HTMLElement>("[data-strip-start]")?.offsetWidth ?? 0;
      const start = tab.offsetLeft - leftInset - 8;
      const end = tab.offsetLeft + tab.offsetWidth + rightInset + 8;
      if (start < strip.scrollLeft) strip.scrollTo({ left: start, behavior: "smooth" });
      else if (end > strip.scrollLeft + strip.clientWidth) {
        strip.scrollTo({ left: end - strip.clientWidth, behavior: "smooth" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTabId, tabs.length, containerRef]);

  const activeIncognito = tabs.find((tab) => tab.id === activeTabId)?.incognito ?? false;
  const stripStartButtons = pluginUi.flatMap((plugin) =>
    buttonsOf(plugin)
      .filter((button) => button.placement === "tabsStart")
      .map((button) => ({ pluginId: plugin.pluginId, button })),
  );

  const startButtons =
    !activeIncognito && stripStartButtons.length > 0 ? (
      <span className={styles.stripStart} data-strip-start>
        {stripStartButtons.map(({ pluginId, button }) => (
          <PluginStartButton
            key={`${pluginId}:${button.command}`}
            pluginId={pluginId}
            button={button}
            className={styles.stripStartButton}
          />
        ))}
      </span>
    ) : null;

  const groupByTabId = new Map(groups.flatMap((g) => g.tabIds.map((id) => [id, g] as const)));
  const renderedGroupIds = new Set<string>();
  const items: ReactNode[] = [];

  const pinnedItems: ReactNode[] = [];

  for (const tab of shownTabs) {
    const group = groupByTabId.get(tab.id);
    const isPinned = pinnedTabIds.has(tab.id);

    if (group && !renderedGroupIds.has(group.id) && !isPinned) {
      renderedGroupIds.add(group.id);
      items.push(
        <GroupHeader
          key={`group-${group.id}`}
          group={group}
          className={styles.groupHeader}
          dotClassName={styles.groupDot}
          onToggle={() => toggleGroupCollapsed(group.id)}
          onRename={(name) => renameGroup(group.id, name)}
          onRemove={group.id === SPLIT_GROUP_ID ? splitView.exitSplit : undefined}
        />,
      );
    }

    if (group?.collapsed && !isPinned) continue;

    const isActive = tab.id === activeTabId;
    const isDragging = draggingId === tab.id;
    const classNames = [styles.tab];
    if (isActive) classNames.push(styles.tabActive);
    if (isPinned) classNames.push(styles.tabPinned);
    if (isDragging) classNames.push(styles.tabDragging);

    (isPinned ? pinnedItems : items).push(
      <motion.div
        key={tab.renderKey ?? tab.id}
        layout="position"
        initial={{ opacity: 0, scale: 0.9, y: -6 }}
        animate={{ opacity: 1, scale: isDragging ? 1.04 : isActive ? 1.02 : 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.9, y: -4 }}
        transition={{
          layout: withReducedMotion(SPRING.snappy, reducedMotion),
          default: withReducedMotion(TWEEN.base, reducedMotion),
        }}
        className={classNames.join(" ")}
        style={{ ["--group-ring" as string]: group ? `${group.color}55` : "transparent" }}
        {...getDragProps(tab.id)}
      >
        <TabCard
          tab={tab}
          onSelect={() => void selectTab(tab.id)}
          onClose={() => void closeTab(tab.id)}
          rowClassName={styles.tabRow}
          titleClassName={styles.tabTitle}
          closeButtonClassName={styles.closeButton}
          previewDirection="down"
        />
      </motion.div>,
    );
  }

  return (
    <div
      className={styles.tabBar}
      ref={containerRef as RefObject<HTMLDivElement>}
      role="tablist"
      data-drop-target="strip"
      aria-label={t("Open tabs")}
      data-close-button={settings.tabCloseButton}
      data-tab-shape={settings.tabShape}
      style={{ ["--min-tab-width" as string]: `${effectiveMinTabWidth(settings.minTabWidth)}px` }}
    >
      {pinnedItems.length > 0 ? (
        <div className={styles.stickyStart}>
          {startButtons}
          <div className={styles.pinnedStick}>
            <AnimatePresence initial={false} mode="popLayout">
              {pinnedItems}
            </AnimatePresence>
          </div>
        </div>
      ) : (
        startButtons
      )}
      <AnimatePresence initial={false} mode="popLayout">
        {items}
      </AnimatePresence>
      <button className={styles.newTabButton} data-strip-end onClick={() => void newTab(tabs[tabs.length - 1]?.incognito)} onContextMenu={openNewTabMenu} title={t("New tab")}>
        <Plus size={16} strokeWidth={2.25} />
      </button>
    </div>
  );
}
