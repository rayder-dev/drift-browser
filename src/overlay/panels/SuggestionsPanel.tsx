import { useEffect, useRef, useState } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { Clock, Search, Star, X } from "lucide-react";
import { CustomEngine, removeHistoryEntry, SuggestionsResult } from "../../lib/tauriApi";
import { buildSearchUrl } from "../../lib/searchEngine";
import { splitAddress } from "../../lib/url";
import styles from "./SuggestionsPanel.module.css";
import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

/** Everything needed to turn a query into a search URL the same way the
 * address bar itself would. Travels as one piece because leaving a part of
 * it behind is not visible at the call site: without `customEngines` a
 * user-defined default engine silently resolved to Google, and the panel —
 * a separate webview — has no settings of its own to fall back on. */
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

/** Row heights, fixed so the address bar can size the dropdown to exactly
 * `VISIBLE_ROWS` of them before a single one is drawn: a row with a URL line
 * under its title, and a search row without one. */
export const ROW_HEIGHT = 44;
export const PLAIN_ROW_HEIGHT = 30;
/** Rows shown before the list scrolls. */
export const VISIBLE_ROWS = 5;
/** The panel's own padding and border, top and bottom together. */
export const PANEL_CHROME = 10;

/** Height of the dropdown for this list: its first `VISIBLE_ROWS` rows, the
 * rest reached by scrolling. It used to be fitted to every row there was, so
 * a long history ran the list most of the way down the screen. */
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
  // Removed here and now, without waiting for a fresh list from the address
  // bar: the point of this button is that the line disappears when you click
  // it. The backend has already been told; this is just the panel agreeing.
  const [removed, setRemoved] = useState<string[]>([]);
  const items = flatten(payload).filter(
    (item) => !(item.icon === "history" && removed.includes(item.url)),
  );
  const listRef = useRef<HTMLDivElement>(null);

  // Arrow keys move the selection from the address bar; past the fifth row
  // it would otherwise walk off the bottom of the visible list.
  useEffect(() => {
    const row = listRef.current?.children[payload.selectedIndex];
    if (row instanceof HTMLElement) row.scrollIntoView({ block: "nearest" });
  }, [payload.selectedIndex]);

  if (items.length === 0) return null;

  function pick(url: string) {
    void emitTo(windowLabel(), "address-suggestion-picked", { url });
  }

  /** Forgets a page the address bar keeps offering.
   *
   * Only on history rows. A bookmark is something the user made on purpose
   * and deleting it from a dropdown they opened to *go somewhere* would be a
   * trap; a search suggestion isn't stored here to begin with. */
  function forget(url: string) {
    setRemoved((prev) => [...prev, url]);
    void removeHistoryEntry(url);
    // So the address bar drops it from the list it is holding, and the
    // keyboard selection doesn't point at a row that is no longer there.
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
          // Options in a combobox listbox are deliberately not focusable:
          // focus stays in the address bar input and moves the selection via
          // ArrowUp/ArrowDown/Enter (see AddressBar.tsx's handleKeyDown),
          // which is the aria-activedescendant pattern. Giving each option a
          // tabIndex would break that — the input would lose focus and stop
          // receiving the very keys that drive this list.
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
                // Split, not one truncated string: `item.label` above is the
                // page's own `document.title` — fully attacker-controlled —
                // and a plain `text-overflow: ellipsis` on the raw URL
                // truncates from the *right*, which can push the real host
                // off-screen entirely while a spoofed title reads e.g.
                // "paypal.com — Sign in" above it. The domain gets
                // `flexShrink: 0` so it is always shown in full; only the
                // path (which can't itself claim to be a different site) is
                // allowed to shrink and truncate.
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

            {/* `onMouseDown` rather than `onClick`, and stopped there: the
                row's own mousedown navigates, and a click that both opened
                the page and deleted its history would be the worst possible
                outcome of pressing a delete button. */}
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
