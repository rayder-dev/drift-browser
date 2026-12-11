import { useEffect, useMemo, useState } from "react";
import { Check, Download, Trash2 } from "lucide-react";
import {
  hideOverlay,
  listTranslationModels,
  removeTranslationModel,
  revertTranslation,
  TranslationModel,
  translatePage,
  updateSettings,
  getSettings,
} from "../../lib/ipcApi";
import { languageName } from "../../lib/languageNames";
import { t } from "../../i18n";

export interface TranslatePayload {
  tabId: string;
  translated: boolean;
  applied?: { source: string; target: string } | null;
  source: string | null;
  target: string;
  host?: string | null;
}

export function TranslatePanel({ payload }: { payload: TranslatePayload }) {
  const [models, setModels] = useState<TranslationModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [autoLanguages, setAutoLanguages] = useState<string[] | null>(null);
  const [neverSites, setNeverSites] = useState<string[] | null>(null);

  useEffect(() => {
    void getSettings()
      .then((s) => {
        setAutoLanguages(s.translationAutoLanguages ?? []);
        setNeverSites(s.translationNeverSites ?? []);
      })
      .catch(() => {
        setAutoLanguages([]);
        setNeverSites([]);
      });
  }, []);

  function toggleAuto(lang: string) {
    const current = autoLanguages ?? [];
    const next = current.includes(lang) ? current.filter((l) => l !== lang) : [...current, lang];
    setAutoLanguages(next);
    void updateSettings({ translationAutoLanguages: next }).catch(() => {});
  }

  function toggleNever(host: string) {
    const current = neverSites ?? [];
    const next = current.includes(host) ? current.filter((h) => h !== host) : [...current, host];
    setNeverSites(next);
    void updateSettings({ translationNeverSites: next }).catch(() => {});
  }

  useEffect(() => {
    listTranslationModels()
      .then(setModels)
      .catch((e) => setError(String(e)));
  }, []);

  const { ready, available } = useMemo(() => {
    const all = (models ?? []).filter((m) => !payload.source || m.from === payload.source);
    const needle = filter.trim().toLowerCase();
    const matches = (m: TranslationModel) =>
      needle === "" ||
      `${languageName(m.to)} ${languageName(m.from)} ${m.from} ${m.to}`
        .toLowerCase()
        .includes(needle);
    const current = (m: TranslationModel) => (m.to === payload.target ? 0 : 1);
    const byCurrent = (a: TranslationModel, b: TranslationModel) => current(a) - current(b);
    return {
      ready: all.filter((m) => m.downloaded && matches(m)).sort(byCurrent),
      available: all.filter((m) => !m.downloaded && matches(m)).sort(byCurrent),
    };
  }, [models, filter, payload.source, payload.target]);

  function run(m: TranslationModel) {
    void translatePage(payload.tabId, m.from, m.to).catch(() => {});
    if (m.to !== payload.target) void updateSettings({ translationTargetLang: m.to }).catch(() => {});
    void hideOverlay();
  }

  async function drop(m: TranslationModel, event: React.MouseEvent) {
    event.stopPropagation();
    setBusy(`${m.from}${m.to}`);
    try {
      await removeTranslationModel(m.from, m.to);
      setModels((prev) =>
        (prev ?? []).map((x) =>
          x.from === m.from && x.to === m.to ? { ...x, downloaded: false } : x,
        ),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={panelStyle}>
      {payload.translated && (
        <>
          {payload.applied && (
            <div style={{ ...directionStyle, color: "var(--accent)" }}>
              <span style={{ opacity: 0.8 }}>{t("Translated")}</span>
              <strong style={{ fontWeight: 600 }}>
                {languageName(payload.applied.source)} → {languageName(payload.applied.target)}
              </strong>
            </div>
          )}
          <button
            style={{ ...rowStyle, color: "var(--accent)" }}
            onClick={() => {
              void revertTranslation(payload.tabId).catch(() => {});
              void hideOverlay();
            }}
          >
            {t("Show the original")}
          </button>
          <div style={dividerStyle} />
        </>
      )}

      <div style={directionStyle}>
        <span style={{ opacity: 0.6 }}>{t("Page language")}</span>
        <strong style={{ fontWeight: 600 }}>
          {payload.source ? languageName(payload.source) : t("not detected")}
        </strong>
      </div>

      {(payload.source || payload.host) && autoLanguages !== null && neverSites !== null && (
        <div style={{ display: "flex", flexDirection: "column", padding: "0 2px 4px" }}>
          {payload.source && (
            <label style={toggleStyle}>
              <input
                type="checkbox"
                checked={autoLanguages.includes(payload.source)}
                onChange={() => toggleAuto(payload.source!)}
              />
              <span style={labelStyle}>
                {t("Always translate from {0}", { 0: languageName(payload.source) })}
              </span>
            </label>
          )}
          {payload.host && (
            <label style={toggleStyle}>
              <input
                type="checkbox"
                checked={neverSites.includes(payload.host)}
                onChange={() => toggleNever(payload.host!)}
              />
              <span style={labelStyle}>{t("Never translate {0}", { 0: payload.host })}</span>
            </label>
          )}
        </div>
      )}

      <input
        autoFocus
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder={t("Search languages…")}
        style={searchStyle}
      />

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        {models === null && !error && <div style={noteStyle}>{t("Loading the list…")}</div>}
        {error && <div style={{ ...noteStyle, color: "var(--accent)" }}>{error}</div>}

        {ready.length > 0 && (
          <>
            <div style={headingStyle}>{t("Ready to use")}</div>
            {ready.map((m) => (
              <button
                key={key(m)}
                style={m.to === payload.target ? { ...rowStyle, ...currentRowStyle } : rowStyle}
                onClick={() => run(m)}
              >
                <Check size={13} strokeWidth={2.5} style={{ flexShrink: 0, opacity: 0.7 }} />
                <span style={labelStyle}>{label(m)}</span>
                <span
                  role="button"
                  tabIndex={0}
                  title={t("Remove this model")}
                  onClick={(e) => void drop(m, e)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void drop(m, e as unknown as React.MouseEvent);
                  }}
                  style={{ ...trailingStyle, opacity: busy === key(m) ? 0.4 : 0.55 }}
                >
                  <Trash2 size={12} strokeWidth={2.25} />
                </span>
              </button>
            ))}
          </>
        )}

        {available.length > 0 && (
          <>
            <div style={headingStyle}>{t("Needs downloading")}</div>
            {available.map((m) => (
              <button
                key={key(m)}
                style={m.to === payload.target ? { ...rowStyle, ...currentRowStyle } : rowStyle}
                onClick={() => run(m)}
              >
                <Download size={13} strokeWidth={2.25} style={{ flexShrink: 0, opacity: 0.5 }} />
                <span style={{ ...labelStyle, opacity: 0.8 }}>{label(m)}</span>
                <span style={trailingStyle}>{mb(m.sizeBytes)}</span>
              </button>
            ))}
          </>
        )}

        {models !== null && ready.length === 0 && available.length === 0 && (
          <div style={noteStyle}>
            {payload.source
              ? t("No models for {0}", { 0: languageName(payload.source) })
              : t("Nothing found")}
          </div>
        )}
      </div>
    </div>
  );
}

function key(m: TranslationModel) {
  return `${m.from}${m.to}`;
}

function label(m: TranslationModel) {
  return `${languageName(m.from)} → ${languageName(m.to)}`;
}

function mb(bytes: number) {
  return `${Math.round(bytes / 1e6)} ${t("MB")}`;
}

const panelStyle: React.CSSProperties = {
  width: "100%",
  height: "100%",
  boxSizing: "border-box",
  padding: 6,
  background: "var(--bg-panel)",
  color: "var(--text-primary)",
  border: "1px solid var(--border-soft)",
  borderRadius: 8,
  fontSize: 12.5,
  display: "flex",
  flexDirection: "column",
  gap: 4,
};

const searchStyle: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "5px 8px",
  borderRadius: 6,
  border: "1px solid var(--border-soft)",
  background: "var(--bg-app)",
  color: "inherit",
  font: "inherit",
  fontSize: 12.5,
  outline: "none",
};

const headingStyle: React.CSSProperties = {
  padding: "6px 8px 3px",
  fontSize: 10.5,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  opacity: 0.45,
};

const rowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 7,
  width: "100%",
  textAlign: "left",
  padding: "6px 8px",
  border: "none",
  borderRadius: 5,
  background: "transparent",
  color: "inherit",
  font: "inherit",
  fontSize: 12.5,
  cursor: "pointer",
};

const toggleStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "4px 6px",
  fontSize: 12,
  cursor: "pointer",
};

const directionStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  justifyContent: "space-between",
  gap: 8,
  padding: "4px 8px 6px",
  fontSize: 12.5,
};

const currentRowStyle: React.CSSProperties = {
  background: "var(--accent-soft)",
  color: "var(--accent)",
};

const labelStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const trailingStyle: React.CSSProperties = {
  flexShrink: 0,
  fontSize: 11,
  opacity: 0.55,
  fontVariantNumeric: "tabular-nums",
  display: "flex",
  alignItems: "center",
};

const dividerStyle: React.CSSProperties = {
  height: 1,
  background: "var(--border-soft)",
  margin: "2px 2px",
};

const noteStyle: React.CSSProperties = {
  padding: "10px 8px",
  opacity: 0.6,
  textAlign: "center",
};
