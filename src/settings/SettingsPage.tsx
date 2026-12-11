import { useCallback, useEffect, useState } from "react";
import { Info, Settings as SettingsIcon, Sparkles } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { useSettings } from "../hooks/useSettings";
import { TabSettings } from "../components/Settings/TabSettings";
import { WhatsNew } from "../components/Settings/WhatsNew";
import { AboutDrift } from "../components/Settings/AboutDrift";
import { LATEST_CHANGELOG_ID, WHATS_NEW_PAGE } from "../lib/changelog";
import { SettingsCategoryContext } from "../components/Settings/SettingsCategoryContext";
import {
  DEFAULT_CATEGORY,
  isSettingsCategory,
  SETTINGS_CATEGORIES,
} from "../components/Settings/categories";
import styles from "./SettingsPage.module.css";
import { t } from "../i18n";

const ABOUT_PAGE = "about";

function isPage(id: string | null): boolean {
  return id === WHATS_NEW_PAGE || id === ABOUT_PAGE || isSettingsCategory(id);
}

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
    void 0;
  }
  return DEFAULT_CATEGORY;
}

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

export function SettingsPage() {
  const { selection, setSelection, customColors, setCustomColors, ownColors } = useTheme();
  const { settings, patch } = useSettings();
  const [category, setCategory] = useState(initialCategory);
  const [seen, setSeen] = useState(() =>
    initialCategory() === WHATS_NEW_PAGE ? LATEST_CHANGELOG_ID : readSeen(),
  );

  const select = useCallback((next: string) => {
    setCategory(next);
    if (next === WHATS_NEW_PAGE) setSeen(LATEST_CHANGELOG_ID);
    window.location.hash = next;
    try {
      window.localStorage.setItem("settings.category", next);
    } catch {
      void 0;
    }
  }, []);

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

  const showingNew = category === WHATS_NEW_PAGE;
  const showingAbout = category === ABOUT_PAGE;
  useEffect(() => {
    if (!showingNew) return;
    try {
      window.localStorage.setItem(SEEN_KEY, LATEST_CHANGELOG_ID);
    } catch {
      void 0;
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
              aria-current={active ? "page" : undefined}
              className={active ? `${styles.navItem} ${styles.navItemActive}` : styles.navItem}
              onClick={() => select(entry.id)}
            >
              <Icon size={16} strokeWidth={2.25} className={styles.navIcon} />
              {t(entry.label)}
            </button>
          );
        })}

        <button
          type="button"
          aria-current={showingAbout ? "page" : undefined}
          className={
            showingAbout
              ? `${styles.navItem} ${styles.navItemSeparated} ${styles.navItemActive}`
              : `${styles.navItem} ${styles.navItemSeparated}`
          }
          onClick={() => select(ABOUT_PAGE)}
        >
          <Info size={16} strokeWidth={2.25} className={styles.navIcon} />
          {t("About Drift")}
        </button>

        <button
          type="button"
          aria-current={showingNew ? "page" : undefined}
          className={
            showingNew
              ? `${styles.navItem} ${styles.navItemActive}`
              : styles.navItem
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

      <main className={styles.content} key={category}>
        <header className={styles.contentHeader}>
          <h2 className={styles.contentTitle}>
            {showingNew ? t("What’s new") : showingAbout ? t("About Drift") : current ? t(current.label) : t("Settings")}
          </h2>
          {showingNew && <p className={styles.contentBlurb}>{t("What has been added to the browser recently.")}</p>}
          {showingAbout && <p className={styles.contentBlurb}>{t("Which version of the browser this is and what it is built on.")}</p>}
          {!showingNew && !showingAbout && current && <p className={styles.contentBlurb}>{t(current.blurb)}</p>}
        </header>

        <div className={styles.cards}>
          {showingNew ? (
            <WhatsNew />
          ) : showingAbout ? (
            <AboutDrift />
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
