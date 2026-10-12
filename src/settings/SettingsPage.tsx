import { useCallback, useEffect, useState } from "react";
import { Settings as SettingsIcon, Sparkles } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { useSettings } from "../hooks/useSettings";
import { TabSettings } from "../components/Settings/TabSettings";
import { WhatsNew } from "../components/Settings/WhatsNew";
import { LATEST_CHANGELOG_ID, WHATS_NEW_PAGE } from "../lib/changelog";
import { SettingsCategoryContext } from "../components/Settings/SettingsCategoryContext";
import {
  DEFAULT_CATEGORY,
  isSettingsCategory,
  SETTINGS_CATEGORIES,
} from "../components/Settings/categories";
import styles from "./SettingsPage.module.css";
import { t } from "../i18n";

/** The page that was open last, or the one named in the address.
 *
 * The address wins: `browser://settings#privacy` has to land on Privacy
 * whoever sent the link, which is the whole reason the selection is written
 * into the hash at all. Falls back to what this profile was last looking at,
 * so reopening settings continues where it left off rather than sending
 * everyone back to the top of the list.
 */
/** A page of the sidebar: one of the settings groups, or the list of what is new. */
function isPage(id: string | null): boolean {
  return id === WHATS_NEW_PAGE || isSettingsCategory(id);
}

/** What the last-opened "What's new" listed, so the sidebar dot knows whether
 * there is anything the person has not looked at. */
const SEEN_KEY = "settings.whatsNewSeen";
function readSeen(): string | null {
  try {
    return window.localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

function initialCategory(): string {
  const fromHash = window.location.hash.replace(/^#/, "");
  if (isPage(fromHash)) return fromHash;
  try {
    const remembered = window.localStorage.getItem("settings.category");
    if (isPage(remembered)) return remembered as string;
  } catch {
    // Storage walled off; the default is fine.
  }
  return DEFAULT_CATEGORY;
}

/**
 * The gear at the top of the sidebar, for fun: a click spins it a full turn and
 * eases it to a stop. Clicks while it is still turning stack, so it can be
 * flicked again and again and goes round faster each time.
 *
 * The angle only ever grows and the turn is a CSS transition to it, so a second
 * click retargets the movement in flight instead of restarting it (which would
 * snap the gear back). Under "reduce motion" theme.css shortens every
 * transition to nothing, so it simply turns without the motion.
 */
function SpinningGear() {
  const [angle, setAngle] = useState(0);
  return (
    <button
      type="button"
      className={styles.gear}
      aria-label={t("Settings")}
      onClick={() => setAngle((turned) => turned + 360)}
    >
      <SettingsIcon
        size={18}
        strokeWidth={2.25}
        className={styles.brandIcon}
        style={{ transform: `rotate(${angle}deg)` }}
      />
    </button>
  );
}

// Settings used to be a floating modal over the chrome (the old
// SettingsPanel). It's a full internal page now — `browser://settings`,
// opened as an ordinary tab like History or Site Permissions — so it can be
// kept open alongside browsing, and so its own state comes straight from
// `useSettings` instead of the main window's TabSystem context (this
// document is a separate webview and has no access to that).
//
// The groups themselves live in `TabSettings`, each wrapped in a `Group`
// that renders only on its own page — see `components/Settings/categories`.
export function SettingsPage() {
  // This page owns the theme for its webview anyway (every internal page
  // calls useTheme); handing its selection to the Appearance card is what
  // lets the theme be picked here and not only from the toolbar.
  const { selection, setSelection, customColors, setCustomColors, ownColors } = useTheme();
  const { settings, patch } = useSettings();
  const [category, setCategory] = useState(initialCategory);
  // The dot beside "What's new" is lit until the list has been opened. Opening
  // it, by the sidebar, a link or Back, is what puts it out.
  const [seen, setSeen] = useState(() =>
    initialCategory() === WHATS_NEW_PAGE ? LATEST_CHANGELOG_ID : readSeen(),
  );

  const select = useCallback((next: string) => {
    setCategory(next);
    if (next === WHATS_NEW_PAGE) setSeen(LATEST_CHANGELOG_ID);
    // Recorded in the address as well as remembered, so Back/Forward and a
    // copied link both do what they look like they will.
    window.location.hash = next;
    try {
      window.localStorage.setItem("settings.category", next);
    } catch {
      // Not being able to remember it is no reason not to switch.
    }
  }, []);

  // The address bar can be typed into while the page is open, and the back
  // button moves through hashes without reloading anything.
  useEffect(() => {
    const onHashChange = () => {
      const fromHash = window.location.hash.replace(/^#/, "");
      if (!isPage(fromHash)) return;
      setCategory(fromHash);
      if (fromHash === WHATS_NEW_PAGE) setSeen(LATEST_CHANGELOG_ID);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const current = SETTINGS_CATEGORIES.find((entry) => entry.id === category);

  // Opening the list is what marks it seen: nothing announces it, and the dot
  // beside it goes out once it has been looked at.
  const showingNew = category === WHATS_NEW_PAGE;
  useEffect(() => {
    if (!showingNew) return;
    try {
      window.localStorage.setItem(SEEN_KEY, LATEST_CHANGELOG_ID);
    } catch {
      // Not being able to remember it only means the dot stays.
    }
  }, [showingNew]);

  return (
    <div className={styles.page}>
      <nav className={styles.sidebar} aria-label={t("Settings sections")}>
        <div className={styles.brand}>
          <SpinningGear />
          <h1 className={styles.title}>{t("Settings")}</h1>
        </div>

        {SETTINGS_CATEGORIES.map((entry) => {
          const Icon = entry.icon;
          const active = entry.id === category;
          return (
            <button
              key={entry.id}
              type="button"
              // A tab list in everything but name: one of these is in
              // effect at a time, and a screen reader should hear which.
              aria-current={active ? "page" : undefined}
              className={active ? `${styles.navItem} ${styles.navItemActive}` : styles.navItem}
              onClick={() => select(entry.id)}
            >
              <Icon size={16} strokeWidth={2.25} className={styles.navIcon} />
              {t(entry.label)}
            </button>
          );
        })}

        {/* What has been added, as a page of its own at the foot of the list:
            not a pop-up and not a banner, only a small dot until it has been
            opened once after something new arrives. */}
        <button
          type="button"
          aria-current={showingNew ? "page" : undefined}
          className={
            showingNew
              ? `${styles.navItem} ${styles.navItemSeparated} ${styles.navItemActive}`
              : `${styles.navItem} ${styles.navItemSeparated}`
          }
          onClick={() => select(WHATS_NEW_PAGE)}
        >
          <Sparkles size={16} strokeWidth={2.25} className={styles.navIcon} />
          {t("What’s new")}
          {seen !== LATEST_CHANGELOG_ID && !showingNew && (
            <span className={styles.navDot} role="img" aria-label={t("Something new")} />
          )}
        </button>
      </nav>

      {/* Keyed by category so switching sections is a switch: React builds
          the new pane rather than swapping the old one's contents, which
          both restarts the entrance below and starts the reader at the top
          of the section they just asked for instead of wherever they had
          scrolled the last one. */}
      <main className={styles.content} key={category}>
        <header className={styles.contentHeader}>
          <h2 className={styles.contentTitle}>
            {showingNew ? t("What’s new") : current ? t(current.label) : t("Settings")}
          </h2>
          {showingNew && <p className={styles.contentBlurb}>{t("What has been added to the browser recently.")}</p>}
          {!showingNew && current && <p className={styles.contentBlurb}>{t(current.blurb)}</p>}
        </header>

        <div className={styles.cards}>
          {showingNew ? (
            <WhatsNew />
          ) : (
            <SettingsCategoryContext.Provider value={category}>
              <TabSettings
                settings={settings}
                patchSettings={patch}
                theme={{ selection, setSelection, customColors, setCustomColors, ownColors }}
              />
            </SettingsCategoryContext.Provider>
          )}
        </div>
      </main>
    </div>
  );
}
