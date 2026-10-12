import { useEffect, useRef } from "react";
import { useTheme } from "../../hooks/useTheme";
import { matchPreset, swatchColorFor, THEMES } from "../../lib/theme";
import { showOverlay, hideOverlay, setPageTheme, PagePalette } from "../../lib/tauriApi";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import styles from "./ThemeSwitcher.module.css";
import { getUiLanguage, t } from "../../i18n";
import { localized, themeForColors } from "../../lib/themePacks";

const KIND = "theme";
// Wide enough for four theme cards across (see ThemePicker) with room to
// spare, and always the same: the number of columns must not depend on which
// theme is showing.
const MENU_WIDTH = 440;
// Only the opening height: once rendered, ThemeMenuPanel resizes the overlay
// window to its content, including when "Your own colours" folds open.
const MENU_HEIGHT = 420;

/** The theme's colours as the browser actually paints them. The custom
 * theme's tokens are `color-mix()` expressions, which `getPropertyValue`
 * hands back unresolved, so each is applied to a probe and read back as a
 * computed colour instead. */
function resolvedPalette(): PagePalette {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const read = (token: string) => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color;
  };
  const palette = {
    bgApp: read("--bg-app"),
    bgPanel: read("--bg-panel"),
    text: read("--text-primary"),
    textSecondary: read("--text-secondary"),
    border: read("--border"),
    accent: read("--accent"),
    onAccent: read("--on-accent"),
  };
  probe.remove();
  return palette;
}

export function ThemeSwitcher() {
  const { selection, customColors } = useTheme();

  // Pages Rust draws inside a tab (a failed load, a site the filter stopped,
  // a malware warning) cannot see this document's theme; tell it the colours
  // whenever they change, a frame later so the new theme has been applied.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      void setPageTheme(resolvedPalette()).catch(() => {});
    });
    return () => cancelAnimationFrame(frame);
  }, [selection, customColors]);
  const open = useOverlayOpen(KIND);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        void hideOverlay();
      }
    }
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, [open]);

  function toggle() {
    if (open) {
      void hideOverlay();
      return;
    }
    const rect = triggerRef.current!.getBoundingClientRect();
    // Same span as OverflowMenu.tsx's own dropdown — the ads/trackers
    // indicator through the profile switcher — so the two menus read as a
    // consistent pair of widened toolbar dropdowns rather than one wide and
    // one narrow. See that file's toggle() for the fallback reasoning.
    const profileRect = document
      .querySelector('[data-toolbar-anchor="profile"]')
      ?.getBoundingClientRect();
    // A fixed width, ending where the profile switcher ends. It used to be
    // the whole span from the trackers indicator to the profile switcher,
    // which moves with the name shown on this very button ("Dark" is shorter
    // than "Forest"): the menu came out a few pixels narrower or wider from
    // one theme to the next, and since the grid fills as many columns as fit,
    // that was the difference between four across and three.
    const right = profileRect?.right ?? rect.right;
    let left = right - MENU_WIDTH;
    const width = MENU_WIDTH;
    // The overlay is its own top-level window, not clipped to the main
    // window's client area — on a narrower window the ads-tracker anchor
    // can sit close enough to the right edge that anchoring `left` to it
    // pushes `left + width` past the window's own right edge, hanging the
    // menu off the side of the browser entirely. Slide it left just enough
    // to stay inside, same as the browser's own edge-aware dropdowns would.
    const maxRight = window.innerWidth - 8;
    if (left + width > maxRight) {
      left = Math.max(8, maxRight - width);
    }
    void showOverlay(KIND, {
      left,
      top: rect.bottom + OVERLAY_GAP_PX,
      width,
      height: MENU_HEIGHT,
    });
  }

  // A preset is shown by its own name — "Nord" says more than "Custom".
  const preset = selection === "custom" ? matchPreset(customColors) : null;
  const currentMeta = THEMES.find((t) => t.id === selection);
  // An installed theme is shown by its own name, in the interface's language.
  const installed = themeForColors(selection, customColors);
  const currentLabel = installed
    ? localized(installed.name, getUiLanguage())
    : t(preset?.label ?? currentMeta?.label ?? "Light");

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        ref={triggerRef}
        className={styles.trigger}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={toggle}
        title={currentLabel}
      >
        <span className={styles.dot} style={{ background: swatchColorFor(selection, customColors) }} />
        <span className={styles.triggerLabel}>{currentLabel}</span>
      </button>
    </div>
  );
}
