import { useEffect, useRef, useState } from "react";
import { emitTo } from "@ipc/event";
import { Clock, Search, Star, X } from "lucide-react";
import { CustomEngine, removeHistoryEntry, SuggestionsResult } from "../../lib/ipcApi";
import { buildSearchUrl } from "../../lib/searchEngine";
import { splitAddress } from "../../lib/url";
import styles from "./SuggestionsPanel.module.css";
import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

export interface SearchEngineConfig {
  searchEngine: string;
  customSearchUrl: string;
  customEngines: CustomEngine[];
}

export interface SuggestionsPayload extends SuggestionsResult, SearchEngineConfig {
  selectedIndex: number;
}

interface FlatItem {
  url: string;
  label: string;
  sublabel?: string;
  icon: "history" | "bookmark" | "search";
}

function flatten(payload: SuggestionsPayload): FlatItem[] {
  return [
    ...payload.history.map((h) => ({ url: h.url, label: h.title || h.url, sublabel: h.url, icon: "history" as const })),
    ...payload.bookmarks.map((b) => ({ url: b.url, label: b.title || b.url, sublabel: b.url, icon: "bookmark" as const })),
    ...payload.search.map((s) => ({
      url: buildSearchUrl(s, payload.searchEngine, payload.customSearchUrl, payload.customEngines),
      label: s,
      icon: "search" as const,
    })),
  ];
}

export const ROW_HEIGHT = 44;
export const PLAIN_ROW_HEIGHT = 30;
export const VISIBLE_ROWS = 5;
export const PANEL_CHROME = 10;

export function suggestionsHeight(s: SuggestionsResult): number {
  const withUrl = s.history.length + s.bookmarks.length;
  const shownWithUrl = Math.min(withUrl, VISIBLE_ROWS);
  const shownPlain = Math.min(s.search.length, VISIBLE_ROWS - shownWithUrl);
  return shownWithUrl * ROW_HEIGHT + shownPlain * PLAIN_ROW_HEIGHT + PANEL_CHROME;
}

const ICONS = {
  history: Clock,
  bookmark: Star,
  search: Search,
};

export function SuggestionsPanel({ payload }: { payload: SuggestionsPayload }) {
  const [removed, setRemoved] = useState<string[]>([]);
  const items = flatten(payload).filter(
    (item) => !(item.icon === "history" && removed.includes(item.url)),
  );
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const row = listRef.current?.children[payload.selectedIndex];
    if (row instanceof HTMLElement) row.scrollIntoView({ block: "nearest" });
  }, [payload.selectedIndex]);

  if (items.length === 0) return null;

  function pick(url: string) {
    void emitTo(windowLabel(), "address-suggestion-picked", { url });
  }

  function forget(url: string) {
    setRemoved((prev) => [...prev, url]);
    void removeHistoryEntry(url);
    void emitTo(windowLabel(), "address-suggestion-removed", { url });
  }

  return (
    <div
      ref={listRef}
      role="listbox"
      style={{
        width: "100%",
        height: "100%",
        overflowY: "auto",
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
        border: "1px solid var(--border-soft)",
        borderRadius: 8,
        padding: 4,
        boxSizing: "border-box",
      }}
    >
      {items.map((item, i) => {
        const Icon = ICONS[item.icon];
        const selected = i === payload.selectedIndex;
        return (
          // eslint-disable-next-line jsx-a11y/interactive-supports-focus
          <div
            key={`${item.icon}-${item.url}-${i}`}
            role="option"
            aria-selected={selected}
            className={selected ? `${styles.row} ${styles.rowSelected}` : styles.row}
            style={{ height: item.sublabel ? ROW_HEIGHT : PLAIN_ROW_HEIGHT }}
            onMouseDown={(e) => {
              e.preventDefault();
              pick(item.url);
            }}
          >
            <Icon size={13} strokeWidth={2.25} style={{ flexShrink: 0, opacity: 0.7 }} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.label}</div>
              {item.sublabel && (() => {
                const { domain, path } = splitAddress(item.sublabel);
                return (
                  <div style={{ display: "flex", minWidth: 0, fontSize: 11, opacity: 0.6 }}>
                    <span style={{ flexShrink: 0 }}>{domain}</span>
                    {path && (
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {path}
                      </span>
                    )}
                  </div>
                );
              })()}
            </div>

            {item.icon === "history" && (
              <button
                type="button"
                className={styles.remove}
                aria-label={t("Remove {0} from history", { 0: item.label })}
                title={t("Remove from history (Shift+Delete)")}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  forget(item.url);
                }}
              >
                <X size={13} strokeWidth={2.75} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
