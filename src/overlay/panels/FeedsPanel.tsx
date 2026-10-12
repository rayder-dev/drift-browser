import { emitTo } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Rss } from "lucide-react";
import { hideOverlay } from "../../lib/tauriApi";
import type { Feed } from "../../lib/tauriApi";

import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

export interface FeedsPayload {
  feeds: Feed[];
}

/**
 * The feeds a page says it publishes.
 *
 * Two things to do with one, and this offers both rather than guessing:
 * copy the address, which is what someone with a reader elsewhere wants, or
 * open it, which is what someone checking whether it is the right feed
 * wants. Nothing here subscribes to anything — see `src-tauri/src/feeds.rs`
 * on why discovery and reading are deliberately separate.
 */
export function FeedsPanel({ payload }: { payload: FeedsPayload }) {
  const [copied, setCopied] = useState<string | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
  }, []);

  function copy(url: string) {
    void navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopied(url);
        if (resetTimer.current) clearTimeout(resetTimer.current);
        // Long enough to be read, short enough that the row is back to
        // normal before anyone comes back to copy a second one.
        resetTimer.current = setTimeout(
          () => setCopied((current) => (current === url ? null : current)),
          1500,
        );
      })
      .catch(() => {
        // Clipboard access can be refused; saying nothing would look like
        // the button did nothing at all.
        setCopied("failed");
      });
  }

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        padding: 8,
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
        border: "1px solid var(--border-soft)",
        borderRadius: 8,
        fontSize: 12.5,
        display: "flex",
        flexDirection: "column",
        gap: 4,
        overflowY: "auto",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, opacity: 0.65, padding: "0 2px 4px" }}>
        <Rss size={12} strokeWidth={2.25} />
        {payload.feeds.length === 1 ? t("This page has a feed") : `${payload.feeds.length} feeds`}
      </div>

      {payload.feeds.map((feed) => (
        <div key={feed.url} style={{ display: "flex", flexDirection: "column", gap: 2, padding: "3px 2px" }}>
          <span style={{ fontWeight: 500 }}>{feed.title}</span>
          <span
            style={{
              opacity: 0.55,
              fontSize: 11,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={feed.url}
          >
            {feed.url}
          </span>
          <div style={{ display: "flex", gap: 6, marginTop: 3 }}>
            <button
              type="button"
              style={buttonStyle}
              onClick={() => copy(feed.url)}
            >
              {copied === feed.url ? (
                <Check size={11} strokeWidth={2.5} />
              ) : (
                <Copy size={11} strokeWidth={2.25} />
              )}
              {copied === feed.url ? t("Copied") : copied === "failed" ? t("Copy failed") : t("Copy")}
            </button>
            <button
              type="button"
              style={buttonStyle}
              onClick={() => {
                // Through the chrome's own path, like every other panel.
                void hideOverlay();
                void emitTo(windowLabel(), "open-new-tab", { url: feed.url });
              }}
            >
              <ExternalLink size={11} strokeWidth={2.25} />
              {t("Open")}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

const buttonStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  padding: "3px 7px",
  fontSize: 11,
  border: "1px solid var(--border-soft)",
  borderRadius: 5,
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
};
