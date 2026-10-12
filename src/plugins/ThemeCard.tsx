import { useEffect, useState } from "react";
import { Check, Trash2 } from "lucide-react";
import { getThemePreview, ThemeInfo } from "../lib/tauriApi";
import { localized } from "../lib/themePacks";
import { getUiLanguage, t, useT } from "../i18n";
import card from "./PluginCard.module.css";
import styles from "./ThemeCard.module.css";

/** One installed theme: a picture of it, its colours, what moves in it, and
 * the two things a person does with it. */
export function ThemeCard({
  theme,
  active,
  onApply,
  onRemove,
}: {
  theme: ThemeInfo;
  active: boolean;
  onApply: () => void;
  onRemove: () => void;
}) {
  useT();
  const language = getUiLanguage();
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!theme.hasPreview) return;
    let cancelled = false;
    getThemePreview(theme.id)
      .then((url) => {
        if (!cancelled) setPreview(url);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [theme.id, theme.hasPreview]);

  const name = localized(theme.name, language);
  return (
    <article className={styles.card} data-active={active || undefined}>
      <div className={styles.preview} style={{ background: theme.palette.panel }}>
        {preview && <img src={preview} alt="" draggable={false} className={styles.previewImage} />}
        <span className={styles.swatches} aria-hidden="true">
          {[theme.palette.panel, theme.palette.text, theme.palette.accent].map((color) => (
            <span key={color} className={styles.swatch} style={{ background: color }} />
          ))}
        </span>
      </div>
      <div className={styles.body}>
        <div className={styles.name}>{name}</div>
        <p className={styles.description}>{localized(theme.description, language)}</p>
        {theme.motion.length > 0 && (
          <ul className={styles.motion}>
            {theme.motion.map((line) => (
              <li key={line.en}>{localized(line, language)}</li>
            ))}
          </ul>
        )}
        <div className={styles.actions}>
          <button className={card.button} disabled={active} onClick={onApply}>
            {active && <Check size={14} strokeWidth={2.5} />}
            {active ? t("In use") : t("Use this theme")}
          </button>
          <button
            className={card.iconButton}
            title={t("Remove theme")}
            aria-label={t("Remove {0}", { 0: name })}
            onClick={onRemove}
          >
            <Trash2 size={15} strokeWidth={2.25} />
          </button>
        </div>
      </div>
    </article>
  );
}
