import { Component, ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { resizeOverlay } from "../lib/tauriApi";
import { listen } from "../lib/events";
import { useTheme } from "../hooks/useTheme";
import { ThemeMenuPanel, ThemeMenuProps } from "./panels/ThemeMenuPanel";
import { OverflowMenuPanel } from "./panels/OverflowMenuPanel";
import { TabContextMenuPanel, TabContextPayload } from "./panels/TabContextMenuPanel";
import { GridPickerPanel } from "./panels/GridPickerPanel";
import type { GridLayout } from "../lib/splitView";
import { FindBarPanel, FindBarPayload } from "./panels/FindBarPanel";
import { SuggestionsPanel, SuggestionsPayload } from "./panels/SuggestionsPanel";
import { PermissionPromptPanel, PermissionPromptPayload } from "./panels/PermissionPromptPanel";
import { SitePermissionsPanel, SitePermissionsPayload } from "./panels/SitePermissionsPanel";
import { ProfilesPanel } from "./panels/ProfilesPanel";
import { FeedsPanel, FeedsPayload } from "./panels/FeedsPanel";
import { QrCodePanel, QrCodePayload } from "./panels/QrCodePanel";
import { BookmarkFolderPanel, BookmarkFolderPayload } from "./panels/BookmarkFolderPanel";
import { BookmarkAddPanel, BookmarkAddPayload } from "./panels/BookmarkAddPanel";
import { BookmarksBarMenuPanel, BookmarksBarMenuPayload } from "./panels/BookmarksBarMenuPanel";
import { MediaPanel } from "./panels/MediaPanel";
import { ShortcutsPanel } from "./panels/ShortcutsPanel";
import { CloseWindowPanel, CloseWindowPayload } from "./panels/CloseWindowPanel";
import { NoticePanel, NoticePayload } from "./panels/NoticePanel";
import { FullscreenHintPanel } from "./panels/FullscreenHintPanel";
import { TranslatePanel, TranslatePayload } from "./panels/TranslatePanel";
import { AddressContextMenuPanel, AddressContextPayload } from "./panels/AddressContextMenuPanel";
import { NavHistoryPanel, NavHistoryPayload } from "./panels/NavHistoryPanel";

interface OverlayOpenPayload {
  kind: string;
  payload?: unknown;
}

// This webview's React root lives for the whole app session — one panel
// throwing during render (a bad payload, a null DOM ref, anything) would
// otherwise unmount the tree for good (React's default for an uncaught
// render error) and leave every *other* trigger silently blank for the
// rest of the session too, including ones as important as the permission
// prompt. Keyed by `openSeq` in OverlayApp below so each new "overlay-opened"
// gets a fresh boundary instance instead of staying latched on a stale
// `hasError`.
class OverlayErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Overlay panel failed to render:", error);
  }

  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

// This webview is a genuinely separate, always-on-top native surface (see
// show_overlay/hide_overlay in src-tauri/src/commands/tabs.rs) — Rust
// positions and sizes it to match whichever trigger opened it, then this
// component just renders that trigger's content filling the whole window.
// Only one dropdown can be open at a time, so there's only ever one `kind`
// (and its payload) to track, not a stack.
export function OverlayApp() {
  // The one theme owner for this webview — its state/setters are handed to
  // ThemeMenuPanel below instead of letting that panel own a second
  // instance. See the note on that component.
  const { selection, setSelection, customColors, setCustomColors, ownColors } = useTheme();
  const [kind, setKind] = useState<string | null>(null);
  const [payload, setPayload] = useState<unknown>(null);
  // Bumped on every open so `OverlayErrorBoundary`'s `key` below forces a
  // fresh instance each time — otherwise a boundary that already caught an
  // error for e.g. "tab-context" would stay tripped (rendering null) the
  // next time a "tab-context" opens too, since its own `kind` didn't change.
  const [openSeq, setOpenSeq] = useState(0);

  useEffect(() => {
    const unlistenOpened = listen<OverlayOpenPayload>("overlay-opened", (event) => {
      setKind(event.payload.kind);
      setPayload(event.payload.payload ?? null);
      setOpenSeq((seq) => seq + 1);
    });
    const unlistenClosed = listen("overlay-closed", () => {
      setKind(null);
      setPayload(null);
    });
    return () => {
      unlistenOpened.then((fn) => fn());
      unlistenClosed.then((fn) => fn());
    };
  }, []);

  return (
    <OverlayErrorBoundary key={openSeq}>
      <GrowToFit kind={kind}>
        {renderPanel(kind, payload, { selection, setSelection, customColors, setCustomColors, ownColors })}
      </GrowToFit>
    </OverlayErrorBoundary>
  );
}

/** Panels that scroll inside a deliberately fixed window, or that already
 * size the window to themselves. */
// Suggestions are cut with an ellipsis on purpose: a long URL should not
// stretch the list past the address bar it hangs from. Likewise the QR code's
// caption: the ellipsis is what keeps the window the size of the code, not as
// wide as the address.
const FIXED_KINDS = new Set(["translate", "shortcuts", "close-window", "notice", "fullscreen-hint", "find", "theme", "site-permissions", "media", "address-suggestions", "qr-code"]);

/** Panels that open again with every keystroke, or are a bar rather than a
 * dropdown: they are shown at once and not held back until fitted (see
 * overlay.css). */
const CALM_KINDS = new Set(["address-suggestions", "find", "address-context", "close-window", "notice", "fullscreen-hint", "permission-prompt"]);

/** Fixed-size panels whose size depends on nothing but themselves, so the size
 * they ended at last time can be asked for up front. Left out: lists that grow
 * and shrink (stashes, media), whose longest would leave an invisible window
 * over the page taking its clicks, and panels sized to the browser window (the
 * shortcuts side panel), which a remembered height from a taller window would
 * push past the bottom of a shorter one. */
const STABLE_SIZE_KINDS = new Set(["theme"]);

/** Menus whose width is always the same (their labels are fixed), so the width
 * they were fitted to last time is asked for up front. */
const WIDTH_REMEMBERED_KINDS = new Set(["overflow"]);

/** Widest a dropdown may grow to fit its labels. */
const MAX_WIDTH = 460;

/**
 * Grows the overlay window when a panel's content does not fit it — in
 * height and in width.
 *
 * Every dropdown's window is sized by its trigger before anything renders,
 * from numbers written against the English labels. In Russian the labels
 * are longer: they wrapped, and the last rows were cut off — the split-view
 * menu lost "1 large + 3" entirely. Now the window follows whatever the
 * current language needs. Only ever grows: a panel that fits keeps the size
 * its trigger chose. A menu on the right half of the screen widens to the
 * left, so it stays under its button instead of running off the browser.
 */
function GrowToFit({ kind, children }: { kind: string | null; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !kind) return;
    // The entrance (overlay.css) starts only once the window fits the panel:
    // animating while the window is still being resized made the picture jump.
    const enter = () => el.setAttribute("data-enter", "");
    if (FIXED_KINDS.has(kind)) {
      // These size themselves, a few pixels off the first guess; a panel
      // whose size is always the same is given the size it ended at last time
      // before it is shown, so it does not settle during its own entrance.
      if (!STABLE_SIZE_KINDS.has(kind)) {
        enter();
        return;
      }
      const key = `drift.overlayFit.${kind}`;
      const timers: number[] = [];
      try {
        const remembered = JSON.parse(localStorage.getItem(key) ?? "null") as { w: number; h: number } | null;
        if (remembered && (remembered.w > window.innerWidth + 1 || remembered.h > window.innerHeight + 1)) {
          const onRightHalf = window.screenX + window.innerWidth / 2 > window.screen.availWidth / 2;
          timers.push(window.setTimeout(enter, 380));
          void resizeOverlay(
            Math.max(remembered.w, window.innerWidth),
            Math.max(remembered.h, window.innerHeight),
            onRightHalf,
          ).finally(() => requestAnimationFrame(() => requestAnimationFrame(enter)));
        } else {
          enter();
        }
      } catch {
        enter();
      }
      timers.push(
        window.setTimeout(() => {
          try {
            localStorage.setItem(key, JSON.stringify({ w: window.innerWidth, h: window.innerHeight }));
          } catch {
            // Not remembered.
          }
        }, 700),
      );
      return () => timers.forEach((id) => window.clearTimeout(id));
    }
    // A panel that never settles still opens.
    const fallback = window.setTimeout(enter, 380);
    // The size this panel came to last time it was fitted. Fitting is a few
    // steps (each widening reveals a little more of the text still cut off),
    // and every step is a round trip to the window; asked for in one go, the
    // window is already the right size when the panel is first drawn.
    const sizeKey = `drift.overlayFit.${kind}`;
    // Only the width, and only of a menu whose labels are always the same: a
    // list whose length changes (bookmarks, history…) would be given the size
    // of its longest showing and open as a tall empty box, and a remembered
    // height would do the same to the More menu in a private window.
    const remembersWidth = WIDTH_REMEMBERED_KINDS.has(kind);
    let frame = 0;
    let steps = 0;
    // Measuring waits while the remembered size is being applied: two resizes
    // in flight at once land in either order, and the window flickered between
    // them.
    let applyingRemembered = false;
    const measure = () => {
      if (applyingRemembered) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const panel = el.firstElementChild as HTMLElement | null;
        if (!panel) return;
        // Width: the most any single-line piece of text is cut short by —
        // an ellipsised label reports its full length as scrollWidth.
        let overflowX = Math.max(0, panel.scrollWidth - panel.clientWidth);
        panel.querySelectorAll<HTMLElement>("*").forEach((node) => {
          const extra = node.scrollWidth - node.clientWidth;
          if (extra > overflowX && node.clientWidth > 0) overflowX = extra;
        });
        // A two-column menu hands a clipped label only half of any widening
        // (the other column takes the rest), so asking for exactly the missing
        // pixels converged in a dozen steps; a little over the shortfall gets
        // there in two or three.
        const width = Math.min(MAX_WIDTH, Math.ceil(window.innerWidth + overflowX * 1.6));
        const height = Math.ceil(Math.max(panel.scrollHeight, el.scrollHeight, window.innerHeight));
        if (width > window.innerWidth + 1 || height > window.innerHeight + 1) {
          // A window that cannot grow any further (the edge of the browser)
          // must not be asked forever.
          if (++steps > 8) {
            enter();
            return;
          }
          const onRightHalf = window.screenX + window.innerWidth / 2 > window.screen.availWidth / 2;
          // Not shown yet: the resize changes the layout, and the next
          // measurement (the observers below fire on it) decides whether the
          // panel now fits. It is shown once it does.
          void resizeOverlay(Math.max(width, window.innerWidth), height, onRightHalf).finally(() =>
            requestAnimationFrame(measure),
          );
        } else {
          if (remembersWidth) {
            try {
              localStorage.setItem(sizeKey, JSON.stringify({ w: window.innerWidth }));
            } catch {
              // Not remembered; the next open fits again.
            }
          }
          enter();
        }
      });
    };
    try {
      if (!remembersWidth) {
        // An earlier build remembered the size of every panel; those entries
        // would be opened at again, so they go.
        localStorage.removeItem(sizeKey);
      } else {
        const remembered = JSON.parse(localStorage.getItem(sizeKey) ?? "null") as { w: number } | null;
        if (remembered && remembered.w > window.innerWidth + 1) {
          const onRightHalf = window.screenX + window.innerWidth / 2 > window.screen.availWidth / 2;
          applyingRemembered = true;
          void resizeOverlay(Math.max(remembered.w, window.innerWidth), window.innerHeight, onRightHalf).finally(() => {
            applyingRemembered = false;
            requestAnimationFrame(measure);
          });
        }
      }
    } catch {
      // Storage unavailable: it fits the slow way.
    }
    measure();
    const mutations = new MutationObserver(measure);
    mutations.observe(el, { subtree: true, childList: true, characterData: true });
    const sizes = new ResizeObserver(measure);
    sizes.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
      mutations.disconnect();
      sizes.disconnect();
    };
  }, [kind]);
  return (
    <div ref={ref} style={{ height: "100%" }} data-genie={kind && !CALM_KINDS.has(kind) ? "" : undefined}>
      {children}
    </div>
  );
}

function renderPanel(kind: string | null, payload: unknown, theme: ThemeMenuProps) {
  switch (kind) {
    case "theme":
      return <ThemeMenuPanel {...theme} />;
    case "overflow":
      return (
        <OverflowMenuPanel
          webPage={(payload as { webPage?: boolean } | null)?.webPage !== false}
          incognito={(payload as { incognito?: boolean } | null)?.incognito === true}
          compact={(payload as { compact?: boolean } | null)?.compact === true}
        />
      );
    case "tab-context":
      return payload ? <TabContextMenuPanel payload={payload as TabContextPayload} /> : null;
    case "grid-picker":
      return <GridPickerPanel current={(payload as { current?: GridLayout } | null)?.current} />;
    case "find":
      return payload ? <FindBarPanel payload={payload as FindBarPayload} /> : null;
    case "address-suggestions":
      return payload ? <SuggestionsPanel payload={payload as SuggestionsPayload} /> : null;
    case "permission-prompt":
      return payload ? <PermissionPromptPanel payload={payload as PermissionPromptPayload} /> : null;
    case "site-permissions":
      return payload ? <SitePermissionsPanel payload={payload as SitePermissionsPayload} /> : null;
    case "profiles":
      return <ProfilesPanel />;
    case "media":
      return <MediaPanel />;
    case "shortcuts":
      return <ShortcutsPanel />;
    case "close-window":
      return payload ? <CloseWindowPanel payload={payload as CloseWindowPayload} /> : null;
    case "notice":
      return payload ? <NoticePanel payload={payload as NoticePayload} /> : null;
    case "fullscreen-hint":
      return <FullscreenHintPanel />;
    case "translate":
      return payload ? <TranslatePanel payload={payload as TranslatePayload} /> : null;
    case "qr-code":
      return payload ? <QrCodePanel payload={payload as QrCodePayload} /> : null;
    case "feeds":
      return payload ? <FeedsPanel payload={payload as FeedsPayload} /> : null;
    case "address-context":
      return payload ? <AddressContextMenuPanel payload={payload as AddressContextPayload} /> : null;
    case "nav-history":
      return payload ? <NavHistoryPanel payload={payload as NavHistoryPayload} /> : null;
    case "bookmarks-bar-menu":
      return <BookmarksBarMenuPanel payload={(payload ?? {}) as BookmarksBarMenuPayload} />;
    case "bookmark-add":
      return payload ? <BookmarkAddPanel payload={payload as BookmarkAddPayload} /> : null;
    case "bookmark-folder":
      return payload ? <BookmarkFolderPanel payload={payload as BookmarkFolderPayload} /> : null;
    default:
      return null;
  }
}
