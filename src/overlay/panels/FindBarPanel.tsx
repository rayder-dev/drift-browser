import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { clearFind, findInPage, findNext, findPrev, hideOverlay } from "../../lib/ipcApi";
import { t } from "../../i18n";

export interface FindBarPayload {
  tabId: string;
}

const DEBOUNCE_MS = 150;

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
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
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
