import { useState } from "react";
import { Check } from "lucide-react";
import {
  CustomColors,
  DEFAULT_CUSTOM_COLORS,
  FIXED_PREVIEW,
  matchPreset,
  THEME_PRESETS,
  ThemeSelection,
} from "../../lib/theme";
import styles from "./ThemePicker.module.css";
import { t } from "../../i18n";

interface ThemePickerProps {
  selection: ThemeSelection;
  setSelection: (next: ThemeSelection) => void;
  customColors: CustomColors;
  setCustomColors: (next: Partial<CustomColors>) => void;
  /** The reader's own colours, kept apart from the presets (see useTheme). */
  ownColors?: CustomColors;
  /** Called after a finished choice (a card, not a colour being dragged) —
   * the toolbar menu closes itself here, the settings page does nothing. */
  onPicked?: () => void;
}

/** A miniature of the browser in a theme's colours: a tab strip, a toolbar
 * line, a line of text and an accent pill. Read at a glance, which a single
 * colour dot never was. */
function Preview({ colors }: { colors: Required<CustomColors> }) {
  const strip = `color-mix(in srgb, ${colors.panel} 86%, ${colors.text} 14%)`;
  return (
    <span className={styles.preview} style={{ background: colors.panel }} aria-hidden="true">
      <span className={styles.previewStrip} style={{ background: strip }}>
        <span className={styles.previewTab} style={{ background: colors.panel }} />
      </span>
      <span className={styles.previewBody}>
        <span className={styles.previewLine} style={{ background: colors.text }} />
        <span className={styles.previewLineShort} style={{ background: colors.text }} />
        <span className={styles.previewPill} style={{ background: colors.accent }} />
      </span>
    </span>
  );
}

/**
 * Theme choice as a grid of ready-made themes — Light, Dark and ten curated
 * palettes — with free colour picking tucked under "Your own colours" for
 * whoever wants it. Shared by the toolbar's theme menu and Settings, so the
 * two can never offer different things.
 */
export function ThemePicker({ selection, setSelection, customColors, setCustomColors, ownColors, onPicked }: ThemePickerProps) {
  const activePreset = selection === "custom" ? matchPreset(customColors) : null;
  const ownColours = selection === "custom" && !activePreset;
  const [ownOpen, setOwnOpen] = useState(ownColours);

  function pickFixed(id: "light" | "dark") {
    setSelection(id);
    onPicked?.();
  }

  function pickPreset(colors: Required<CustomColors>) {
    setCustomColors(colors);
    setSelection("custom");
    onPicked?.();
  }

  function setOwn(next: Partial<CustomColors>) {
    setCustomColors(next);
    if (selection !== "custom") setSelection("custom");
  }

  const cards: { key: string; label: string; colors: Required<CustomColors>; selected: boolean; onPick: () => void }[] = [
    { key: "light", label: t("Light"), colors: FIXED_PREVIEW.light, selected: selection === "light", onPick: () => pickFixed("light") },
    { key: "dark", label: t("Dark"), colors: FIXED_PREVIEW.dark, selected: selection === "dark", onPick: () => pickFixed("dark") },
    ...THEME_PRESETS.map((preset) => ({
      key: preset.id,
      label: t(preset.label),
      colors: preset.colors,
      selected: activePreset?.id === preset.id,
      onPick: () => pickPreset(preset.colors),
    })),
    // The reader's own colours as a theme of their own, selectable like any
    // preset. Before, "own colours" were only ever an edit of whatever was
    // selected, and choosing a preset overwrote them for good.
    {
      key: "own",
      label: t("Custom"),
      colors: {
        panel: (ownColors ?? DEFAULT_CUSTOM_COLORS).panel,
        text: (ownColors ?? DEFAULT_CUSTOM_COLORS).text,
        accent: (ownColors ?? DEFAULT_CUSTOM_COLORS).accent ?? (ownColors ?? DEFAULT_CUSTOM_COLORS).text,
      },
      selected: ownColours,
      onPick: () => {
        const own = ownColors ?? DEFAULT_CUSTOM_COLORS;
        setCustomColors({ panel: own.panel, text: own.text, accent: own.accent });
        setSelection("custom");
        setOwnOpen(true);
      },
    },
  ];

  return (
    <div className={styles.picker}>
      <div className={styles.grid} role="listbox" aria-label={t("Theme")}>
        {cards.map((card) => (
          <button
            key={card.key}
            type="button"
            role="option"
            aria-selected={card.selected}
            className={card.selected ? `${styles.card} ${styles.cardSelected}` : styles.card}
            onClick={card.onPick}
          >
            <Preview colors={card.colors} />
            <span className={styles.cardLabel}>
              {card.selected && <Check size={11} strokeWidth={2.75} />}
              {card.label}
            </span>
          </button>
        ))}
      </div>

      <div className={styles.own}>
        <button
          type="button"
          className={ownColours ? `${styles.ownToggle} ${styles.ownToggleActive}` : styles.ownToggle}
          aria-expanded={ownOpen}
          onClick={() => setOwnOpen((v) => !v)}
        >
          <span>{t("Your own colours")}</span>
          <span className={styles.chevron} data-open={ownOpen || undefined}>›</span>
        </button>
        {ownOpen && (
          <div className={styles.ownRows}>
            {(
              [
                ["panel", t("Panel color"), customColors.panel],
                ["text", t("Text color"), customColors.text],
                ["accent", t("Accent color"), customColors.accent ?? customColors.text],
              ] as const
            ).map(([key, label, value]) => (
              <label key={key} className={styles.ownRow}>
                <span>{label}</span>
                <input
                  type="color"
                  className={styles.colorInput}
                  value={value}
                  onChange={(e) => setOwn({ [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
