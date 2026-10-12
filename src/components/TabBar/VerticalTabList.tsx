import { ReactNode, RefObject, useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Plus } from "lucide-react";
import { useDragReorder } from "../../lib/dragManager";
import { detachTab } from "../../lib/tauriApi";
import { useDragRegionArmed } from "../../lib/dragRegionReady";
import { useTabSystem } from "../../state/useTabSystem";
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

// Vertical counterpart to HorizontalTabBar.tsx — same group/pinned logic,
// stacked instead of inline, with previews popping out to the right instead
// of down (TabCard already supports both directions). Rendered by App.tsx
// in the left strip Rust reserves via layout_metrics's sidebar_inset
// (state/browser_state.rs) when settings.tabLayout === "vertical".
export function VerticalTabList({ top, bottom }: { top?: ReactNode; bottom?: ReactNode } = {}) {
  const {
    tabs,
    activeTabId,
    selectTab,
    closeTab,
    newTab,
    reorderTabs,
    groups,
    toggleGroupCollapsed,
    renameGroup,
    pinnedTabIds,
    settings,
  } = useTabSystem();
  const reducedMotion = usePrefersReducedMotion();
  // See useDragRegionArmed's doc comment: not a drag region for its first
  // instant on screen, so a stray mousedown during the window's launch
  // transition can't hand the whole window off to the OS's modal move loop
  // and freeze every button in the chrome behind it.
  const dragArmed = useDragRegionArmed();

  // Buttons a plugin asked to have at the start of the tab strip. With
  // vertical tabs there is no strip, so they go at the end of the header row.
  // Hidden from a private tab, like the toolbar's.
  const pluginUi = usePluginUi();
  const activeIncognito = tabs.find((tab) => tab.id === activeTabId)?.incognito ?? false;
  const headerButtons = pluginUi.flatMap((plugin) =>
    buttonsOf(plugin)
      .filter((button) => button.placement === "tabsStart")
      .map((button) => ({ pluginId: plugin.pluginId, button })),
  );

  // A plugin's button can stand for its page as a tab of its own (see
  // PluginView.tsx): that tab is open and active, but has no row in the list.
  const viewUrls = viewTabUrls(pluginUi);
  const shownTabs = tabs.filter((tab) => !viewUrls.has(tab.url));

  const ids = shownTabs.map((t) => t.id);
  const { containerRef, draggingId, getDragProps } = useDragReorder(ids, {
    orientation: "vertical",
    onReorder: reorderTabs,
    // Pulled clear of the strip: into a window of its own. A tab alone in
    // its window has nowhere to come away from.
    onDetach: ids.length > 1 ? (id, x, y) => void detachTab(id, x, y).catch(() => {}) : undefined,
  });

  // The tab in front stays in view: one reached by Ctrl+Tab, opened from a
  // link or restored from the palette could be anywhere down a long list.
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
        />,
      );
    }

    if (group?.collapsed) continue;

    const isPinned = pinnedTabIds.has(tab.id);
    const isActive = tab.id === activeTabId;
    const isDragging = draggingId === tab.id;
    const classNames = [styles.tab];
    if (isActive) classNames.push(styles.tabActive);
    if (isPinned) classNames.push(styles.tabPinned);
    if (isDragging) classNames.push(styles.tabDragging);

    items.push(
      <motion.div
        key={tab.renderKey ?? tab.id}
        // Position only. A full `layout` animation also tweens a size change,
        // and does it by scaling the element: every tab narrowing at once
        // (a window resize, the minimum-width setting, one more tab opened)
        // drew icons and close buttons squashed sideways, and an animation cut
        // short by the next change left them that way. Reordering still glides.
        layout="position"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: isDragging ? 1.04 : isActive ? 1.02 : 1 }}
        exit={{ opacity: 0, scale: 0.9 }}
        transition={{
          layout: withReducedMotion(SPRING.snappy, reducedMotion),
          default: withReducedMotion(TWEEN.base, reducedMotion),
        }}
        className={classNames.join(" ")}
        // Always pass a `boxShadow` value (never omit the whole `style`
        // object) — framer-motion's `layout` animation applies `style`
        // imperatively and doesn't reliably clear a previously-set inline
        // style when the prop swaps to `undefined` between renders, which
        // left a removed tab still showing its old group's colored border
        // after "Remove from group".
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
      {/* Vertical mode has no titlebar row (WindowControls.tsx renders
          nothing) — these are the same minimize/maximize/close buttons,
          just relocated here so the reclaimed space isn't just wasted. The
          rest of this header is still a drag region so the window can still
          be moved without a titlebar. */}
      <div className={styles.header} data-tauri-drag-region={dragArmed || undefined}>
        {/* Close - maximise - minimise from the sidebar's left edge. */}
        <WindowControlButtons closeFirst />
        {/* A plugin's button, at the far right of this row. */}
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
      {/* Navigation buttons + address bar (App.tsx passes Toolbar's "nav"
          part): the vertical layout has no toolbar row of its own. */}
      {top}
      <div
        className={styles.list}
        ref={containerRef as RefObject<HTMLDivElement>}
        role="tablist"
        data-drop-target="strip"
        aria-orientation="vertical"
        aria-label={t("Open tabs")}
        // `Settings::tab_close_button` — "always" was only honoured by the
        // horizontal strip's stylesheet.
        data-close-button={settings.tabCloseButton}
      >
        <button className={styles.newTabButton} onClick={() => void newTab(tabs[tabs.length - 1]?.incognito)} title={t("New tab")}>
          <Plus size={16} strokeWidth={2.25} />
          <span>{t("New tab")}</span>
        </button>
        <AnimatePresence initial={false} mode="popLayout">
          {items}
        </AnimatePresence>
      </div>
      {/* The rest of the toolbar's buttons, compact, at the bottom. */}
      {bottom}
    </div>
  );
}
