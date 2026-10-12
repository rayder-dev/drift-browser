import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import {
  clearSiteCookies,
  getSettings,
  listPermissions,
  hardReload,
  resizeOverlay,
  setPermission,
  updateSettings,
  PermissionKind,
  PermissionValue,
} from "../../lib/tauriApi";
import { KINDS } from "../../lib/permissionKinds";

import { t } from "../../i18n";

export interface SitePermissionsPayload {
  origin: string;
  /** Absent when no tab is active, in which case there is nothing to reload. */
  tabId?: string | null;
}

/** Whether `entry` on the allowlist covers `host` — the rule
 * `url_policy::host_matches_list` applies in Rust: the host itself, or any
 * subdomain of it. */
function coversHost(entry: string, host: string): boolean {
  const e = entry.trim().toLowerCase();
  return e.length > 0 && (host === e || host.endsWith(`.${e}`));
}

function hostnameOf(origin: string): string | null {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function SitePermissionsPanel({ payload }: { payload: SitePermissionsPayload }) {
  const [values, setValues] = useState<Partial<Record<PermissionKind, PermissionValue>>>({});
  const [cleared, setCleared] = useState(false);
  // Settings::adblock_allowlist in full, not just this host's membership —
  // toggling needs to send the whole list back (`updateSettings` patches
  // are whole-value replacement, not per-entry), so there's nothing to gain
  // from throwing away the rest of it after the initial fetch.
  const [adblockAllowlist, setAdblockAllowlist] = useState<string[] | null>(null);
  const host = hostnameOf(payload.origin);
  // Matched the way the blocker itself matches. An exact comparison showed a
  // site allowed through its parent domain ("example.com" on the list, the
  // page on www.example.com) as blocked, and the toggle then could not turn
  // the exception off.
  const adsBlocked = !host || !(adblockAllowlist ?? []).some((entry) => coversHost(entry, host));
  const rootRef = useRef<HTMLDivElement>(null);

  // The overlay window is sized before this renders; the panel's real height
  // depends on the language and on which rows show, so the window follows it
  // instead of cutting the bottom rows off.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const fit = () => void resizeOverlay(window.innerWidth, Math.ceil(el.scrollHeight));
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    void listPermissions(payload.origin).then(setValues);
  }, [payload.origin]);

  useEffect(() => {
    void getSettings().then((s) => setAdblockAllowlist(s.adblockAllowlist));
  }, []);

  function change(kind: PermissionKind, value: PermissionValue) {
    setValues((prev) => ({ ...prev, [kind]: value }));
    void setPermission(payload.origin, kind, value);
  }

  function toggleAdblock() {
    // Not before the list has arrived: toggling an empty stand-in sent back
    // a list of just this host, wiping every other site on it.
    if (!host || !adblockAllowlist) return;
    const next = adsBlocked
      ? [...adblockAllowlist, host]
      : adblockAllowlist.filter((entry) => !coversHost(entry, host));
    setAdblockAllowlist(next);
    // Reload once the setting has actually landed. Both the network filter
    // and the document-start cosmetic injection read the allowlist when a
    // navigation begins, so the change only takes effect on the next one —
    // reloading is what makes the toggle visibly do something, which matters
    // most in the case it exists for: a page broken by blocking.
    void updateSettings({ adblockAllowlist: next }).then(() => {
      if (payload.tabId) void hardReload(payload.tabId);
    });
  }

  async function handleClearData() {
    // The host, not the origin: this deletes the cookies filed under it one
    // by one. The old origin-based call passed a null cookie *name* to
    // DeleteCookies, which matches nothing — see
    // commands::site_data::clear_site_cookies.
    const host = hostnameOf(payload.origin);
    if (!host) return;
    await clearSiteCookies(host, true).catch((e) => console.error("clearing cookies failed:", e));
    setCleared(true);
    setTimeout(() => setCleared(false), 2000);
  }

  return (
    <div
      ref={rootRef}
      style={{
        width: "100%",
        boxSizing: "border-box",
        padding: 10,
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
        border: "1px solid var(--border-soft)",
        borderRadius: 8,
        fontSize: 12.5,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div
        style={{ opacity: 0.7, marginBottom: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        title={payload.origin}
      >
        {payload.origin}
      </div>
      {KINDS.map(({ kind, label }) => (
        <div key={kind} style={rowStyle}>
          <span style={labelStyle}>{t(label)}</span>
          <select
            value={values[kind] ?? "ask"}
            onChange={(e) => change(kind, e.target.value as PermissionValue)}
            style={{
              background: "var(--bg-app)",
              color: "var(--text-primary)",
              border: "1px solid var(--border-soft, #444)",
              borderRadius: 4,
              fontSize: 12,
              padding: "2px 4px",
              flexShrink: 0,
            }}
          >
            <option value="ask">{t("Ask")}</option>
            <option value="allow">{t("Allow")}</option>
            <option value="deny">{t("Block")}</option>
          </select>
        </div>
      ))}
      {host && (
        <div style={rowStyle}>
          <span style={labelStyle}>{t("Block ads & trackers")}</span>
          <input type="checkbox" checked={adsBlocked} disabled={!adblockAllowlist} onChange={toggleAdblock} style={{ flexShrink: 0 }} />
        </div>
      )}
      {/* The recovery path for a false positive. Over-blocking looks like a
          site that simply does not work, and the person hitting it has no
          reason to suspect the blocker — so the fix has to be one obvious
          click from the page itself, not a hostname typed into Settings. */}
      {host && adblockAllowlist && adsBlocked && (
        <button
          onClick={toggleAdblock}
          style={{
            background: "transparent",
            color: "var(--text-secondary, #999)",
            border: "1px solid var(--border-soft, #444)",
            borderRadius: 4,
            fontSize: 11.5,
            padding: "4px 6px",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          {t("This site looks broken – turn blocking off here")}
        </button>
      )}
      <div style={{ borderTop: "1px solid var(--border-soft, #444)", marginTop: 4, paddingTop: 8 }}>
        <button
          onClick={() => void handleClearData()}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            background: "transparent",
            border: "1px solid var(--border-soft, #444)",
            borderRadius: 4,
            color: cleared ? "var(--accent, #4ea1ff)" : "inherit",
            fontSize: 12,
            padding: "5px 8px",
            cursor: "pointer",
          }}
        >
          <Trash2 size={12} strokeWidth={2.25} />
          {cleared ? t("Cookies cleared") : t("Clear cookies for this site")}
        </button>
      </div>
    </div>
  );
}

/** Label and control on one line, the label wrapping rather than pushing
 * the control out of the panel. */
const rowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 10,
};

const labelStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  lineHeight: 1.3,
};
