import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "../lib/events";
import { Check, ChevronDown, ChevronRight, Cookie, Pencil, Trash2, X } from "lucide-react";
import {
  clearSiteCookies,
  deleteSiteCookie,
  listSiteCookies,
  listSiteData,
  requestSiteStorageClear,
  requestSiteStorageEstimate,
  saveSiteCookie,
  SiteCookie,
  SiteData,
} from "../lib/ipcApi";
import styles from "./SitePermissionsPage.module.css";
import { getUiLanguage, t, tn, fixed1 } from "../i18n";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${t("B")}`;
  if (bytes < 1024 * 1024) return `${fixed1(bytes / 1024)} ${t("KB")}`;
  return `${fixed1(bytes / (1024 * 1024))} ${t("MB")}`;
}

function formatExpiry(cookie: SiteCookie): string {
  if (cookie.expires === null) return t("until the browser closes");
  return new Date(cookie.expires * 1000).toLocaleDateString(getUiLanguage());
}

function truncate(value: string, max = 72): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}


interface CookieDraft {
  name: string;
  value: string;
  domain: string;
  path: string;
  expiresDate: string;
  secure: boolean;
  httpOnly: boolean;
}

function draftFrom(cookie: SiteCookie | null): CookieDraft {
  return {
    name: cookie?.name ?? "",
    value: cookie?.value ?? "",
    domain: cookie?.domain ?? "",
    path: cookie?.path ?? "/",
    expiresDate:
      cookie?.expires != null
        ? new Date(cookie.expires * 1000).toLocaleDateString("sv-SE")
        : "",
    secure: cookie?.secure ?? false,
    httpOnly: cookie?.httpOnly ?? false,
  };
}

function CookieEditor({
  host,
  original,
  onDone,
  onCancel,
}: {
  host: string;
  original: SiteCookie | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<CookieDraft>(() =>
    original ? draftFrom(original) : { ...draftFrom(null), domain: host },
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function save() {
    setSaving(true);
    setError(null);
    const expires = draft.expiresDate
      ? new Date(`${draft.expiresDate}T00:00:00`).getTime() / 1000
      : null;

    void saveSiteCookie({
      domain: draft.domain.trim() || host,
      name: draft.name.trim(),
      value: draft.value,
      path: draft.path.trim() || "/",
      expires,
      secure: draft.secure,
      httpOnly: draft.httpOnly,
    })
      .then(async () => {
        const identityChanged =
          original &&
          (original.name !== draft.name.trim() ||
            original.path !== draft.path.trim() ||
            original.domain !== (draft.domain.trim() || host));
        if (identityChanged) {
          await deleteSiteCookie(host, original.name, original.path, original.domain).catch(() => false);
        }
        onDone();
      })
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setSaving(false));
  }

  return (
    <div className={styles.cookieRow} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <input
        className={styles.cookieEditInput}
        placeholder={t("Name")}
        value={draft.name}
        spellCheck={false}
        onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
      />
      <textarea
        className={styles.cookieEditInput}
        placeholder={t("Value")}
        value={draft.value}
        spellCheck={false}
        style={{ minHeight: 46, resize: "vertical", fontFamily: "var(--font-mono)" }}
        onChange={(e) => setDraft((d) => ({ ...d, value: e.target.value }))}
      />
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <input
          className={styles.cookieEditInput}
          placeholder={t("domain")}
          title={t("A leading dot means every subdomain; without one, this host only")}
          value={draft.domain}
          spellCheck={false}
          style={{ width: 160 }}
          onChange={(e) => setDraft((d) => ({ ...d, domain: e.target.value }))}
        />
        <input
          className={styles.cookieEditInput}
          placeholder="/"
          value={draft.path}
          spellCheck={false}
          style={{ width: 110 }}
          onChange={(e) => setDraft((d) => ({ ...d, path: e.target.value }))}
        />
        <input
          className={styles.cookieEditInput}
          type="date"
          title={t("Empty means the cookie lasts only until the browser closes")}
          value={draft.expiresDate}
          style={{ width: 150 }}
          onChange={(e) => setDraft((d) => ({ ...d, expiresDate: e.target.value }))}
        />
        <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <input
            type="checkbox"
            checked={draft.secure}
            onChange={(e) => setDraft((d) => ({ ...d, secure: e.target.checked }))}
          />
          {t("secure")}
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <input
            type="checkbox"
            checked={draft.httpOnly}
            onChange={(e) => setDraft((d) => ({ ...d, httpOnly: e.target.checked }))}
          />
          {t("http-only")}
        </label>
      </div>

      {error && <span style={{ color: "var(--danger, #c33)" }}>{error}</span>}

      <div style={{ display: "flex", gap: 6 }}>
        <button
          type="button"
          className={styles.cookieEditButton}
          disabled={!draft.name.trim() || saving}
          onClick={save}
        >
          <Check size={12} strokeWidth={2.5} />
          {saving ? t("Saving…") : t("Save")}
        </button>
        <button type="button" className={styles.cookieEditButton} onClick={onCancel}>
          <X size={12} strokeWidth={2.5} />
          {t("Cancel")}
        </button>
      </div>
    </div>
  );
}

export function SiteDataSection() {
  const [sites, setSites] = useState<SiteData[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cookies, setCookies] = useState<SiteCookie[]>([]);
  const cookieRequest = useRef(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [estimates, setEstimates] = useState<Record<string, number | null>>({});

  const refresh = useCallback(() => {
    void listSiteData()
      .then(setSites)
      .catch(() => setSites([]))
      .finally(() => setLoaded(true));
  }, []);

  useEffect(refresh, [refresh]);

  useEffect(() => {
    const unlisten = listen<{ host: string; usage: number | null }>(
      "site-storage-estimate",
      (event) => {
        setEstimates((prev) => ({ ...prev, [event.payload.host]: event.payload.usage }));
      },
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  function toggle(host: string) {
    if (expanded === host) {
      setExpanded(null);
      return;
    }
    setExpanded(host);
    setCookies([]);
    const mine = ++cookieRequest.current;
    void listSiteCookies(host).then((list) => {
      if (mine === cookieRequest.current) setCookies(list);
    });
    void requestSiteStorageEstimate(host);
  }

  const [clearing, setClearing] = useState<string | null>(null);

  async function clearStorage(host: string) {
    setClearing(host);
    try {
      await requestSiteStorageClear(host);
    } catch {
      setEstimates((prev) => ({ ...prev, [host]: null }));
    } finally {
      setClearing(null);
    }
  }

  async function clear(host: string) {
    try {
      await clearSiteCookies(host);
    } catch (e) {
      console.error("clearing cookies failed:", e);
    }
    if (expanded === host) setExpanded(null);
    refresh();
  }

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return sites;
    return sites.filter((site) => site.host.includes(needle));
  }, [sites, filter]);

  const totals = useMemo(
    () => ({
      cookies: sites.reduce((sum, site) => sum + site.cookies, 0),
      bytes: sites.reduce((sum, site) => sum + site.bytes, 0),
    }),
    [sites],
  );

  return (
    <>
      <div className={styles.header} style={{ marginTop: 34 }}>
        <Cookie size={20} strokeWidth={2.25} className={styles.headerIcon} />
        <h1 className={styles.title}>{t("Site Data")}</h1>
      </div>

      {loaded && sites.length > 0 && (
        <>
          <div className={styles.sectionNote}>
            {t("{0} from {1}", { 0: tn(totals.cookies, "{n} cookie", "{n} cookies"), 1: tn(sites.length, "{n} site", "{n} sites") })}, {formatBytes(totals.bytes)}{" "}{t("in all. Local storage and databases are not in that figure: open a row to measure or clear them.")}
          </div>
          <input
            className={styles.filterInput}
            type="text"
            placeholder={t("Filter sites…")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </>
      )}

      {loaded && sites.length === 0 && (
        <div className={styles.empty}>
          {t("No site has stored a cookie yet.")}
        </div>
      )}

      {loaded && sites.length > 0 && filtered.length === 0 && (
        <div className={styles.empty}>{t("No sites match \"")}{filter}".</div>
      )}

      <div className={styles.list}>
        {filtered.map((site) => {
          const open = expanded === site.host;
          const estimate = estimates[site.host];
          return (
            <div className={styles.siteCard} key={site.host}>
              <div className={styles.siteRow}>
                <button
                  type="button"
                  className={styles.disclosure}
                  aria-expanded={open}
                  onClick={() => toggle(site.host)}
                >
                  {open ? (
                    <ChevronDown size={13} strokeWidth={2.5} />
                  ) : (
                    <ChevronRight size={13} strokeWidth={2.5} />
                  )}
                  <span className={styles.siteName}>{site.host}</span>
                </button>
                <span className={styles.siteMeta}>
                  {tn(site.cookies, "{n} cookie", "{n} cookies")}
                  {site.persistent > 0 && t(" · {0} kept", { 0: site.persistent })} · {formatBytes(site.bytes)}
                </span>
                <button className={styles.resetButton} onClick={() => void clear(site.host)}>
                  <Trash2 size={12} strokeWidth={2.25} />
                  {t("Clear")}
                </button>
              </div>

              {open && (
                <div className={styles.cookieList}>
                  <div className={styles.sectionNote} style={{ margin: "0 0 8px" }}>
                    {estimate === undefined
                      ? t("Local storage and databases: measuring…")
                      : estimate === null
                        ? t("Local storage and databases: could not be measured.")
                        : t("Local storage and databases: about {0}.", { 0: formatBytes(estimate) })}
                  </div>
                  <button
                      type="button"
                      className={styles.resetButton}
                      style={{ alignSelf: "flex-start", margin: "0 0 8px" }}
                      disabled={clearing === site.host}
                      onClick={() => void clearStorage(site.host)}
                    >
                      <Trash2 size={12} strokeWidth={2.25} />
                      {clearing === site.host ? t("Clearing…") : t("Clear local storage & databases")}
                    </button>
                  {cookies.length === 0 ? (
                    <div className={styles.empty} style={{ padding: "6px 0" }}>
                      {t("Reading…")}
                    </div>
                  ) : (
                    cookies.map((cookie) => {
                      const key = [cookie.name, cookie.domain, cookie.path].join(String.fromCharCode(0));
                      if (editing === key) {
                        return (
                          <CookieEditor
                            key={key}
                            host={site.host}
                            original={cookie}
                            onDone={() => {
                              setEditing(null);
                              void listSiteCookies(site.host).then(setCookies);
                              refresh();
                            }}
                            onCancel={() => setEditing(null)}
                          />
                        );
                      }
                      return (
                        <div className={styles.cookieRow} key={key} title={cookie.value}>
                          <span className={styles.cookieName}>{cookie.name}</span>
                          <span className={styles.cookieValue}>{truncate(cookie.value)}</span>
                          <span className={styles.cookieMeta}>
                            {cookie.domain}
                            {cookie.path !== "/" && cookie.path} · {formatExpiry(cookie)}
                            {cookie.secure && t(" · secure")}
                            {cookie.httpOnly && t(" · http-only")}
                          </span>
                          <span style={{ display: "flex", gap: 4 }}>
                            <button
                              type="button"
                              className={styles.cookieEditButton}
                              title={t("Edit this cookie")}
                              aria-label={t("Edit cookie {0}", { 0: cookie.name })}
                              onClick={() => setEditing(key)}
                            >
                              <Pencil size={12} strokeWidth={2.25} />
                            </button>
                            <button
                              type="button"
                              className={styles.cookieEditButton}
                              title={t("Delete this cookie")}
                              aria-label={t("Delete cookie {0}", { 0: cookie.name })}
                              onClick={() => {
                                void deleteSiteCookie(site.host, cookie.name, cookie.path, cookie.domain).then(() => {
                                  void listSiteCookies(site.host).then(setCookies);
                                  refresh();
                                });
                              }}
                            >
                              <Trash2 size={12} strokeWidth={2.25} />
                            </button>
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
