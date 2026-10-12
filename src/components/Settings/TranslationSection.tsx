import { useEffect, useMemo, useState } from "react";
import { Check, Trash2 } from "lucide-react";
import {
  clearTranslationCache,
  listTranslationModels,
  removeTranslationModel,
  Settings,
  SettingsPatch,
  translationCacheStats,
  TranslationModel,
} from "../../lib/tauriApi";
import { languageName } from "../../lib/languageNames";
import styles from "./TabSettings.module.css";
import { t, tn } from "../../i18n";

/**
 * Translation settings: what to read in, what to translate without asking,
 * and what is taking up disk.
 *
 * The downloaded-models list belongs here rather than only in the toolbar
 * picker: models are hundreds of megabytes once a few languages are in use,
 * and "where did my disk go" is a settings question, not a per-page one.
 */
export function TranslationSection({
  settings,
  patchSettings,
}: {
  settings: Settings;
  patchSettings: (patch: SettingsPatch) => void;
}) {
  const [models, setModels] = useState<TranslationModel[] | null>(null);
  const [cache, setCache] = useState<[number, number, number] | null>(null);
  // Set when the command behind this card is not there to answer at all.
  //
  // Offline translation is a compile-time feature (`translation` in
  // src-tauri/Cargo.toml): it links a 6MB neural engine, so a build without
  // it has no such command registered and every call rejects. That used to
  // be swallowed into an empty model list, which this card rendered as
  // "loading…" — forever, because nothing was loading. A missing engine and
  // a slow one are different things and have to read differently.
  const [unavailable, setUnavailable] = useState(false);

  const refresh = () => {
    listTranslationModels()
      .then((list) => {
        setModels(list);
        setUnavailable(false);
      })
      .catch(() => {
        setModels([]);
        setUnavailable(true);
      });
    translationCacheStats().then(setCache).catch(() => {});
  };
  useEffect(refresh, []);

  const downloaded = useMemo(
    () => (models ?? []).filter((m) => m.downloaded),
    [models],
  );
  const diskBytes = useMemo(
    () => downloaded.reduce((sum, m) => sum + m.sizeBytes, 0),
    [downloaded],
  );

  /** Source languages there is any model for, for the auto-translate list. */
  const sourceLanguages = useMemo(() => {
    const seen = new Set((models ?? []).map((m) => m.from));
    return [...seen].sort((a, b) => languageName(a).localeCompare(languageName(b)));
  }, [models]);

  const auto = settings.translationAutoLanguages ?? [];

  function toggleAuto(code: string) {
    const next = auto.includes(code) ? auto.filter((l) => l !== code) : [...auto, code];
    patchSettings({ translationAutoLanguages: next });
  }

  async function drop(m: TranslationModel) {
    await removeTranslationModel(m.from, m.to).catch(() => {});
    refresh();
  }

  return (
    <div className={styles.section}>
      {/* sectionTitle, not subTitle: this is a card of its own, and it was
          the one heading on the page not set like the others. */}
      <span className={styles.sectionTitle}>{t("Page translation")}</span>

      {unavailable && (
        <span className={styles.rowHint}>
          {t("Offline translation isn't built into this copy of the browser, so there are no languages to manage here. It needs the engine compiled in – see the")}{" "}<code>translation</code>{" "}{t("feature in")}
          <code>{" "}{t("src-tauri/Cargo.toml")}</code>.
        </span>
      )}

      {!unavailable && (
        <>
      <label className={styles.row}>
        <span className={styles.rowLabel}>{t("Translate into")}</span>
        <select
          className={styles.select}
          value={settings.translationTargetLang}
          onChange={(e) => patchSettings({ translationTargetLang: e.target.value })}
        >
          {/* Only languages something can be translated *into*. Offering a
              target with no model would produce a setting that silently never
              works. */}
          {[...new Set((models ?? []).map((m) => m.to))]
            .sort((a, b) => languageName(a).localeCompare(languageName(b)))
            .map((code) => (
              <option key={code} value={code}>
                {languageName(code)}
              </option>
            ))}
          {models === null && (
            <option value={settings.translationTargetLang}>
              {languageName(settings.translationTargetLang)}
            </option>
          )}
        </select>
      </label>

      <div className={styles.row} style={{ alignItems: "flex-start" }}>
        <span className={styles.rowLabel}>
          {t("Translate automatically")}
          <span className={styles.rowHint}>
            {t("Pages in these languages are translated without being asked. Only where the model is already downloaded – something that happens on its own should not pull twenty megabytes down first.")}
          </span>
        </span>
      </div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          padding: "0 2px 6px",
        }}
      >
        {/* Three different nothings, which this used to render as one:
            still asking, asked and told nothing, and no engine to ask. */}
        {models === null && (
          <span style={{ opacity: 0.6, fontSize: 12.5 }}>{t("Loading languages…")}</span>
        )}
        {models !== null && sourceLanguages.length === 0 && (
          <span style={{ opacity: 0.6, fontSize: 12.5 }}>
            {t("No languages are available to translate from.")}
          </span>
        )}
        {sourceLanguages.map((code) => {
          const on = auto.includes(code);
          return (
            <button
              key={code}
              type="button"
              onClick={() => toggleAuto(code)}
              style={{
                padding: "4px 9px",
                borderRadius: 999,
                border: `1px solid ${on ? "var(--accent)" : "var(--border-soft)"}`,
                background: on ? "var(--accent)" : "transparent",
                color: on ? "var(--bg-app)" : "inherit",
                font: "inherit",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              {languageName(code)}
            </button>
          );
        })}
      </div>

      <span className={styles.subTitle}>{t("Downloaded languages")}</span>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {downloaded.length === 0 && (
          <span style={{ opacity: 0.6, fontSize: 12.5, padding: "4px 2px" }}>
            {t("Nothing downloaded yet – a model arrives with the first translation that needs it.")}
          </span>
        )}
        {downloaded.map((m) => (
          <div
            key={`${m.from}${m.to}`}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "5px 2px",
              fontSize: 12.5,
            }}
          >
            <Check size={13} strokeWidth={2.5} style={{ opacity: 0.6 }} />
            <span style={{ flex: 1 }}>
              {languageName(m.from)} → {languageName(m.to)}
            </span>
            <span style={{ opacity: 0.6, fontVariantNumeric: "tabular-nums" }}>
              {Math.round(m.sizeBytes / 1e6)} MB
            </span>
            <button
              type="button"
              title={t("Remove {0} → {1}", { 0: languageName(m.from), 1: languageName(m.to) })}
              onClick={() => void drop(m)}
              style={{
                border: "none",
                background: "transparent",
                color: "inherit",
                opacity: 0.55,
                cursor: "pointer",
                padding: 2,
              }}
            >
              <Trash2 size={13} strokeWidth={2.25} />
            </button>
          </div>
        ))}
        {downloaded.length > 0 && (
          <div style={{ opacity: 0.6, fontSize: 12, padding: "4px 2px" }}>
            {Math.round(diskBytes / 1e6)}{" "}{t("MB on disk in total")}
          </div>
        )}
      </div>

      {cache && (
        // A div, not a label: the control on this row is a button, and a
        // <label> wrapping one labels nothing — clicking the text would not
        // reach it, and a screen reader is told about a form field that does
        // not exist.
        <div className={styles.row}>
          <span className={styles.rowLabel}>
            {t("Translation cache")}
            <span className={styles.rowHint}>
              {t("Repeated fragments – menus, captions, the footer – are translated once for the whole session.")}{" "}{cache[0]}{" "}{t("hits,")}{" "}{cache[1]}{" "}{t("misses,")}{" "}
              {tn(cache[2], "{n} entry.", "{n} entries.")}
            </span>
          </span>
          <button
            type="button"
            className={styles.smallButton}
            onClick={() => {
              void clearTranslationCache().then(refresh);
            }}
          >
            {t("Clear")}
          </button>
        </div>
      )}
        </>
      )}
    </div>
  );
}
