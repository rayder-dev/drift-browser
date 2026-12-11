import { ReactNode, useEffect, useRef } from "react";
import { emitTo } from "@ipc/event";
import {
  Activity,
  BookOpen,
  Camera,
  Code,
  Download,
  ExternalLink,
  History,
  Info,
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
} from "../../lib/ipcApi";
import { useDownloadDot } from "../../lib/downloadActivity";
import styles from "../../components/Toolbar/OverflowMenu.module.css";
import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

interface MenuItem {
  icon: ReactNode;
  label: string;
  action: () => void;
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

export function OverflowMenuPanel({
  webPage = true,
  incognito = false,
  compact = false,
}: {
  webPage?: boolean;
  incognito?: boolean;
  compact?: boolean;
}) {
  const downloadDot = useDownloadDot();
  const panelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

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
        },
        ...(incognito
          ? []
          : [{ icon: <RotateCcw size={14} strokeWidth={2.25} />, label: t("Reopen closed tab"), action: () => act("reopen-closed-tab") }]),
      ],
    },
    {
      title: t("Library"),
      items: [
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
              {downloadDot !== "none" && <span className={`${styles.downloadDot} ${downloadDot === "done" ? styles.downloadDotDone : ""} ${downloadDot === "error" ? styles.downloadDotError : ""}`} />}
            </span>
          ),
          label: t("Downloads"),
          action: () => act("open-new-tab", { url: DOWNLOADS_URL }),
        },
        ...(incognito
          ? []
          : [{ icon: <Library size={14} strokeWidth={2.25} />, label: t("Saved articles"), action: () => act("open-new-tab", { url: SAVED_ARTICLES_URL }) }]),
      ],
    },
    {
      title: t("Site"),
      items: [
        ...(webPage
          ? [{ icon: <Info size={14} strokeWidth={2.25} />, label: t("About this site"), action: () => act("open-site-info") }]
          : []),
        { icon: <ShieldCheck size={14} strokeWidth={2.25} />, label: t("Site permissions"), action: () => act("open-new-tab", { url: PERMISSIONS_URL }) },
        { icon: <BookOpen size={14} strokeWidth={2.25} />, label: t("Reading mode"), action: () => act("toggle-reading-mode") },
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
      title: t("Screenshots and print"),
      items: [
        { icon: <Camera size={14} strokeWidth={2.25} />, label: t("Take screenshot"), action: () => act("take-area-screenshot") },
        {
          icon: <ScrollText size={14} strokeWidth={2.25} />,
          label: t("Full-page screenshot"),
          action: () => act("take-full-page-screenshot"),
        },
        { icon: <Printer size={14} strokeWidth={2.25} />, label: t("Print…"), action: () => act("print-page") },
        { icon: <Printer size={14} strokeWidth={2.25} />, label: t("Save as PDF…"), action: () => act("save-as-pdf") },
      ],
    },
    {
      items: [
        { icon: <Settings size={14} strokeWidth={2.25} />, label: t("Settings"), action: () => act("open-new-tab", { url: SETTINGS_URL }) },
        { icon: <Keyboard size={14} strokeWidth={2.25} />, label: t("Keyboard Shortcuts"), action: () => act("open-shortcuts") },
        { icon: <Activity size={14} strokeWidth={2.25} />, label: t("Task manager"), action: () => act("open-task-manager") },
        { icon: <Code size={14} strokeWidth={2.25} />, label: t("Developer tools"), action: () => act("toggle-insight") },
      ],
    },
  ];

  return (
    <div
      ref={panelRef}
      className={styles.menu}
      role="menu"
      data-compact={compact || undefined}
      style={{ position: "static", inset: "auto", width: "100%", height: "100%", overflowY: "auto", scrollbarWidth: "none" }}
    >
      <div ref={contentRef} style={{ display: "flow-root" }}>
        {sections.map((section, i) => (
        <div key={i} className={styles.section}>
          {section.title && <span className={styles.sectionTitle}>{section.title}</span>}
          <div className={styles.grid}>
            {section.items.map((item, index) => (
              <button
                key={item.label}
                className={item.wide || (section.items.length % 2 === 1 && index === section.items.length - 1) ? `${styles.item} ${styles.itemWide}` : styles.item}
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
