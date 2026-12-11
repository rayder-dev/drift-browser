import type { CSSProperties, ReactNode } from "react";
import {
  AlertTriangle,
  Clock,
  Cookie,
  Download,
  Home,
  Lock,
  LockOpen,
  Moon,
  MousePointerClick,
  RotateCw,
  Shield,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { Settings } from "../../lib/ipcApi";
import styles from "./SettingPreview.module.css";

export type PreviewKind =
  | "showFullUrl"
  | "selectUrlOnClick"
  | "searchSuggestions"
  | "bookmarksBar"
  | "compactUi"
  | "homeButton"
  | "downloadsButton"
  | "tabCloseButton"
  | "tabShape"
  | "minTabWidth"
  | "verticalTabs"
  | "sidebarWidth"
  | "newTabNextToCurrent"
  | "focusNewBlankTab"
  | "focusTabFromLink"
  | "ctrlTabRecent"
  | "middleClickCloses"
  | "closeWindowOnLastTab"
  | "previews"
  | "previewWidth"
  | "previewUrl"
  | "previewMemory"
  | "audioStatus"
  | "previewSpeed"
  | "autoRefreshPreviews"
  | "suspendTabs"
  | "suspendAfter"
  | "suspendMemoryPressure"
  | "minimumFontSize"
  | "defaultZoom"
  | "httpsOnly"
  | "phishing"
  | "cookieBanners"
  | "autoplay"
  | "adblock";

export function SettingPreview({ kind, settings }: { kind: PreviewKind; settings: Settings }) {
  return (
    <span className={styles.frame} data-shape={settings.tabShape ?? "rounded"} aria-hidden>
      {render(kind, settings)}
    </span>
  );
}

function render(kind: PreviewKind, s: Settings): ReactNode {
  switch (kind) {
    case "showFullUrl":
      return (
        <MiniBrowser
          s={s}
          focus="address"
          address={s.showFullUrl ? "https://example.com/news/today" : "example.com"}
        />
      );
    case "selectUrlOnClick":
      return <MiniBrowser s={s} focus="address" addressSelected={s.selectUrlOnClick} />;
    case "searchSuggestions":
      return <MiniBrowser s={s} focus="address" suggestions={s.searchSuggestionsEnabled} />;
    case "httpsOnly":
      return <MiniBrowser s={s} focus="address" insecure={!s.httpsOnlyMode} />;
    case "bookmarksBar":
      return <MiniBrowser s={s} focus="bookmarks" />;
    case "compactUi":
      return <MiniBrowser s={s} focus="toolbar" />;
    case "homeButton":
      return <MiniBrowser s={s} focus="home" />;
    case "downloadsButton":
      return <MiniBrowser s={s} focus="downloads" />;
    case "verticalTabs":
    case "sidebarWidth":
      return <MiniBrowser s={s} focus="tabs" />;

    case "tabCloseButton":
    case "tabShape":
      return <MiniStrip s={s} tabs={["A", "B", "C"]} active={1} />;
    case "minTabWidth":
      return (
        <MiniStrip s={s} tabs={["A", "B", "C", "D", "E", "F", "G", "H"]} active={2} width={s.minTabWidth} />
      );
    case "newTabNextToCurrent":
      return (
        <MiniStrip
          s={s}
          tabs={s.openNewTabNextToCurrent ? ["A", "B", "+", "C"] : ["A", "B", "C", "+"]}
          active={1}
          fresh={s.openNewTabNextToCurrent ? 2 : 3}
        />
      );
    case "focusNewBlankTab":
      return <MiniStrip s={s} tabs={["A", "B", "+"]} active={s.focusNewBlankTab ? 2 : 1} fresh={2} />;
    case "focusTabFromLink":
      return <MiniStrip s={s} tabs={["A", "B", "↗"]} active={s.focusTabOpenedFromLink ? 2 : 1} fresh={2} />;
    case "ctrlTabRecent":
      return <CtrlTabOrder recent={s.ctrlTabRecentOrder} />;
    case "middleClickCloses":
      return <MiddleClick on={s.middleClickClosesTab} />;
    case "closeWindowOnLastTab":
      return <LastTab closesWindow={s.closeWindowOnLastTab} />;

    case "previews":
    case "previewWidth":
    case "previewUrl":
    case "previewMemory":
    case "audioStatus":
    case "previewSpeed":
    case "autoRefreshPreviews":
      return <TabPreview s={s} focus={kind} />;

    case "suspendTabs":
      return <Suspended on={s.suspendInactiveTabs} />;
    case "suspendAfter":
      return <Suspended on={s.suspendInactiveTabs} minutes={s.suspendAfterMinutes} />;
    case "suspendMemoryPressure":
      return <Suspended on={s.suspendUnderMemoryPressure} pressure />;

    case "minimumFontSize":
      return <FontFloor size={s.minimumFontSize} />;
    case "defaultZoom":
      return <MiniPage zoom={Math.round(s.defaultZoom * 100)} />;
    case "phishing":
      return <Phishing on={s.phishingProtectionEnabled} />;
    case "cookieBanners":
      return <MiniPage banner={!s.blockCookieBanners} badge={s.blockCookieBanners ? <Cookie size={9} /> : null} />;
    case "autoplay":
      return <Autoplay blocked={s.blockAutoplay} />;
    case "adblock":
      return <MiniPage ads={!s.adblockEnabled} badge={s.adblockEnabled ? <Shield size={9} /> : null} />;
  }
}

type BrowserFocus = "address" | "bookmarks" | "toolbar" | "home" | "downloads" | "tabs";

function MiniBrowser({
  s,
  focus,
  address = "example.com",
  addressSelected = false,
  suggestions = false,
  insecure = false,
}: {
  s: Settings;
  focus: BrowserFocus;
  address?: string;
  addressSelected?: boolean;
  suggestions?: boolean;
  insecure?: boolean;
}) {
  const vertical = s.tabLayout === "vertical";
  const sidebar = Math.round((s.sidebarWidth / 1000) * 132);
  const ring = (part: BrowserFocus) => (focus === part ? styles.focus : "");

  const tabs = (
    <span
      className={`${styles.tabs} ${vertical ? styles.tabsVertical : ""} ${ring("tabs")}`}
      style={vertical ? { width: sidebar } : undefined}
    >
      {[0, 1, 2].map((i) => (
        <span key={i} className={`${styles.miniTab} ${i === 0 ? styles.miniTabActive : ""}`} />
      ))}
    </span>
  );

  return (
    <span className={`${styles.browser} ${vertical ? styles.browserVertical : ""}`}>
      {vertical && tabs}
      <span className={styles.browserMain}>
        {!vertical && tabs}
        <span className={`${styles.toolbar} ${s.compactUi ? styles.toolbarCompact : ""} ${ring("toolbar")}`}>
          <span className={styles.navDot} />
          <span className={styles.navDot} />
          {s.showHomeButton ? (
            <span className={`${styles.toolIcon} ${ring("home")}`}>
              <Home size={7} strokeWidth={2.5} />
            </span>
          ) : (
            focus === "home" && <span className={`${styles.toolIcon} ${styles.gone}`} />
          )}
          <span className={`${styles.address} ${ring("address")}`}>
            {insecure ? (
              <LockOpen size={6} strokeWidth={2.5} className={styles.insecure} />
            ) : (
              <Lock size={6} strokeWidth={2.5} />
            )}
            <span className={addressSelected ? styles.selected : undefined}>
              {insecure ? address.replace(/^https?:\/\//, "http://") : address}
            </span>
          </span>
          {s.showDownloadsButton ? (
            <span className={`${styles.toolIcon} ${ring("downloads")}`}>
              <Download size={7} strokeWidth={2.5} />
            </span>
          ) : (
            focus === "downloads" && <span className={`${styles.toolIcon} ${styles.gone}`} />
          )}
        </span>
        {s.showBookmarksBar ? (
          <span className={`${styles.bookmarks} ${ring("bookmarks")}`}>
            <span />
            <span />
            <span />
          </span>
        ) : (
          focus === "bookmarks" && <span className={`${styles.bookmarks} ${styles.gone}`} />
        )}
        <span className={styles.page}>
          {suggestions && (
            <span className={styles.suggestions}>
              <span />
              <span />
              <span />
            </span>
          )}
          <PageLines />
        </span>
      </span>
    </span>
  );
}

function PageLines() {
  return (
    <span className={styles.lines}>
      <span style={{ width: "70%" }} />
      <span style={{ width: "90%" }} />
      <span style={{ width: "55%" }} />
    </span>
  );
}

function MiniStrip({
  s,
  tabs,
  active,
  fresh,
  width,
}: {
  s: Settings;
  tabs: string[];
  active: number;
  fresh?: number;
  width?: number;
}) {
  const scaled = width ? Math.max(8, Math.round((width / 800) * 132)) : undefined;
  return (
    <span className={`${styles.strip} ${width ? styles.stripScroll : ""}`}>
      {tabs.map((label, i) => {
        const isActive = i === active;
        const showClose = s.tabCloseButton === "always" || (s.tabCloseButton === "hover" && isActive);
        const style: CSSProperties | undefined = scaled ? { flex: `0 0 ${scaled}px` } : undefined;
        return (
          <span
            key={`${label}-${i}`}
            className={`${styles.stripTab} ${isActive ? styles.stripTabActive : ""} ${i === fresh ? styles.fresh : ""}`}
            style={style}
          >
            <span className={styles.stripLabel}>{label}</span>
            {showClose && !width && <span className={styles.stripClose}>×</span>}
          </span>
        );
      })}
    </span>
  );
}

function CtrlTabOrder({ recent }: { recent: boolean }) {
  const order = recent ? ["2", "", "1", "3"] : ["", "", "1", "2"];
  return (
    <span className={styles.strip}>
      {["A", "B", "C", "D"].map((label, i) => (
        <span key={label} className={`${styles.stripTab} ${i === 1 ? styles.stripTabActive : ""}`}>
          <span className={styles.stripLabel}>{label}</span>
          {order[i] && <span className={styles.step}>{order[i]}</span>}
        </span>
      ))}
    </span>
  );
}

function MiddleClick({ on }: { on: boolean }) {
  return (
    <span className={styles.row}>
      <span className={`${styles.stripTab} ${styles.stripTabActive} ${on ? styles.closing : ""}`}>
        <span className={styles.stripLabel}>A</span>
      </span>
      <MousePointerClick size={12} className={on ? styles.accentIcon : styles.mutedIcon} />
      {on && <span className={styles.closedMark}>×</span>}
    </span>
  );
}

function LastTab({ closesWindow }: { closesWindow: boolean }) {
  return (
    <span className={styles.row}>
      <span className={styles.window}>
        <span className={`${styles.stripTab} ${styles.stripTabActive} ${styles.closing}`}>
          <span className={styles.stripLabel}>A</span>
        </span>
      </span>
      <span className={styles.arrow}>→</span>
      {closesWindow ? (
        <span className={`${styles.window} ${styles.windowGone}`} />
      ) : (
        <span className={styles.window}>
          <span className={`${styles.stripTab} ${styles.stripTabActive} ${styles.fresh}`}>
            <span className={styles.stripLabel}>+</span>
          </span>
        </span>
      )}
    </span>
  );
}

function TabPreview({ s, focus }: { s: Settings; focus: PreviewKind }) {
  const width = Math.round(40 + ((s.previewWidth - 160) / 260) * 80);
  return (
    <span className={styles.previewWrap}>
      <span className={styles.strip}>
        <span className={`${styles.stripTab} ${styles.stripTabActive}`}>
          <span className={styles.stripLabel}>A</span>
          {s.showAudioStatus && (
            <Volume2 size={7} className={focus === "audioStatus" ? styles.accentIcon : undefined} />
          )}
        </span>
        <span className={styles.stripTab}>
          <span className={styles.stripLabel}>B</span>
        </span>
      </span>
      {s.previewsEnabled && (
        <span
          key={s.previewAnimationSpeedMs}
          className={`${styles.card} ${focus === "previewSpeed" ? styles.cardAnimated : ""} ${
            focus === "previewWidth" ? styles.focus : ""
          }`}
          style={{ width, ["--speed" as string]: `${s.previewAnimationSpeedMs}ms` }}
        >
          <span className={styles.cardShot}>
            {s.autoRefreshPreviews && focus === "autoRefreshPreviews" && (
              <RotateCw size={8} className={styles.refresh} />
            )}
          </span>
          {s.showUrlInPreview && (
            <span className={`${styles.cardLine} ${focus === "previewUrl" ? styles.focus : ""}`}>example.com</span>
          )}
          {s.showMemoryUsage && (
            <span className={`${styles.cardLine} ${focus === "previewMemory" ? styles.focus : ""}`}>
              120 MB · 2%
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function Suspended({ on, minutes, pressure }: { on: boolean; minutes?: number; pressure?: boolean }) {
  return (
    <span className={styles.stack}>
      <span className={styles.strip}>
        {["A", "B", "C"].map((label, i) => {
          const asleep = on && i !== 0;
          return (
            <span
              key={label}
              className={`${styles.stripTab} ${i === 0 ? styles.stripTabActive : ""} ${asleep ? styles.asleep : ""}`}
            >
              <span className={styles.stripLabel}>{label}</span>
              {asleep && <Moon size={7} />}
            </span>
          );
        })}
      </span>
      {minutes !== undefined && (
        <span className={styles.caption}>
          <Clock size={8} /> {minutes}′
        </span>
      )}
      {pressure && (
        <span className={styles.gauge}>
          <span style={{ width: on ? "88%" : "60%" }} />
        </span>
      )}
    </span>
  );
}

function MiniPage({
  dark = false,
  zoom = 100,
  banner = false,
  ads = false,
  badge = null,
}: {
  dark?: boolean;
  zoom?: number;
  banner?: boolean;
  ads?: boolean;
  badge?: ReactNode;
}) {
  return (
    <span className={`${styles.sitePage} ${dark ? styles.sitePageDark : ""}`}>
      <span className={styles.siteContent} style={{ transform: `scale(${zoom / 100})` }}>
        <span className={styles.siteTitle} />
        <PageLines />
        {ads && (
          <span className={styles.ads}>
            <span>AD</span>
            <span>AD</span>
          </span>
        )}
      </span>
      {banner && (
        <span className={styles.banner}>
          <Cookie size={7} />
          <span className={styles.bannerButton} />
        </span>
      )}
      {badge && <span className={styles.badge}>{badge}</span>}
      {zoom !== 100 && <span className={styles.zoomLabel}>{zoom}%</span>}
    </span>
  );
}


function FontFloor({ size }: { size: number }) {
  const shown = Math.max(6, size);
  return (
    <span className={styles.sitePage}>
      <span className={styles.fontSample} style={{ fontSize: Math.min(shown, 22) }}>
        Aa
      </span>
      <span className={styles.zoomLabel}>{size === 0 ? "–" : `${size}px`}</span>
    </span>
  );
}

function Phishing({ on }: { on: boolean }) {
  return on ? (
    <span className={`${styles.sitePage} ${styles.warningPage}`}>
      <AlertTriangle size={14} />
    </span>
  ) : (
    <MiniPage />
  );
}

function Autoplay({ blocked }: { blocked: boolean }) {
  return (
    <span className={styles.sitePage}>
      <span className={styles.video}>▶</span>
      <span className={styles.badge}>
        {blocked ? <VolumeX size={9} /> : <Volume2 size={9} className={styles.loud} />}
      </span>
    </span>
  );
}
