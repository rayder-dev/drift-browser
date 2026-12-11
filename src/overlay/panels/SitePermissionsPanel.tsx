import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import {
  clearSiteCookies,
  getSettings,
  getTabBlockedCount,
  getTabBlockedHosts,
  listSiteCookies,
  TrackerCount,
  listPermissions,
  hardReload,
  resizeOverlay,
  setPermission,
  updateSettings,
  PermissionKind,
  PermissionValue,
} from "../../lib/ipcApi";
import { KINDS } from "../../lib/permissionKinds";

import { t } from "../../i18n";

export interface SitePermissionsPayload {
  origin: string;
  tabId?: string | null;
  incognito?: boolean;
}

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
  const [blocked, setBlocked] = useState<{ count: number; hosts: TrackerCount[] } | null>(null);
  const [cookieCount, setCookieCount] = useState<number | null>(null);
  const [adblockAllowlist, setAdblockAllowlist] = useState<string[] | null>(null);
  const host = hostnameOf(payload.origin);
  const adsBlocked = !host || !(adblockAllowlist ?? []).some((entry) => coversHost(entry, host));
  const rootRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    const tabId = payload.tabId;
    if (!tabId) return;
    let cancelled = false;
    void Promise.all([getTabBlockedCount(tabId), getTabBlockedHosts(tabId)])
      .then(([count, hosts]) => {
        if (!cancelled) setBlocked({ count, hosts: hosts.slice(0, 4) });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [payload.tabId]);

  useEffect(() => {
    const name = hostnameOf(payload.origin);
    if (!name) return;
    let cancelled = false;
    void listSiteCookies(name, payload.tabId ?? undefined)
      .then((list) => {
        if (!cancelled) setCookieCount(list.length);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [payload.origin, payload.tabId, cleared]);

  function change(kind: PermissionKind, value: PermissionValue) {
    setValues((prev) => ({ ...prev, [kind]: value }));
    void setPermission(payload.origin, kind, value, payload.tabId ?? undefined);
  }

  function toggleAdblock() {
    if (!host || !adblockAllowlist) return;
    const next = adsBlocked
      ? [...adblockAllowlist, host]
      : adblockAllowlist.filter((entry) => !coversHost(entry, host));
    setAdblockAllowlist(next);
    void updateSettings({ adblockAllowlist: next }).then(() => {
      if (payload.tabId) void hardReload(payload.tabId);
    });
  }

  async function handleClearData() {
    const host = hostnameOf(payload.origin);
    if (!host) return;
    await clearSiteCookies(host, true, payload.tabId ?? undefined).catch((e) => console.error("clearing cookies failed:", e));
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
      <div style={{ display: "flex", flexDirection: "column", gap: 3, padding: "6px 8px", borderRadius: 6, background: "var(--bg-app)", fontSize: 12 }}>
        <div>{payload.origin.startsWith("https:") ? t("The connection is encrypted") : t("The connection is not encrypted")}</div>
        {blocked && (
          <div>
            {blocked.count > 0 ? t("Blocked on this page: {0}", { 0: blocked.count }) : t("Nothing blocked on this page")}
            {blocked.hosts.length > 0 && (
              <div style={{ opacity: 0.65, fontSize: 11, marginTop: 1 }}>
                {blocked.hosts.map((h) => `${h.host} (${h.count})`).join(", ")}
              </div>
            )}
          </div>
        )}
        {cookieCount !== null && <div>{t("Cookies of this site: {0}", { 0: cookieCount })}</div>}
      </div>
      {payload.incognito && (
        <div style={{ opacity: 0.7, fontSize: 11.5 }}>{t("In a private tab every site asks each time: nothing is kept for it.")}</div>
      )}
      {!payload.incognito && KINDS.map(({ kind, label, askLabel }) => (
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
            <option value="ask">{t(askLabel ?? "Ask")}</option>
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
