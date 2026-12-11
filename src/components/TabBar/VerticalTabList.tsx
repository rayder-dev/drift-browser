import { neighbourIsPrivate } from "../../lib/stripNeighbour";
import { ReactNode, RefObject, useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Plus } from "lucide-react";
import { openNewTabMenu } from "../../lib/newTabMenu";
import { useDragReorder } from "../../lib/dragManager";
import { detachTab } from "../../lib/ipcApi";
import { saveTabAsBookmark } from "../../lib/bookmarkDrop";
import { useDragRegionArmed } from "../../lib/dragRegionReady";
import { useTabSystem } from "../../state/useTabSystem";
import { SPLIT_GROUP_ID } from "../../state/TabSystemContext";
import { GroupHeader } from "./GroupHeader";
import { TabCard } from "../TabCard/TabCard";
import { WindowControlButtons } from "../WindowControls/WindowControlButtons";
import { buttonsOf } from "../Toolbar/PluginButtons";
import { PluginStartButton } from "../Toolbar/PluginPopup";
import { viewTabUrls } from "../Toolbar/PluginView";
import { usePluginUi } from "../../lib/usePluginUi";
import { SPRING, TWEEN, usePrefersReducedMotion, withReducedMotion } from "../../lib/animations";
import styles from "./VerticalTabList.module.css";
import { t } from "../../i18n";

export function VerticalTabList({ top, bottom }: { top?: ReactNode; bottom?: ReactNode } = {}) {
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
  const dragArmed = useDragRegionArmed();

  const pluginUi = usePluginUi();
  const activeIncognito = tabs.find((tab) => tab.id === activeTabId)?.incognito ?? false;
  const headerButtons = pluginUi.flatMap((plugin) =>
    buttonsOf(plugin)
      .filter((button) => button.placement === "tabsStart")
      .map((button) => ({ pluginId: plugin.pluginId, button })),
  );

  const viewUrls = viewTabUrls(pluginUi);
  const shownTabs = tabs.filter((tab) => !viewUrls.has(tab.url));

  const ids = shownTabs.map((t) => t.id);
  const { containerRef, draggingId, getDragProps } = useDragReorder(ids, {
    orientation: "vertical",
    onReorder: reorderTabs,
    locked: pinnedTabIds,
    onBookmarkDrop: (id, folderId) => saveTabAsBookmark(shownTabs.find((t) => t.id === id), folderId),
    onDetach: ids.length > 1 ? (id, x, y) => void detachTab(id, x, y).catch(() => {}) : undefined,
    onContentDrag: ids.length > 1 ? (id, inContent) => setDraggedSource(inContent ? { tabId: id, fromPaneIndex: null } : null) : undefined,
  });

  useEffect(() => {
    const list = containerRef.current;
    if (!list || !activeTabId) return;
    const frame = requestAnimationFrame(() => {
      const row = list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
      row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTabId, tabs.length, containerRef]);

  const groupByTabId = new Map(groups.flatMap((g) => g.tabIds.map((id) => [id, g] as const)));
  const renderedGroupIds = new Set<string>();
  const items: ReactNode[] = [];

  for (const tab of shownTabs) {
    const group = groupByTabId.get(tab.id);

    if (group && !renderedGroupIds.has(group.id)) {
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

    const isPinned = pinnedTabIds.has(tab.id);
    if (group?.collapsed && !isPinned) continue;

    const isActive = tab.id === activeTabId;
    const isDragging = draggingId === tab.id;
    const classNames = [styles.tab];
    if (isActive) classNames.push(styles.tabActive);
    if (isPinned) classNames.push(styles.tabPinned);
    if (isDragging) classNames.push(styles.tabDragging);

    items.push(
      <motion.div
        key={tab.renderKey ?? tab.id}
        layout="position"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: isDragging ? 1.04 : isActive ? 1.02 : 1 }}
        exit={{ opacity: 0, scale: 0.9 }}
        transition={{
          layout: withReducedMotion(SPRING.snappy, reducedMotion),
          default: withReducedMotion(TWEEN.base, reducedMotion),
        }}
        className={classNames.join(" ")}
        style={{ boxShadow: group ? `inset 1px 0 0 0 ${group.color}55` : "none" }}
        {...getDragProps(tab.id)}
      >
        <TabCard
          tab={tab}
          onSelect={() => void selectTab(tab.id)}
          onClose={() => void closeTab(tab.id)}
          rowClassName={styles.tabRow}
          titleClassName={styles.tabTitle}
          closeButtonClassName={styles.closeButton}
          previewDirection="right"
        />
      </motion.div>,
    );
  }

  return (
    <div className={styles.column}>
      <div className={styles.header} data-drag-region={dragArmed || undefined}>
        <WindowControlButtons closeFirst />
        {!activeIncognito && headerButtons.length > 0 && (
          <span className={styles.headerEnd}>
            {headerButtons.map(({ pluginId, button }) => (
              <PluginStartButton
                key={`${pluginId}:${button.command}`}
                pluginId={pluginId}
                button={button}
                className={styles.headerButton}
                direction="right"
              />
            ))}
          </span>
        )}
      </div>
      {top}
      <div
        className={styles.list}
        ref={containerRef as RefObject<HTMLDivElement>}
        role="tablist"
        data-drop-target="strip"
        aria-orientation="vertical"
        aria-label={t("Open tabs")}
        data-close-button={settings.tabCloseButton}
      >
        <button className={styles.newTabButton} onClick={(e) => void newTab(neighbourIsPrivate(e.currentTarget, "after", tabs))} onContextMenu={openNewTabMenu} title={t("New tab")}>
          <Plus size={16} strokeWidth={2.25} />
          <span>{t("New tab")}</span>
        </button>
        <AnimatePresence initial={false} mode="popLayout">
          {items}
        </AnimatePresence>
      </div>
      {bottom}
    </div>
  );
}
