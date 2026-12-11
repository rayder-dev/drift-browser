import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "../../lib/events";
import { ChevronDown, Pause, Play, RotateCcw, Volume1, Volume2, VolumeX } from "lucide-react";
import {
  AudibleTab,
  getTabMediaSettings,
  goToTab,
  hideOverlay,
  listAudibleTabs,
  resizeOverlay,
  setTabMuted,
  setTabPlaybackRate,
  setTabPlaying,
  setTabVolume,
  TabMediaSettings,
} from "../../lib/ipcApi";
import { Favicon } from "../../components/TabCard/Favicon";
import { MEDIA_MAX_ROWS, MEDIA_PANEL_WIDTH, mediaPanelHeight } from "../../lib/mediaPanelLayout";

const RESIZE_MS = 160;
import styles from "./MediaPanel.module.css";

import { getUiLanguage, t } from "../../i18n";

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

function sameRate(a: number, b: number) {
  return Math.abs(a - b) < 0.001;
}

function MediaControls({
  tabId,
  muted,
  onToggleMuted,
  onModifiedChange,
}: {
  tabId: string;
  muted: boolean;
  onToggleMuted: () => void;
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

  const rate = settings?.rate ?? 1;
  const volume = settings?.volume ?? 1;
  const modified = !sameRate(rate, 1) || volume < 0.999;

  useEffect(() => {
    onModifiedChange(modified);
  }, [modified, onModifiedChange]);

  function chooseRate(next: number) {
    setSettings((prev) => ({ rate: next, volume: prev?.volume ?? null }));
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

export function MediaPanel() {
  const [tabs, setTabs] = useState<AudibleTab[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showsReset, setShowsReset] = useState(false);

  const refresh = useCallback(() => {
    void listAudibleTabs().then(setTabs);
  }, []);

  useEffect(() => {
    refresh();
    const unlisten = listen("tab-audio-changed", refresh);
    const unlistenMuted = listen("tab-muted-changed", refresh);
    return () => {
      void unlisten.then((fn) => fn());
      void unlistenMuted.then((fn) => fn());
    };
  }, [refresh]);

  const heightRef = useRef<number | null>(null);
  const frameRef = useRef(0);
  useEffect(() => {
    const target = mediaPanelHeight(tabs.length, expanded !== null && tabs.some((t) => t.id === expanded), showsReset);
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

              <button
                type="button"
                className={styles.title}
                title={tab.title || tab.url}
                onClick={() => {
                  void hideOverlay();
                  void goToTab(tab.id);
                }}
              >
                <Favicon url={tab.url} size={14} incognito={tab.incognito} />
                <span
                  className={`${styles.titleText} ${tab.muted ? styles.titleMuted : ""}`}
                >
                  {tab.title || tab.url}
                </span>
              </button>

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
