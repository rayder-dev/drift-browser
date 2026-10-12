import { ReactNode, RefObject, useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Plus } from "lucide-react";
import { useDragReorder } from "../../lib/dragManager";
import { detachTab } from "../../lib/tauriApi";
import { useTabSystem } from "../../state/useTabSystem";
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
    groups,
    toggleGroupCollapsed,
    renameGroup,
    pinnedTabIds,
    settings,
  } = useTabSystem();
  const reducedMotion = usePrefersReducedMotion();

  // A plugin's button can stand for its page as a tab of its own (see
  // PluginView.tsx): that tab is open and active, but has no place in the strip.
  const pluginUi = usePluginUi();
  const viewUrls = viewTabUrls(pluginUi);
  const shownTabs = tabs.filter((tab) => !viewUrls.has(tab.url));

  const ids = shownTabs.map((t) => t.id);
  const { containerRef, draggingId, getDragProps } = useDragReorder(ids, {
    orientation: "horizontal",
    onReorder: reorderTabs,
    // Pulled clear of the strip: into a window of its own. A tab alone in
    // its window has nowhere to come away from.
    onDetach: ids.length > 1 ? (id, x, y) => void detachTab(id, x, y).catch(() => {}) : undefined,
  });

  // The strip scrolls once tabs reach their minimum width, but its scrollbar
  // is hidden and a mouse wheel only scrolls vertically — so the tabs past
  // the edge, including a freshly opened one in front, could not be reached
  // by mouse at all. The wheel scrolls it sideways, as in every browser.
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

  // The tab in front is always on screen: switching to one past the edge
  // (Ctrl+Tab, a new tab, a link opened into one) scrolls the strip to it.
  // Measured against the strip itself rather than `scrollIntoView`, which
  // would also scroll the titlebar row that clips the strip.
  useEffect(() => {
    const strip = containerRef.current;
    if (!strip || !activeTabId) return;
    const frame = requestAnimationFrame(() => {
      const row = strip.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
      const tab = row?.closest<HTMLElement>(`.${styles.tab}`) ?? row;
      if (!tab) return;
      // The sticky controls at either end cover part of the strip.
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

  // Buttons a plugin asked to have ahead of the first tab. Hidden from a
  // private tab, like the toolbar's: what a plugin is given, it may write down.
  const activeIncognito = tabs.find((tab) => tab.id === activeTabId)?.incognito ?? false;
  const stripStartButtons = pluginUi.flatMap((plugin) =>
    buttonsOf(plugin)
      .filter((button) => button.placement === "tabsStart")
      .map((button) => ({ pluginId: plugin.pluginId, button })),
  );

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
        // A new tab drops in from a few pixels above its place and a closing
        // one lifts away, so opening and closing read as movement along the
        // strip rather than a bare fade. Small enough to stay under the eye.
        initial={{ opacity: 0, scale: 0.9, y: -6 }}
        animate={{ opacity: 1, scale: isDragging ? 1.04 : isActive ? 1.02 : 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.9, y: -4 }}
        transition={{
          layout: withReducedMotion(SPRING.snappy, reducedMotion),
          default: withReducedMotion(TWEEN.base, reducedMotion),
        }}
        className={classNames.join(" ")}
        // The group's colour, for the ring TabBar.module.css draws as an
        // outline. Always given a value (never omit the whole `style`
        // object) — framer-motion's `layout` animation applies `style`
        // imperatively and doesn't reliably clear a previously-set inline
        // style when the prop swaps to `undefined` between renders, which
        // left a removed tab still showing its old group's colored border
        // after "Remove from group". A variable rather than `box-shadow`
        // itself: an inline `box-shadow: none` outranked every tab shape
        // drawn with a shadow — the underline, the chips' ring, the active
        // tab's lift — and erased them.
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
      // Drives the close-button reveal rule and the minimum tab width in
      // TabBar.module.css — one attribute on the strip rather than a class
      // on every tab (`Settings::tab_close_button`, `min_tab_width`).
      data-close-button={settings.tabCloseButton}
      // `Settings::tab_shape` — the parallelogram outline is drawn entirely
      // in TabBar.module.css off this one attribute.
      data-tab-shape={settings.tabShape}
      style={{ ["--min-tab-width" as string]: `${effectiveMinTabWidth(settings.minTabWidth)}px` }}
    >
      {/* Ahead of the tabs, not after them. Everything to the right of the
          first tab moves as tabs are opened and closed, so a control placed
          there is never twice in the same spot — the `+` lives with that
          because it belongs to the end of the strip, but this one is a fixed
          destination and should be somewhere the pointer can find without
          looking. The left edge is the only position in the strip that does
          not move. */}
      {!activeIncognito && stripStartButtons.length > 0 && (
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
      )}
      <AnimatePresence initial={false} mode="popLayout">
        {items}
      </AnimatePresence>
      {/* Private when the tab just in front of the button is: where a tab sits
          in the strip says what the next one should be, not which one happens
          to be active (a tab dragged into the front makes no difference). */}
      <button className={styles.newTabButton} data-strip-end onClick={() => void newTab(tabs[tabs.length - 1]?.incognito)} title={t("New tab")}>
        <Plus size={16} strokeWidth={2.25} />
      </button>
    </div>
  );
}
