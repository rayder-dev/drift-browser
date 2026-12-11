import { useState } from "react";
import {
  BookOpen,
  Bookmark,
  Camera,
  Download,
  Globe,
  History,
  KeyRound,
  Lock,
  LucideIcon,
  Puzzle,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { faviconUrl } from "../../lib/url";
import {
  ADBLOCK_STATS_URL,
  BOOKMARKS_URL,
  DOWNLOADS_URL,
  HIDDEN_URL,
  HISTORY_URL,
  NEW_TAB_URL,
  PERMISSIONS_URL,
  PLUGINS_URL,
  SAVED_ARTICLES_URL,
  SCREENSHOT_URL,
  SETTINGS_URL,
} from "../../lib/ipcApi";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import styles from "./TabCard.module.css";
import driftLogo from "../../assets/drift-logo.png";

const INTERNAL_ICONS: Record<string, LucideIcon> = {
  [HISTORY_URL]: History,
  [BOOKMARKS_URL]: Bookmark,
  [DOWNLOADS_URL]: Download,
  [PLUGINS_URL]: Puzzle,
  [ADBLOCK_STATS_URL]: ShieldCheck,
  [SCREENSHOT_URL]: Camera,
  [PERMISSIONS_URL]: KeyRound,
  [SAVED_ARTICLES_URL]: BookOpen,
  [SETTINGS_URL]: Settings,
  [HIDDEN_URL]: Lock,
};

export function Favicon({
  url,
  size,
  incognito = false,
  iconUrl,
}: {
  url: string;
  size?: number;
  incognito?: boolean;
  iconUrl?: string;
}) {
  const [failedDeclared, setFailedDeclared] = useState(false);
  const [failed, setFailed] = useState(false);
  const declared = incognito || !iconUrl || failedDeclared ? null : iconUrl;
  const src = declared ?? (incognito ? null : faviconUrl(url));

  useResetOnChange(`${url}\u0000${iconUrl ?? ""}`, () => {
    setFailed(false);
    setFailedDeclared(false);
  });

  const box = size === undefined ? "var(--tab-icon-size, 16px)" : `${size}px`;
  const glyph = size === undefined ? "calc(var(--tab-icon-size, 16px) - 2px)" : `${size - 2}px`;

  if (url === NEW_TAB_URL) {
    return (
      <img
        className={styles.favicon}
        style={{ width: box, height: box }}
        src={driftLogo}
        alt=""
        aria-hidden
      />
    );
  }

  const Icon = INTERNAL_ICONS[url] ?? (failed || !src ? Globe : null);
  if (Icon) {
    return (
      <span
        className={styles.faviconFallback}
        style={{ background: "transparent", color: "var(--text-secondary)", width: box, height: box }}
        aria-hidden
      >
        <Icon size={size === undefined ? 14 : size - 2} strokeWidth={2} style={{ width: glyph, height: glyph }} />
      </span>
    );
  }

  return (
    <img
      className={styles.favicon}
      style={{ width: box, height: box }}
      src={src ?? undefined}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => (declared ? setFailedDeclared(true) : setFailed(true))}
    />
  );
}
