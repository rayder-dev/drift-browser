import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Image as ImageIcon, Move, Trash2, X } from "lucide-react";
import { listen } from "../lib/events";
import { getSettings, updateSettings, Settings, StoredImage, TabLayout } from "../lib/ipcApi";
import { SEARCH_ENGINES } from "../lib/searchEngine";
import { ThemePicker } from "../components/ThemeSwitcher/ThemePicker";
import type { useTheme } from "../hooks/useTheme";
import { t } from "../i18n";
import { useExitDelay } from "../lib/useExitDelay";
import { playSound, setSoundsEnabled } from "../lib/uiSounds";
import {
  BACKGROUNDS,
  MAX_BLUR,
  MAX_DIM,
  setPrefs,
  useNewTabPrefs,
} from "./newTabPrefs";
import styles from "./CustomizePanel.module.css";


const PANEL_MS = 240;

interface Props {
  theme: ReturnType<typeof useTheme>;
  wallpaper: StoredImage | null;
  hasScene: boolean;
  onPickPhoto: () => void;
  onReposition: () => void;
  onRemovePhoto: () => void;
  onClose: () => void;
  open: boolean;
}

function Switch({
  label,
  checked,
  onChange,
  disabled,
  title,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      title={title}
      className={styles.switchRow}
      onClick={() => {
        playSound("tick", { preview: true });
        onChange(!checked);
      }}
    >
      <span>{label}</span>
      <span className={checked ? `${styles.track} ${styles.trackOn}` : styles.track}>
        <span className={styles.thumb} />
      </span>
    </button>
  );
}

function Slider({
  label,
  value,
  max,
  unit,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  max: number;
  unit: string;
  onChange: (next: number) => void;
  onCommit?: () => void;
}) {
  const labelId = useId();
  return (
    <div className={styles.sliderRow}>
      <span className={styles.sliderLabel} id={labelId}>
        <span>{label}</span>
        <span className={styles.sliderValue}>
          {value}
          {unit}
        </span>
      </span>
      <input
        type="range"
        min={0}
        max={max}
        value={value}
        aria-labelledby={labelId}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
      />
    </div>
  );
}

export function CustomizePanel({ theme, wallpaper, hasScene, onPickPhoto, onReposition, onRemovePhoto, onClose, open }: Props) {
  const mounted = useExitDelay(open, PANEL_MS);
  const prefs = useNewTabPrefs();
  const [settings, setSettings] = useState<Settings | null>(null);
  const latestChange = useRef(0);

  useEffect(() => {
    void getSettings().then(setSettings).catch(() => undefined);
    const unlisten = listen<Settings>("settings-changed", (e) => setSettings(e.payload));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  function change(patch: Partial<Settings>) {
    setSettings((current) => (current ? { ...current, ...patch } : current));
    const mine = ++latestChange.current;
    void updateSettings(patch)
      .then((saved) => mine === latestChange.current && setSettings(saved))
      .catch(() => void getSettings().then((saved) => mine === latestChange.current && setSettings(saved)));
  }

  const layouts: { id: TabLayout; label: string }[] = [
    { id: "horizontal", label: t("On top") },
    { id: "vertical", label: t("On the side") },
  ];

  if (!mounted) return null;

  return createPortal(
    <>
    <div className={styles.corner} data-layout={settings?.tabLayout} data-folded={settings?.sidebarCollapsed || undefined} data-closing={!open || undefined} aria-hidden />
    <div className={styles.panel} data-layout={settings?.tabLayout} data-closing={!open || undefined}>
      <div className={styles.header}>
        <span className={styles.title}>{t("Customize Drift")}</span>
        <button type="button" className={styles.close} aria-label={t("Close")} onClick={onClose}>
          <X size={16} strokeWidth={2.25} />
        </button>
      </div>
      <div className={styles.body}>
        <section className={styles.section}>
          <h3 className={styles.heading}>{t("Theme")}</h3>
          <ThemePicker
            selection={theme.selection}
            setSelection={theme.setSelection}
            customColors={theme.customColors}
            setCustomColors={theme.setCustomColors}
            ownColors={theme.ownColors}
          />
        </section>

        {settings && (
          <section className={styles.section}>
            <h3 className={styles.heading}>{t("Interface")}</h3>
            <div
              className={styles.segment}
              role="group"
              aria-label={t("Tabs")}
              style={{ ["--segments" as string]: layouts.length, ["--index" as string]: Math.max(0, layouts.findIndex((l) => l.id === settings.tabLayout)) }}
            >
              <span className={styles.segmentThumb} aria-hidden />
              {layouts.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  aria-pressed={settings.tabLayout === l.id}
                  className={settings.tabLayout === l.id ? `${styles.segmentItem} ${styles.segmentOn}` : styles.segmentItem}
                  onClick={() => change({ tabLayout: l.id })}
                >
                  {l.label}
                </button>
              ))}
            </div>
            <Switch label={t("Bookmarks bar")} checked={settings.showBookmarksBar} onChange={(v) => change({ showBookmarksBar: v })} />
            <Switch
              label={t("Compact interface")}
              checked={settings.compactUi}
              onChange={(v) => change({ compactUi: v })}
              disabled={settings.tabLayout === "vertical"}
              title={settings.tabLayout === "vertical" ? t("Not available with tabs on the side") : undefined}
            />
            <Switch
              label={t("Interface sounds")}
              checked={settings.interfaceSounds}
              title={t("A soft sound when a tab opens or closes and when a download finishes")}
              onChange={(v) => {
                change({ interfaceSounds: v });
                if (v) {
                  setSoundsEnabled(true, settings.interfaceSoundsVolume);
                  playSound("open", { preview: true });
                }
              }}
            />
            {settings.interfaceSounds && (
              <>
                <Slider
                  label={t("Volume")}
                  value={settings.interfaceSoundsVolume}
                  max={100}
                  unit="%"
                  onChange={(v) => {
                    setSoundsEnabled(true, v);
                    change({ interfaceSoundsVolume: v });
                  }}
                  onCommit={() => playSound("done", { preview: true })}
                />
                <Switch
                  label={t("Typing sounds")}
                  checked={settings.typingSounds}
                  title={t("A faint typewriter sound for each key pressed in the address bar")}
                  onChange={(v) => {
                    setSoundsEnabled(true, settings.interfaceSoundsVolume, v);
                    change({ typingSounds: v });
                    if (v) playSound("key", { preview: true });
                  }}
                />
              </>
            )}
            <label className={styles.selectRow}>
              <span>{t("Interface language")}</span>
              <select className={styles.select} value={settings.uiLanguage} onChange={(e) => change({ uiLanguage: e.target.value })}>
                <option value="auto">{t("Same as Windows")}</option>
                <option value="en">English</option>
                <option value="ru">Русский</option>
              </select>
            </label>
          </section>
        )}

        <section className={styles.section}>
          <h3 className={styles.heading}>{t("Background")}</h3>
          {!hasScene && (
            <div className={styles.row}>
              <button type="button" className={styles.chip} onClick={onPickPhoto}>
                <ImageIcon size={13} strokeWidth={2.25} />
                {wallpaper ? t("Change background") : t("Add background")}
              </button>
              {wallpaper && (
                <button type="button" className={styles.chip} onClick={onReposition}>
                  <Move size={13} strokeWidth={2.25} />
                  {t("Reposition")}
                </button>
              )}
              {wallpaper && (
                <button type="button" className={styles.chip} onClick={onRemovePhoto}>
                  <Trash2 size={13} strokeWidth={2.25} />
                  {t("Remove")}
                </button>
              )}
            </div>
          )}
          <div className={styles.gradients} role="group" aria-label={t("Ready-made backgrounds")}>
            <button
              type="button"
              className={!prefs.gradient && !prefs.rotateDaily ? `${styles.gradient} ${styles.gradientOn} ${styles.gradientNone}` : `${styles.gradient} ${styles.gradientNone}`}
              aria-label={t("No ready-made background")}
              title={t("No ready-made background")}
              onClick={() => setPrefs({ gradient: null, rotateDaily: false })}
            >
              <X size={14} />
            </button>
            {BACKGROUNDS.map((g) => (
              <button
                key={g.id}
                type="button"
                className={prefs.gradient === g.id && !prefs.rotateDaily ? `${styles.gradient} ${styles.gradientOn}` : styles.gradient}
                style={{ background: g.thumb ?? g.css }}
                aria-label={t(g.label)}
                title={t(g.label)}
                onClick={() => setPrefs({ gradient: g.id, rotateDaily: false })}
              />
            ))}
          </div>
          <Switch label={t("A new background every day")} checked={prefs.rotateDaily} onChange={(v) => setPrefs({ rotateDaily: v })} />
          <Slider label={t("Darken")} value={prefs.dim} max={MAX_DIM} unit="%" onChange={(v) => setPrefs({ dim: v })} />
          <Slider label={t("Blur")} value={prefs.blur} max={MAX_BLUR} unit=" px" onChange={(v) => setPrefs({ blur: v })} />
        </section>

        <section className={styles.section}>
          <h3 className={styles.heading}>{t("On this page")}</h3>
          <Switch label={t("Site shortcuts")} checked={prefs.showShortcuts} onChange={(v) => setPrefs({ showShortcuts: v })} />
          <Switch label={t("Logo, name and tagline")} checked={prefs.showLogo} onChange={(v) => setPrefs({ showLogo: v })} />
          <Switch label={t("Search box")} checked={prefs.showSearch} onChange={(v) => setPrefs({ showSearch: v })} />
          {settings && (
            <label className={styles.selectRow}>
              <span>{t("Search engine")}</span>
              <select
                className={styles.select}
                value={SEARCH_ENGINES.some((e) => e.id === settings.searchEngine) ? settings.searchEngine : "google"}
                onChange={(e) => change({ searchEngine: e.target.value })}
              >
                {SEARCH_ENGINES.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </section>
      </div>
    </div>
    </>,
    document.body,
  );
}
