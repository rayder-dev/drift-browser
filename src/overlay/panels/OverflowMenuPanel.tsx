import { ReactNode, useEffect, useRef } from "react";
import { emitTo } from "@tauri-apps/api/event";
import {
  BookOpen,
  Camera,
  Code,
  Download,
  ExternalLink,
  History,
  Keyboard,
  Library,
  Printer,
  RotateCcw,
  ScrollText,
  Settings,
  ShieldCheck,
  Star,
  SquarePlus,
  VenetianMask,
} from "lucide-react";
import {
  hideOverlay,
  BOOKMARKS_URL,
  DOWNLOADS_URL,
  HISTORY_URL,
  PERMISSIONS_URL,
  SAVED_ARTICLES_URL,
  SETTINGS_URL,
} from "../../lib/tauriApi";
import { useDownloadActivity } from "../../lib/downloadActivity";
import styles from "../../components/Toolbar/OverflowMenu.module.css";
import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

interface MenuItem {
  icon: ReactNode;
  label: string;
  action: () => void;
  /** Takes both grid columns instead of sharing a row — used for the one
   * item ("New incognito tab") that reads better as a full-width action
   * than squeezed to half the tile width. */
  wide?: boolean;
}

interface MenuSection {
  title?: string;
  items: MenuItem[];
}

function act(event: string, payload?: Record<string, unknown>) {
  void hideOverlay();
  void emitTo(windowLabel(), event, payload);
}

// Reading mode used to be its own toolbar button; it moved in here (see
// App.tsx's "toggle-reading-mode" listener) so the toolbar itself only
// keeps the handful of controls used on every page. Laid out as a labelled
// two-column grid (OverflowMenu.tsx sizes the overlay window wide enough
// for it, spanning from the ads/trackers indicator to the profile switcher)
// rather than one long single-column list, so related items read as a
// group at a glance instead of needing a divider scanned past.
/** `webPage` is false on the browser's own pages: "Open as app" and "Add
 * desktop shortcut" made a window and a shortcut for `browser://newtab`
 * there, neither of which could ever open anything. */
export function OverflowMenuPanel({
  webPage = true,
  incognito = false,
  compact = false,
}: {
  webPage?: boolean;
  incognito?: boolean;
  /** Closer rows, for a window too short for the usual spacing. */
  compact?: boolean;
}) {
  const downloadActive = useDownloadActivity();
  const panelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // Tells the toolbar how tall this menu actually is, so the overlay window
  // can be resized to fit it (see OverflowMenu.tsx). The window is sized
  // before this renders, from a constant that used to be maintained by
  // hand — and every item added since put the bottom of the menu a little
  // further past the edge of it.
  //
  // Measured from the *content*, not the panel: the panel is stretched to
  // the window with `height: 100%`, so its own height only ever reports the
  // size the window already is. Padding and border are read from the
  // computed style rather than repeated here, so changing them in the
  // stylesheet can't quietly reintroduce a clipped menu.
  useEffect(() => {
    const panel = panelRef.current;
    const content = contentRef.current;
    if (!panel || !content) return;
    const box = getComputedStyle(panel);
    const chrome =
      parseFloat(box.paddingTop) +
      parseFloat(box.paddingBottom) +
      parseFloat(box.borderTopWidth) +
      parseFloat(box.borderBottomWidth);
    void emitTo(windowLabel(), "overflow-menu-height", {
      height: Math.ceil(content.getBoundingClientRect().height + chrome) + 1,
    });
  });

  const sections: MenuSection[] = [
    {
      items: [
        {
          icon: <VenetianMask size={14} strokeWidth={2.25} />,
          label: t("New incognito tab"),
          action: () => act("open-new-tab", { incognito: true }),
          wide: true,
        },
      ],
    },
    {
      title: t("Library"),
      items: [
        // From a private tab the ordinary session's bookmarks, history,
        // closed tabs and saved articles are not offered.
        ...(incognito
          ? []
          : [
              { icon: <Star size={14} strokeWidth={2.25} />, label: t("Bookmarks"), action: () => act("open-new-tab", { url: BOOKMARKS_URL }) },
              { icon: <History size={14} strokeWidth={2.25} />, label: t("History"), action: () => act("open-new-tab", { url: HISTORY_URL }) },
            ]),
        {
          icon: (
            <span className={styles.itemIcon}>
              <Download size={14} strokeWidth={2.25} />
              {downloadActive && <span className={styles.downloadDot} />}
            </span>
          ),
          label: t("Downloads"),
          action: () => act("open-new-tab", { url: DOWNLOADS_URL }),
        },
        ...(incognito
          ? []
          : [{ icon: <RotateCcw size={14} strokeWidth={2.25} />, label: t("Reopen closed tab"), action: () => act("reopen-closed-tab") }]),
        { icon: <ShieldCheck size={14} strokeWidth={2.25} />, label: t("Site permissions"), action: () => act("open-new-tab", { url: PERMISSIONS_URL }) },
        ...(incognito
          ? []
          : [{ icon: <Library size={14} strokeWidth={2.25} />, label: t("Saved articles"), action: () => act("open-new-tab", { url: SAVED_ARTICLES_URL }) }]),
      ],
    },
    {
      title: t("Page tools"),
      items: [
        { icon: <BookOpen size={14} strokeWidth={2.25} />, label: t("Reading mode"), action: () => act("toggle-reading-mode") },
        { icon: <Camera size={14} strokeWidth={2.25} />, label: t("Take screenshot"), action: () => act("take-screenshot") },
        {
          icon: <ScrollText size={14} strokeWidth={2.25} />,
          label: t("Full-page screenshot"),
          action: () => act("take-full-page-screenshot"),
        },
        // The Insight panel (elements, network, performance, sources) had a
        // listener in App.tsx and nothing anywhere that fired it: it could
        // be closed but never opened.
        { icon: <Code size={14} strokeWidth={2.25} />, label: t("Developer tools"), action: () => act("toggle-insight") },
        // Both act on whichever tab is active, which this webview has no
        // way to know — App.tsx supplies the URL and title, same as the
        // print items above.
        ...(webPage
          ? [
              {
                icon: <ExternalLink size={14} strokeWidth={2.25} />,
                label: t("Open as app"),
                action: () => act("open-as-app"),
              },
              {
                icon: <SquarePlus size={14} strokeWidth={2.25} />,
                label: t("Add desktop shortcut"),
                action: () => act("create-app-shortcut"),
              },
            ]
          : []),
      ],
    },
    {
      title: t("Print"),
      items: [
        { icon: <Printer size={14} strokeWidth={2.25} />, label: t("Print…"), action: () => act("print-page") },
        { icon: <Printer size={14} strokeWidth={2.25} />, label: t("Save as PDF…"), action: () => act("save-as-pdf") },
      ],
    },
    {
      items: [
        { icon: <Settings size={14} strokeWidth={2.25} />, label: t("Settings"), action: () => act("open-new-tab", { url: SETTINGS_URL }) },
        { icon: <Keyboard size={14} strokeWidth={2.25} />, label: t("Keyboard Shortcuts"), action: () => act("open-shortcuts") },
      ],
    },
  ];

  return (
    <div
      ref={panelRef}
      className={styles.menu}
      role="menu"
      data-compact={compact || undefined}
      // The window is sized to the content, so no scrollbar; it only appears
      // when the screen is too short for the whole menu.
      style={{ position: "static", inset: "auto", width: "100%", height: "100%", overflowY: "auto", scrollbarWidth: "none" }}
    >
      <div ref={contentRef} style={{ display: "flow-root" }}>
        {sections.map((section, i) => (
        <div key={i} className={styles.section}>
          {section.title && <span className={styles.sectionTitle}>{section.title}</span>}
          <div className={styles.grid}>
            {section.items.map((item) => (
              <button
                key={item.label}
                className={item.wide ? `${styles.item} ${styles.itemWide}` : styles.item}
                role="menuitem"
                onClick={item.action}
              >
                {item.icon}
                <span className={styles.itemLabel}>{item.label}</span>
              </button>
            ))}
          </div>
            {i < sections.length - 1 && <div className={styles.divider} role="separator" />}
          </div>
        ))}
      </div>
    </div>
  );
}
