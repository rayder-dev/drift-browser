import { invoke } from "@ipc/core";
import { Component, ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { resizeOverlay } from "../lib/ipcApi";
import { listen } from "../lib/events";
import { useTheme } from "../hooks/useTheme";
import { ThemeMenuPanel, ThemeMenuProps } from "./panels/ThemeMenuPanel";
import { OverflowMenuPanel } from "./panels/OverflowMenuPanel";
import { TabContextMenuPanel, TabContextPayload } from "./panels/TabContextMenuPanel";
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
import { NewTabMenuPanel } from "./panels/NewTabMenuPanel";
import { AdblockWallPanel, AdblockWallPayload } from "./panels/AdblockWallPanel";
import { NavHistoryPanel, NavHistoryPayload } from "./panels/NavHistoryPanel";
import { SearchEnginePanel, SearchEnginePayload } from "./panels/SearchEnginePanel";
import { TabPreviewPanel, TabPreviewPayload } from "./panels/TabPreviewPanel";
import { ScreenshotAreaPanel, ScreenshotAreaPayload } from "./panels/ScreenshotAreaPanel";

interface OverlayOpenPayload {
  kind: string;
  payload?: unknown;
}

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

export function OverlayApp() {
  const { selection, setSelection, customColors, setCustomColors, ownColors } = useTheme();
  const [kind, setKind] = useState<string | null>(null);
  const [payload, setPayload] = useState<unknown>(null);
  const [openSeq, setOpenSeq] = useState(0);
  const openKind = useRef<string | null>(null);

  useEffect(() => {
    const unlistenOpened = listen<OverlayOpenPayload>("overlay-opened", (event) => {
      const same = openKind.current === event.payload.kind;
      openKind.current = event.payload.kind;
      setKind(event.payload.kind);
      setPayload(event.payload.payload ?? null);
      if (!same) setOpenSeq((seq) => seq + 1);
    });
    const unlistenClosed = listen("overlay-closed", () => {
      openKind.current = null;
      setKind(null);
      setPayload(null);
    });
    void Promise.all([unlistenOpened, unlistenClosed]).then(() => invoke("overlay_ready")).catch(() => {});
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

const FIXED_KINDS = new Set(["translate", "shortcuts", "close-window", "notice", "fullscreen-hint", "find", "theme", "site-permissions", "media", "address-suggestions", "qr-code", "tab-preview", "screenshot-area", "search-engine"]);

const CALM_KINDS = new Set(["screenshot-area", "tab-preview", "address-suggestions", "find", "address-context", "new-tab-menu", "adblock-wall", "close-window", "notice", "fullscreen-hint", "permission-prompt"]);

const STABLE_SIZE_KINDS = new Set(["theme"]);

const WIDTH_REMEMBERED_KINDS = new Set(["overflow"]);

const MAX_WIDTH = 460;

function GrowToFit({ kind, children }: { kind: string | null; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !kind) return;
    const enter = () => el.setAttribute("data-enter", "");
    if (FIXED_KINDS.has(kind)) {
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
            void 0;
          }
        }, 700),
      );
      return () => timers.forEach((id) => window.clearTimeout(id));
    }
    const fallback = window.setTimeout(enter, 380);
    const sizeKey = `drift.overlayFit.${kind}`;
    const remembersWidth = WIDTH_REMEMBERED_KINDS.has(kind);
    let frame = 0;
    let steps = 0;
    let applyingRemembered = false;
    const measure = () => {
      if (applyingRemembered) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const panel = el.firstElementChild as HTMLElement | null;
        if (!panel) return;
        let overflowX = Math.max(0, panel.scrollWidth - panel.clientWidth);
        panel.querySelectorAll<HTMLElement>("*").forEach((node) => {
          const extra = node.scrollWidth - node.clientWidth;
          if (extra > overflowX && node.clientWidth > 0) overflowX = extra;
        });
        const width = Math.min(MAX_WIDTH, Math.ceil(window.innerWidth + overflowX * 1.6));
        const height = Math.ceil(Math.max(panel.scrollHeight, el.scrollHeight, window.innerHeight));
        if (width > window.innerWidth + 1 || height > window.innerHeight + 1) {
          if (++steps > 8) {
            enter();
            return;
          }
          const onRightHalf = window.screenX + window.innerWidth / 2 > window.screen.availWidth / 2;
          void resizeOverlay(Math.max(width, window.innerWidth), height, onRightHalf).finally(() =>
            requestAnimationFrame(measure),
          );
        } else {
          if (remembersWidth) {
            try {
              localStorage.setItem(sizeKey, JSON.stringify({ w: window.innerWidth }));
            } catch {
              void 0;
            }
          }
          enter();
        }
      });
    };
    try {
      if (!remembersWidth) {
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
      void 0;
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
    case "adblock-wall":
      return payload ? <AdblockWallPanel payload={payload as AdblockWallPayload} /> : null;
    case "new-tab-menu":
      return <NewTabMenuPanel />;
    case "address-context":
      return payload ? <AddressContextMenuPanel payload={payload as AddressContextPayload} /> : null;
    case "screenshot-area":
      return payload ? <ScreenshotAreaPanel payload={payload as ScreenshotAreaPayload} /> : null;
    case "tab-preview":
      return payload ? <TabPreviewPanel payload={payload as TabPreviewPayload} /> : null;
    case "nav-history":
      return payload ? <NavHistoryPanel payload={payload as NavHistoryPayload} /> : null;
    case "search-engine":
      return payload ? <SearchEnginePanel payload={payload as SearchEnginePayload} /> : null;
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
