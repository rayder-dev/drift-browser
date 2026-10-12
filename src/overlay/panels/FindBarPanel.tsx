import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { clearFind, findInPage, findNext, findPrev, hideOverlay } from "../../lib/tauriApi";
import { t } from "../../i18n";

export interface FindBarPayload {
  tabId: string;
}

const DEBOUNCE_MS = 150;

// Match count/current-position isn't shown here — it's rendered by a small
// badge the injected find script (src-tauri/src/find/mod.rs) draws directly
// into the page itself, since content webviews have no Tauri IPC capability
// to report that back to this (separate) overlay webview securely.
export function FindBarPanel({ payload }: { payload: FindBarPayload }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  // The highlights and the in-page badge belong to this bar, and the bar is
  // one occupant of a shared overlay webview: anything else that opens a
  // dropdown, and anything that hides the overlay (a modal opening, say),
  // takes it off screen without going through `close` below. The page was
  // then left marked up with no bar left to control it — the only way back
  // was to reopen find and press Escape. Clearing on unmount covers every
  // one of those exits, `close`'s own call included; a second clear is a
  // no-op, and a tab that has since closed simply has nothing to clear.
  useEffect(() => {
    const tabId = payload.tabId;
    return () => {
      void clearFind(tabId).catch(() => {});
    };
  }, [payload.tabId]);

  function close() {
    void clearFind(payload.tabId);
    void hideOverlay();
  }

  function handleChange(value: string) {
    setQuery(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void findInPage(payload.tabId, value);
    }, DEBOUNCE_MS);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      // Typed and pressed Enter inside the debounce: the search for what is
      // in the box has not run yet, and stepping now walked the matches of
      // the text from before the last keystrokes. Run it instead — it lands
      // on the first match, which is what Enter is asking for.
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
        void findInPage(payload.tabId, query);
        return;
      }
      void (e.shiftKey ? findPrev(payload.tabId) : findNext(payload.tabId));
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  }

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        width: "100%",
        height: "100%",
        padding: "0 6px",
        boxSizing: "border-box",
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
        border: "1px solid var(--border-soft)",
        borderRadius: 8,
      }}
    >
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t("Find in page")}
        style={{
          flex: 1,
          border: "none",
          outline: "none",
          background: "transparent",
          color: "inherit",
          fontSize: 13,
          minWidth: 0,
        }}
      />
      <button
        onClick={() => void findPrev(payload.tabId)}
        title={t("Previous match")}
        style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", display: "flex" }}
      >
        <ChevronUp size={15} strokeWidth={2.25} />
      </button>
      <button
        onClick={() => void findNext(payload.tabId)}
        title={t("Next match")}
        style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", display: "flex" }}
      >
        <ChevronDown size={15} strokeWidth={2.25} />
      </button>
      <button
        onClick={close}
        title={t("Close")}
        style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", display: "flex" }}
      >
        <X size={15} strokeWidth={2.25} />
      </button>
    </div>
  );
}
