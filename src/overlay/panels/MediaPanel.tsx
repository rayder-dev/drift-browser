import { useCallback, useEffect, useRef, useState } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { listen } from "../../lib/events";
import { ChevronDown, Pause, Play, RotateCcw, Volume1, Volume2, VolumeX } from "lucide-react";
import {
  AudibleTab,
  getTabMediaSettings,
  hideOverlay,
  listAudibleTabs,
  resizeOverlay,
  setTabMuted,
  setTabPlaybackRate,
  setTabPlaying,
  setTabVolume,
  TabMediaSettings,
} from "../../lib/tauriApi";
import { Favicon } from "../../components/TabCard/Favicon";
import { MEDIA_MAX_ROWS, MEDIA_PANEL_WIDTH, mediaPanelHeight } from "../../lib/mediaPanelLayout";

/** How long the window takes to stretch when the controls open or close. */
const RESIZE_MS = 160;
import styles from "./MediaPanel.module.css";

import { getUiLanguage, t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

/** The speeds worth having as buttons. Anything finer is a slider nobody can
 * hit accurately, and these are the steps every video player already offers. */
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

function sameRate(a: number, b: number) {
  return Math.abs(a - b) < 0.001;
}

/**
 * Speed and volume for one tab, opened from its row.
 *
 * Folded away by default: the panel's job is "what is making noise and where",
 * and putting six speed buttons and a slider on every row would bury that
 * under controls most people open this for once.
 *
 * The values are read from Rust when the row is expanded rather than listed
 * with the tabs, because `list_audible_tabs` is re-read on every audio event
 * — several times a second on a playing video — and carrying two more fields
 * through all of that to render them almost never is the wrong trade.
 */
function MediaControls({
  tabId,
  muted,
  onToggleMuted,
  onModifiedChange,
}: {
  tabId: string;
  muted: boolean;
  onToggleMuted: () => void;
  /** Reported upward because the "Reset" button's presence changes how tall
   *  the panel has to be, and only the parent can resize the window. */
  onModifiedChange: (modified: boolean) => void;
}) {
  const [settings, setSettings] = useState<TabMediaSettings | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getTabMediaSettings(tabId).then((value) => {
      if (!cancelled) setSettings(value);
    });
    return () => {
      cancelled = true;
    };
  }, [tabId]);

  // Until it arrives, show the neutral position rather than an empty row that
  // jumps when the answer lands.
  const rate = settings?.rate ?? 1;
  const volume = settings?.volume ?? 1;
  const modified = !sameRate(rate, 1) || volume < 0.999;

  useEffect(() => {
    onModifiedChange(modified);
  }, [modified, onModifiedChange]);

  function chooseRate(next: number) {
    setSettings((prev) => ({ rate: next, volume: prev?.volume ?? null }));
    // 1 is stored as "no choice", so a tab set back to normal speed stops
    // being one the ad-skipper has to ask about — see media_control.rs.
    void setTabPlaybackRate(tabId, sameRate(next, 1) ? null : next);
  }

  function chooseVolume(next: number) {
    setSettings((prev) => ({ rate: prev?.rate ?? null, volume: next }));
    void setTabVolume(tabId, next >= 0.999 ? null : next);
  }

  function reset() {
    setSettings({ rate: 1, volume: 1 });
    void setTabPlaybackRate(tabId, null);
    void setTabVolume(tabId, null);
  }

  const VolumeIcon = muted ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div className={styles.controls}>
      {/* No "Speed" heading: the row is six buttons reading 0.5×…2×, which
          says what it is more directly than a label above it could, and the
          heading's value readout only repeated whichever segment was already
          lit. Same for volume — the slider carries its own percentage. */}
      <div className={styles.segments} role="group" aria-label={t("Playback speed")}>
        {RATES.map((value) => {
          const active = sameRate(rate, value);
          return (
            <button
              key={value}
              type="button"
              className={`${styles.segment} ${active ? styles.segmentActive : ""}`}
              aria-pressed={active}
              onClick={() => chooseRate(value)}
            >
              {value.toLocaleString(getUiLanguage())}×
            </button>
          );
        })}
      </div>

      <div className={styles.sliderRow}>
        <button
          type="button"
          className={styles.sliderIcon}
          data-active={muted || undefined}
          title={muted ? t("Unmute this tab") : t("Mute this tab")}
          aria-label={muted ? t("Unmute this tab") : t("Mute this tab")}
          onClick={onToggleMuted}
        >
          <VolumeIcon size={14} strokeWidth={2.25} />
        </button>
        <input
          type="range"
          className={styles.slider}
          min={0}
          max={1}
          step={0.01}
          value={volume}
          aria-label={t("Volume")}
          // Feeds the track's fill gradient — see the stylesheet.
          style={{ ["--fill" as string]: `${volume * 100}%` }}
          onChange={(e) => chooseVolume(Number(e.target.value))}
        />
        <span className={styles.sliderValue}>{muted ? "–" : `${Math.round(volume * 100)}%`}</span>
      </div>

      {modified && (
        <button type="button" className={styles.reset} onClick={reset}>
          <RotateCcw size={11} strokeWidth={2.5} style={{ verticalAlign: -1, marginRight: 4 }} />
          {t("Reset")}
        </button>
      )}
    </div>
  );
}

/**
 * Every tab making sound, in one place: what is playing, which of them is
 * muted, and a way to reach the tab it is coming from.
 *
 * The list comes from Rust (`list_audible_tabs`) rather than from the tab
 * strip's own state, because this renders in the overlay webview — a
 * different document from the chrome, with no access to TabSystemContext.
 * It is re-read on every `tab-audio-changed`, which is also what a pause
 * started from here comes back as: this panel never writes down what it
 * thinks it did, so what it shows is always what the pages actually report.
 */
export function MediaPanel() {
  const [tabs, setTabs] = useState<AudibleTab[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  // Whether the expanded row is showing its "Reset" button — see
  // `mediaPanelHeight`.
  const [showsReset, setShowsReset] = useState(false);

  const refresh = useCallback(() => {
    void listAudibleTabs().then(setTabs);
  }, []);

  useEffect(() => {
    refresh();
    const unlisten = listen("tab-audio-changed", refresh);
    // Muting from the tab strip or its menu changes the row too, and sends no
    // audio event: the panel kept showing the tab as audible.
    const unlistenMuted = listen("tab-muted-changed", refresh);
    return () => {
      void unlisten.then((fn) => fn());
      void unlistenMuted.then((fn) => fn());
    };
  }, [refresh]);

  // The overlay is a real OS window sized when it opened, so expanding a row
  // has to grow the window too. Without this the controls opened *behind* the
  // panel's own edge: the list scrolled instead, and the volume slider sat
  // half-clipped below the bottom border.
  //
  // Stepped over a few frames rather than set in one go: the window itself is
  // what grows, and a single jump read as the controls popping in on a panel
  // that had not made room yet. The first size is applied outright.
  const heightRef = useRef<number | null>(null);
  const frameRef = useRef(0);
  useEffect(() => {
    const target = mediaPanelHeight(tabs.length, expanded !== null, showsReset);
    const from = heightRef.current;
    cancelAnimationFrame(frameRef.current);
    if (from === null || from === target) {
      heightRef.current = target;
      void resizeOverlay(MEDIA_PANEL_WIDTH, target).catch(() => {});
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const p = Math.min((now - start) / RESIZE_MS, 1);
      const eased = 1 - (1 - p) * (1 - p) * (1 - p);
      const h = Math.round(from + (target - from) * eased);
      heightRef.current = h;
      void resizeOverlay(MEDIA_PANEL_WIDTH, h).catch(() => {});
      if (p < 1) frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frameRef.current);
  }, [expanded, tabs.length, showsReset]);

  function togglePlaying(tab: AudibleTab) {
    // Optimistic, then corrected by the page's own report: the round trip
    // through the document's `pause`/`play` event is a whole frame or two,
    // and a button that does nothing for that long reads as broken.
    setTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, playing: !tab.playing } : t)));
    void setTabPlaying(tab.id, !tab.playing).catch(refresh);
  }

  function toggleMuted(tab: AudibleTab) {
    setTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, muted: !tab.muted } : t)));
    void setTabMuted(tab.id, !tab.muted).catch(refresh);
  }

  if (tabs.length === 0) {
    return (
      <div className={styles.panel}>
        <div className={styles.empty}>{t("Nothing is playing")}</div>
      </div>
    );
  }

  return (
    <div className={styles.panel} data-scroll={tabs.length > MEDIA_MAX_ROWS || undefined}>
      {tabs.map((tab) => {
        const open = expanded === tab.id;
        return (
          <div key={tab.id} className={`${styles.card} ${open ? styles.cardOpen : ""}`}>
            <div className={`${styles.row} ${open ? styles.rowExpanded : ""}`}>
              <button
                type="button"
                className={styles.control}
                style={{ opacity: tab.playing ? 1 : 0.75 }}
                title={tab.playing ? t("Pause") : t("Play")}
                aria-label={tab.playing ? t("Pause {0}", { 0: tab.title }) : t("Play {0}", { 0: tab.title })}
                onClick={() => togglePlaying(tab)}
              >
                {tab.playing ? (
                  <Pause size={13} strokeWidth={2.25} />
                ) : (
                  <Play size={13} strokeWidth={2.25} />
                )}
              </button>

              {/* The row itself goes to the tab — the reason most people open
                  this panel is to find where a sound is coming from. */}
              <button
                type="button"
                className={styles.title}
                title={tab.title || tab.url}
                onClick={() => {
                  // Through the chrome, which owns which tab is in front.
                  // Calling `switch_tab` from here swapped the webviews but
                  // left the strip, the address bar and every toolbar button
                  // on the previous tab.
                  void hideOverlay();
                  void emitTo(windowLabel(), "select-tab", tab.id);
                }}
              >
                <Favicon url={tab.url} size={14} />
                <span
                  className={`${styles.titleText} ${tab.muted ? styles.titleMuted : ""}`}
                >
                  {tab.title || tab.url}
                </span>
              </button>

              {/* Mute stays on the row as well as inside the controls: it is
                  the one thing people reach for without wanting to open
                  anything, and it reads at a glance across several tabs. */}
              <button
                type="button"
                className={styles.control}
                data-active={tab.muted || undefined}
                title={tab.muted ? t("Unmute this tab") : t("Mute this tab")}
                aria-label={tab.muted ? t("Unmute {0}", { 0: tab.title }) : t("Mute {0}", { 0: tab.title })}
                onClick={() => toggleMuted(tab)}
              >
                {tab.muted ? (
                  <VolumeX size={13} strokeWidth={2.25} />
                ) : (
                  <Volume2 size={13} strokeWidth={2.25} />
                )}
              </button>

              <button
                type="button"
                className={styles.control}
                title={t("Speed and volume")}
                aria-label={t("Speed and volume for {0}", { 0: tab.title })}
                aria-expanded={open}
                onClick={() => setExpanded((prev) => (prev === tab.id ? null : tab.id))}
              >
                <ChevronDown
                  size={13}
                  strokeWidth={2.25}
                  className={`${styles.chevron} ${open ? styles.chevronOpen : ""}`}
                />
              </button>
            </div>
            {open && (
              <MediaControls
                tabId={tab.id}
                muted={tab.muted}
                onToggleMuted={() => toggleMuted(tab)}
                onModifiedChange={setShowsReset}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
