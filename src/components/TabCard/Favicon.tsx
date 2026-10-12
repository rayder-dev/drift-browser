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
} from "../../lib/tauriApi";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import styles from "./TabCard.module.css";
import driftLogo from "../../assets/drift-logo.png";

/**
 * A site's favicon, falling back to a plain globe.
 *
 * `incognito` suppresses the network fetch entirely. The favicon is an
 * `<img>` in the *chrome* document, which lives in the default WebView2
 * profile — not the per-profile (and for incognito, throwaway) one the tab's
 * own webview uses. Rendering one for an incognito tab therefore made a
 * request to that site from the ordinary, persistent context: the tab strip
 * was quietly announcing every incognito host to its own server, from
 * outside the isolation the tab exists to provide.
 *
 * For ordinary tabs the fetch stays, but with two limits: `no-referrer` so
 * the request never carries the chrome page's own URL, and `lazy` so a long
 * list (the Bookmarks page, the New Tab grid) only contacts the sites whose
 * rows are actually on screen instead of every entry the moment it opens.
 */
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
  /** In pixels. Left out in a tab, whose icon takes `--tab-icon-size` from
   * the tab it sits in (TabBar.module.css): the tab strip's rows run from 20 to
   * 30px depending on the shape and the compact interface, and a fixed 16px
   * icon touched the edges of the shorter ones. */
  size?: number;
  incognito?: boolean;
  /** The icon the page itself declared, when known (open tabs — see
   * `tab-favicon` in TabSystemContext). Tried before `/favicon.ico`. */
  iconUrl?: string;
}) {
  const [failedDeclared, setFailedDeclared] = useState(false);
  const [failed, setFailed] = useState(false);
  const declared = incognito || !iconUrl || failedDeclared ? null : iconUrl;
  const src = declared ?? (incognito ? null : faviconUrl(url));

  // Cleared on every navigation, not just set once: a component instance can
  // stay mounted across a tab's navigations (same id, `url` just changes),
  // and without this, one site's missing/broken favicon latched `failed` on
  // and every later site visited in that same tab showed the fallback
  // forever — including ones with a perfectly good favicon.
  useResetOnChange(`${url}\u0000${iconUrl ?? ""}`, () => {
    setFailed(false);
    setFailedDeclared(false);
  });

  // The same box for every kind of icon, so a site's own icon, a browser
  // page's glyph and the new tab's mark are one size in one tab.
  const box = size === undefined ? "var(--tab-icon-size, 16px)" : `${size}px`;
  const glyph = size === undefined ? "calc(var(--tab-icon-size, 16px) - 2px)" : `${size - 2}px`;

  // The browser's own pages have no favicon to fetch, and a site without one
  // used to get a coloured tile with its first letter — an "N" for the New
  // Tab page, a "B" for Bookmarks, a red "?" for a blank page. Letters say
  // nothing at a glance; each page gets the icon its toolbar button or menu
  // item already uses, and an unknown site a neutral globe.
  // The New Tab page is the browser's own front door, so it carries the
  // browser's own mark rather than a generic grid glyph.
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
        // The fallback tile's white glyph assumes a coloured tile behind it;
        // on a transparent one it has to take the theme's text colour.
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
      // A declared icon that won't load falls back to `/favicon.ico`, and
      // only that failing gives the globe.
      onError={() => (declared ? setFailedDeclared(true) : setFailed(true))}
    />
  );
}
