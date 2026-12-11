import { Check } from "lucide-react";
import { hideOverlay, updateSettings } from "../../lib/ipcApi";
import { SEARCH_ENGINES } from "../../lib/searchEngine";
import styles from "../../components/Toolbar/OverflowMenu.module.css";
import { t } from "../../i18n";

export interface SearchEnginePayload {
  field: "searchEngine" | "incognitoSearchEngine";
  current: string;
  custom: { keyword: string; label: string }[];
  allowTemplate: boolean;
}

export function searchEngineMenuHeight(payload: Pick<SearchEnginePayload, "custom" | "allowTemplate">): number {
  return (SEARCH_ENGINES.length + payload.custom.length + (payload.allowTemplate ? 1 : 0)) * 32 + 12;
}

export function SearchEnginePanel({ payload }: { payload: SearchEnginePayload }) {
  const rows = [
    ...SEARCH_ENGINES.map((e) => ({ id: e.id, label: e.label })),
    ...payload.custom.map((e) => ({ id: e.keyword, label: e.label || e.keyword })),
    ...(payload.allowTemplate ? [{ id: "custom", label: t("Custom…") }] : []),
  ];
  return (
    <div className={styles.menu} role="menu" style={{ position: "static", inset: "auto", width: "100%", height: "auto" }}>
      {rows.map((row) => (
        <button
          key={row.id}
          className={styles.item}
          role="menuitemradio"
          aria-checked={row.id === payload.current}
          onClick={() => {
            void updateSettings({ [payload.field]: row.id }).catch(() => {});
            void hideOverlay();
          }}
        >
          <span style={{ width: 14, display: "inline-flex" }}>{row.id === payload.current && <Check size={14} strokeWidth={2.5} />}</span>
          {row.label}
        </button>
      ))}
    </div>
  );
}
