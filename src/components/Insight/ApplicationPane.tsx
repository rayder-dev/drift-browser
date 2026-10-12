import { ReactNode, useCallback, useEffect, useState } from "react";
import { Ban, Database, FileJson, Plus, RefreshCw, Trash2 } from "lucide-react";
import { t, N_ } from "../../i18n";
import { copyText, formatBytes } from "./format";
import { JsonTree, parseJson } from "./JsonTree";
import { ObjectTree, ValueInline } from "./ObjectView";
import type { Cookie, FrameTree, Payload, RemoteObject } from "./protocol";
import type { DevtoolsSession } from "./session";
import { Check, Column, cx, DataGrid, Empty, Filter, InlineInput, Split, ToolButton, Toolbar, ToolSep, useMenu } from "./ui";
import s from "./DevTools.module.css";

interface Origin {
  origin: string;
  frameId: string;
  url: string;
  storageKey?: string;
}

type View =
  | { kind: "overview" }
  | { kind: "manifest" }
  | { kind: "workers" }
  | { kind: "local" | "session"; origin: Origin }
  | { kind: "cookies"; origin: Origin }
  | { kind: "idb"; origin: Origin; database?: string; store?: string }
  | { kind: "cache"; origin: Origin; cacheId?: string; cacheName?: string };

function viewKey(v: View): string {
  switch (v.kind) {
    case "local":
    case "session":
    case "cookies":
      return `${v.kind}:${v.origin.origin}`;
    case "idb":
      return `idb:${v.origin.origin}:${v.database ?? ""}:${v.store ?? ""}`;
    case "cache":
      return `cache:${v.origin.origin}:${v.cacheId ?? ""}`;
    default:
      return v.kind;
  }
}

/** The page's origins, one per frame that has a real one. */
async function loadOrigins(session: DevtoolsSession): Promise<Origin[]> {
  const { frameTree } = await session.cdp.send("Page.getFrameTree");
  const found = new Map<string, Origin>();
  const walk = (tree: FrameTree) => {
    const origin = tree.frame.securityOrigin;
    if (origin && origin !== "null" && !origin.startsWith("://") && !found.has(origin)) {
      found.set(origin, { origin, frameId: tree.frame.id, url: tree.frame.url });
    }
    (tree.childFrames ?? []).forEach(walk);
  };
  walk(frameTree);
  const origins = [...found.values()];
  await Promise.all(
    origins.map(async (o) => {
      try {
        const { storageKey } = await session.cdp.send("Storage.getStorageKeyForFrame", { frameId: o.frameId });
        o.storageKey = storageKey;
      } catch {
        /* an older engine: the origin is the key */
      }
    }),
  );
  return origins;
}

function storageTarget(o: Origin): { storageKey: string } | { securityOrigin: string } {
  return o.storageKey ? { storageKey: o.storageKey } : { securityOrigin: o.origin };
}

export function ApplicationPane({ session, active }: { session: DevtoolsSession; active: boolean }) {
  const [origins, setOrigins] = useState<Origin[]>([]);
  const [view, setView] = useState<View>({ kind: "overview" });
  const [databases, setDatabases] = useState<Record<string, string[]>>({});
  const [caches, setCaches] = useState<Record<string, { cacheId: string; cacheName: string }[]>>({});

  const refresh = useCallback(async () => {
    try {
      const list = await loadOrigins(session);
      setOrigins(list);
      const dbs: Record<string, string[]> = {};
      const cs: Record<string, { cacheId: string; cacheName: string }[]> = {};
      await session.cdp.send("IndexedDB.enable").catch(() => {});
      await Promise.all(
        list.map(async (o) => {
          try {
            const { databaseNames } = await session.cdp.send("IndexedDB.requestDatabaseNames", storageTarget(o));
            dbs[o.origin] = databaseNames;
          } catch {
            dbs[o.origin] = [];
          }
          try {
            const { caches: names } = await session.cdp.send("CacheStorage.requestCacheNames", storageTarget(o));
            cs[o.origin] = names;
          } catch {
            cs[o.origin] = [];
          }
        }),
      );
      setDatabases(dbs);
      setCaches(cs);
    } catch {
      /* the page went away */
    }
  }, [session]);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh, session.url]);

  const item = (target: View, label: ReactNode, depth: number, icon?: ReactNode) => (
    <button
      key={viewKey(target)}
      type="button"
      className={cx(s.navItem, viewKey(view) === viewKey(target) && s.navItemActive)}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={() => setView(target)}
    >
      {icon}
      <span className={s.navLabel}>{label}</span>
    </button>
  );

  const sidebar = (
    <div className={s.navigator}>
      <Toolbar>
        <ToolButton icon={RefreshCw} title={t("Refresh")} onClick={() => void refresh()} />
      </Toolbar>
      <div className={s.navTree}>
        <div className={s.navGroup}>{t("Application")}</div>
        {item({ kind: "overview" }, t("Storage"), 0, <Database size={13} className={s.dim} />)}
        {item({ kind: "manifest" }, t("Manifest"), 0, <FileJson size={13} className={s.dim} />)}
        {item({ kind: "workers" }, t("Service workers"), 0, <Database size={13} className={s.dim} />)}
        <div className={s.navGroup}>{t("Local storage")}</div>
        {origins.map((o) => item({ kind: "local", origin: o }, o.origin, 1))}
        <div className={s.navGroup}>{t("Session storage")}</div>
        {origins.map((o) => item({ kind: "session", origin: o }, o.origin, 1))}
        <div className={s.navGroup}>IndexedDB</div>
        {origins.flatMap((o) =>
          (databases[o.origin] ?? []).map((db) => item({ kind: "idb", origin: o, database: db }, `${db} – ${o.origin}`, 1)),
        )}
        <div className={s.navGroup}>{t("Cookies")}</div>
        {origins.map((o) => item({ kind: "cookies", origin: o }, o.origin, 1))}
        <div className={s.navGroup}>{t("Cache storage")}</div>
        {origins.flatMap((o) =>
          (caches[o.origin] ?? []).map((c) => item({ kind: "cache", origin: o, cacheId: c.cacheId, cacheName: c.cacheName }, `${c.cacheName} – ${o.origin}`, 1)),
        )}
      </div>
    </div>
  );

  let content: ReactNode;
  switch (view.kind) {
    case "overview":
      content = <Overview session={session} origins={origins} onCleared={() => void refresh()} />;
      break;
    case "manifest":
      content = <Manifest session={session} />;
      break;
    case "workers":
      content = <Workers session={session} />;
      break;
    case "local":
    case "session":
      content = <DomStorageView key={viewKey(view)} session={session} origin={view.origin} local={view.kind === "local"} />;
      break;
    case "cookies":
      content = <CookiesView key={viewKey(view)} session={session} origin={view.origin} origins={origins} />;
      break;
    case "idb":
      content = <IndexedDbView key={viewKey(view)} session={session} origin={view.origin} database={view.database!} onDeleted={() => { setView({ kind: "overview" }); void refresh(); }} />;
      break;
    case "cache":
      content = <CacheView key={viewKey(view)} session={session} cacheId={view.cacheId!} onDeleted={() => { setView({ kind: "overview" }); void refresh(); }} />;
      break;
  }

  return (
    <div className={s.fill}>
      <Split id="application" sideFirst initial={210} min={140} first={<div className={s.appContent}>{content}</div>} second={sidebar} />
    </div>
  );
}

// ---- storage overview -----------------------------------------------------------------

const CLEARABLE = [
  { id: "cookies", label: N_("Cookies") },
  { id: "local_storage", label: N_("Local and session storage") },
  { id: "indexeddb", label: N_("IndexedDB") },
  { id: "cache_storage", label: N_("Cache storage") },
  { id: "service_workers", label: N_("Service workers") },
  { id: "file_systems", label: N_("File systems") },
];

function Overview({ session, origins, onCleared }: { session: DevtoolsSession; origins: Origin[]; onCleared: () => void }) {
  const origin = origins[0]?.origin;
  const [usage, setUsage] = useState<Payload | null>(null);
  const [types, setTypes] = useState<Set<string>>(() => new Set(CLEARABLE.map((c) => c.id)));
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!origin) return;
    let live = true;
    session.cdp
      .send("Storage.getUsageAndQuota", { origin })
      .then((u) => live && setUsage(u))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [session, origin, done]);
  if (!origin) return <Empty>{t("This page has no storage of its own.")}</Empty>;
  const breakdown = ((usage?.usageBreakdown ?? []) as { storageType: string; usage: number }[]).filter((b) => b.usage > 0);
  return (
    <div className={s.appSection}>
      <h3 className={s.appTitle}>{origin}</h3>
      {usage && (
        <div className={s.usage}>
          <div>
            {t("{0} used out of {1} quota", { 0: formatBytes(usage.usage), 1: formatBytes(usage.quota) })}
          </div>
          <div className={s.usageBar}>
            <span style={{ width: `${Math.min(100, (usage.usage / Math.max(usage.quota, 1)) * 100 * 50)}%` }} />
          </div>
          {breakdown.map((b) => (
            <div key={b.storageType} className={s.kv}>
              <span className={s.kvKey}>{b.storageType}</span>
              <span className={s.kvValue}>{formatBytes(b.usage)}</span>
            </div>
          ))}
        </div>
      )}
      <h4 className={s.appSubtitle}>{t("Clear site data")}</h4>
      <div className={s.checkList}>
        {CLEARABLE.map((c) => (
          <Check
            key={c.id}
            label={t(c.label)}
            checked={types.has(c.id)}
            onChange={(on) => {
              const next = new Set(types);
              if (on) next.add(c.id);
              else next.delete(c.id);
              setTypes(next);
            }}
          />
        ))}
      </div>
      <button
        type="button"
        className={s.primaryButton}
        disabled={types.size === 0}
        onClick={async () => {
          const storageTypes = [...types].join(",");
          await Promise.all(origins.map((o) => session.cdp.send("Storage.clearDataForOrigin", { origin: o.origin, storageTypes }).catch(() => {})));
          setDone(true);
          onCleared();
        }}
      >
        {t("Clear site data")}
      </button>
      {done && <span className={s.dim}> {t("Cleared.")}</span>}
    </div>
  );
}

function Manifest({ session }: { session: DevtoolsSession }) {
  const [manifest, setManifest] = useState<Payload | null>(null);
  useEffect(() => {
    let live = true;
    session.cdp
      .send("Page.getAppManifest")
      .then((m) => live && setManifest(m))
      .catch(() => live && setManifest({ url: "", errors: [] }));
    return () => {
      live = false;
    };
  }, [session]);
  if (!manifest) return <Empty>{t("Loading…")}</Empty>;
  if (!manifest.url) return <Empty>{t("No manifest detected.")}</Empty>;
  const data = manifest.data ? parseJson(manifest.data) : undefined;
  return (
    <div className={s.appSection}>
      <div className={s.kv}>
        <span className={s.kvKey}>URL</span>
        <span className={s.kvValue}>{manifest.url}</span>
      </div>
      {(manifest.errors as { message: string; critical: number }[]).map((e, i) => (
        <div key={i} className={cx(s.kv, e.critical ? s.netError : undefined)}>
          {e.message}
        </div>
      ))}
      {data !== undefined && <JsonTree value={data} open />}
    </div>
  );
}

interface WorkerInfo {
  registrationId: string;
  scopeURL: string;
  versions: { versionId: string; scriptURL: string; runningStatus: string; status: string }[];
}

function Workers({ session }: { session: DevtoolsSession }) {
  const [workers, setWorkers] = useState<Map<string, WorkerInfo>>(new Map());
  const [bypass, setBypass] = useState(false);
  const [updateOnReload, setUpdateOnReload] = useState(false);
  useEffect(() => {
    const offRegistrations = session.cdp.on("ServiceWorker.workerRegistrationUpdated", (p) =>
      setWorkers((prev) => {
        const next = new Map(prev);
        for (const r of p.registrations) {
          if (r.isDeleted) next.delete(r.registrationId);
          else next.set(r.registrationId, { registrationId: r.registrationId, scopeURL: r.scopeURL, versions: prev.get(r.registrationId)?.versions ?? [] });
        }
        return next;
      }),
    );
    const offVersions = session.cdp.on("ServiceWorker.workerVersionUpdated", (p) =>
      setWorkers((prev) => {
        const next = new Map(prev);
        for (const v of p.versions) {
          const reg = next.get(v.registrationId);
          if (!reg) continue;
          const versions = reg.versions.filter((x) => x.versionId !== v.versionId);
          if (v.status !== "redundant") versions.push(v);
          next.set(v.registrationId, { ...reg, versions });
        }
        return next;
      }),
    );
    session.cdp.fire("ServiceWorker.enable");
    return () => {
      offRegistrations();
      offVersions();
    };
  }, [session]);
  const list = [...workers.values()];
  return (
    <div className={s.appSection}>
      <div className={s.checkList}>
        <Check
          label={t("Update on reload")}
          checked={updateOnReload}
          onChange={(v) => {
            setUpdateOnReload(v);
            session.cdp.fire("ServiceWorker.setForceUpdateOnPageLoad", { forceUpdateOnPageLoad: v });
          }}
        />
        <Check
          label={t("Bypass for network")}
          checked={bypass}
          onChange={(v) => {
            setBypass(v);
            session.cdp.fire("Network.setBypassServiceWorker", { bypass: v });
          }}
        />
      </div>
      {list.length === 0 && <Empty>{t("No service workers on this page.")}</Empty>}
      {list.map((w) => (
        <div key={w.registrationId} className={s.workerCard}>
          <div className={s.appSubtitle}>{w.scopeURL}</div>
          {w.versions.map((v) => (
            <div key={v.versionId} className={s.kv}>
              <span className={s.kvKey}>#{v.versionId}</span>
              <span className={s.kvValue}>
                {v.status} · {v.runningStatus} · {v.scriptURL}
              </span>
            </div>
          ))}
          <div className={s.buttonRow}>
            <button type="button" className={s.textButton} onClick={() => session.cdp.fire("ServiceWorker.updateRegistration", { scopeURL: w.scopeURL })}>
              {t("Update")}
            </button>
            <button type="button" className={s.textButton} onClick={() => session.cdp.fire("ServiceWorker.startWorker", { scopeURL: w.scopeURL })}>
              {t("Start")}
            </button>
            {w.versions.map((v) => (
              <button key={v.versionId} type="button" className={s.textButton} onClick={() => session.cdp.fire("ServiceWorker.stopWorker", { versionId: v.versionId })}>
                {t("Stop")}
              </button>
            ))}
            <button type="button" className={s.textButton} onClick={() => session.cdp.fire("ServiceWorker.unregister", { scopeURL: w.scopeURL })}>
              {t("Unregister")}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---- key/value storage -------------------------------------------------------------------

function ValuePreview({ value }: { value: string | undefined }) {
  if (value === undefined) return <Empty>{t("Select a value to preview")}</Empty>;
  const json = parseJson(value);
  return <div className={s.valuePreview}>{json !== undefined && typeof json === "object" ? <JsonTree value={json} open /> : <pre>{value}</pre>}</div>;
}

function DomStorageView({ session, origin, local }: { session: DevtoolsSession; origin: Origin; local: boolean }) {
  const storageId = { ...storageTarget(origin), isLocalStorage: local };
  const [items, setItems] = useState<[string, string][] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<{ key: string; part: "key" | "value" } | null>(null);
  const [adding, setAdding] = useState(false);
  const [openMenu, menu] = useMenu();

  const load = useCallback(async () => {
    try {
      const { entries } = await session.cdp.send("DOMStorage.getDOMStorageItems", { storageId });
      setItems(entries);
    } catch (e) {
      setItems([]);
      console.error(e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, origin.origin, local]);

  useEffect(() => {
    session.cdp.fire("DOMStorage.enable");
    void load();
    const events = ["DOMStorage.domStorageItemAdded", "DOMStorage.domStorageItemRemoved", "DOMStorage.domStorageItemUpdated", "DOMStorage.domStorageItemsCleared"];
    const offs = events.map((e) => session.cdp.on(e, () => void load()));
    return () => offs.forEach((off) => off());
  }, [session, load]);

  const setItem = async (key: string, value: string) => {
    await session.cdp.send("DOMStorage.setDOMStorageItem", { storageId, key, value }).catch(() => {});
    await load();
  };
  const remove = async (key: string) => {
    await session.cdp.send("DOMStorage.removeDOMStorageItem", { storageId, key }).catch(() => {});
    await load();
  };

  const rows = (items ?? []).filter(([k, v]) => !filter || k.toLowerCase().includes(filter.toLowerCase()) || v.toLowerCase().includes(filter.toLowerCase()));
  const columns: Column<[string, string]>[] = [
    {
      id: "key",
      label: t("Key"),
      width: "minmax(120px, 0.4fr)",
      sort: (a, b) => a[0].localeCompare(b[0]),
      render: ([k, v]) =>
        editing?.key === k && editing.part === "key" ? (
          <InlineInput
            initial={k}
            onCommit={async (next) => {
              setEditing(null);
              if (next && next !== k) {
                await setItem(next, v);
                await remove(k);
              }
            }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          k
        ),
    },
    {
      id: "value",
      label: t("Value"),
      width: "1fr",
      render: ([k, v]) =>
        editing?.key === k && editing.part === "value" ? (
          <InlineInput
            initial={v}
            onCommit={(next) => {
              setEditing(null);
              if (next !== v) void setItem(k, next);
            }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          v
        ),
    },
  ];

  return (
    <div className={s.storageView}>
      <Toolbar>
        <ToolButton icon={RefreshCw} title={t("Refresh")} onClick={() => void load()} />
        <Filter value={filter} onChange={setFilter} placeholder={t("Filter")} />
        <ToolButton icon={Plus} title={t("Add item")} onClick={() => setAdding(true)} />
        <ToolButton icon={Trash2} title={t("Delete selected")} disabled={!selected} onClick={() => selected && void remove(selected)} />
        <ToolButton icon={Ban} title={t("Clear all")} onClick={async () => {
          await session.cdp.send("DOMStorage.clear", { storageId }).catch(() => {});
          await load();
        }} />
      </Toolbar>
      {adding && (
        <div className={s.addRow}>
          <InlineInput
            initial=""
            onCommit={(key) => {
              setAdding(false);
              if (key.trim()) void setItem(key.trim(), "");
            }}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}
      <Split
        id="storage-preview"
        vertical
        initial={140}
        min={60}
        first={
          <DataGrid
            columns={columns}
            rows={rows}
            rowKey={([k]) => k}
            selected={selected}
            onSelect={([k]) => setSelected(k)}
            onActivate={([k]) => setEditing({ key: k, part: "value" })}
            onContextMenu={(e, [k, v]) =>
              openMenu(e, [
                { label: t("Edit key"), onClick: () => setEditing({ key: k, part: "key" }) },
                { label: t("Edit value"), onClick: () => setEditing({ key: k, part: "value" }) },
                { label: t("Copy value"), onClick: () => void copyText(v) },
                { label: t("Delete"), onClick: () => void remove(k) },
              ])
            }
            empty={items === null ? t("Loading…") : t("No items.")}
          />
        }
        second={<ValuePreview value={items?.find(([k]) => k === selected)?.[1]} />}
      />
      {menu}
    </div>
  );
}

function expiresLabel(c: Cookie): string {
  if (c.session || c.expires <= 0) return t("Session");
  return new Date(c.expires * 1000).toISOString();
}

function CookiesView({ session, origin, origins }: { session: DevtoolsSession; origin: Origin; origins: Origin[] }) {
  const [cookies, setCookies] = useState<Cookie[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [openMenu, menu] = useMenu();
  const key = (c: Cookie) => `${c.name}|${c.domain}|${c.path}`;

  const load = useCallback(async () => {
    const urls = [origin.url, ...origins.filter((o) => o.origin === origin.origin).map((o) => o.url)].filter((u) => /^https?:/.test(u));
    try {
      const { cookies } = await session.cdp.send("Network.getCookies", { urls: urls.length ? urls : undefined });
      setCookies(cookies);
    } catch {
      setCookies([]);
    }
  }, [session, origin, origins]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (c: Cookie) => {
    await session.cdp.send("Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path }).catch(() => {});
    await load();
  };
  const setValue = async (c: Cookie, value: string) => {
    await session.cdp
      .send("Network.setCookie", {
        name: c.name,
        value,
        domain: c.domain,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        expires: c.session ? undefined : c.expires,
        priority: c.priority,
      })
      .catch(() => {});
    await load();
  };

  const rows = (cookies ?? []).filter((c) => !filter || c.name.toLowerCase().includes(filter.toLowerCase()) || c.value.toLowerCase().includes(filter.toLowerCase()));
  const yes = (v: boolean) => (v ? "✓" : "");
  const columns: Column<Cookie>[] = [
    { id: "name", label: t("Name"), width: "minmax(100px, 0.6fr)", render: (c) => c.name, sort: (a, b) => a.name.localeCompare(b.name) },
    {
      id: "value",
      label: t("Value"),
      width: "minmax(120px, 1fr)",
      render: (c) =>
        editing === key(c) ? (
          <InlineInput
            initial={c.value}
            onCommit={(v) => {
              setEditing(null);
              if (v !== c.value) void setValue(c, v);
            }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          c.value
        ),
    },
    { id: "domain", label: t("Domain"), width: "minmax(90px, 0.5fr)", render: (c) => c.domain, sort: (a, b) => a.domain.localeCompare(b.domain) },
    { id: "path", label: t("Path"), width: "60px", render: (c) => c.path },
    { id: "expires", label: t("Expires"), width: "150px", render: expiresLabel, sort: (a, b) => a.expires - b.expires },
    { id: "size", label: t("Size"), width: "48px", align: "right", render: (c) => c.size, sort: (a, b) => a.size - b.size },
    { id: "httpOnly", label: N_("HttpOnly"), width: "64px", render: (c) => yes(c.httpOnly) },
    { id: "secure", label: N_("Secure"), width: "56px", render: (c) => yes(c.secure) },
    { id: "sameSite", label: N_("SameSite"), width: "68px", render: (c) => c.sameSite ?? "" },
  ];
  const current = cookies?.find((c) => key(c) === selected);

  return (
    <div className={s.storageView}>
      <Toolbar>
        <ToolButton icon={RefreshCw} title={t("Refresh")} onClick={() => void load()} />
        <Filter value={filter} onChange={setFilter} placeholder={t("Filter")} />
        <ToolButton icon={Trash2} title={t("Delete selected")} disabled={!current} onClick={() => current && void remove(current)} />
        <ToolSep />
        <ToolButton icon={Ban} title={t("Clear all cookies")} onClick={async () => {
          await Promise.all(rows.map((c) => session.cdp.send("Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path }).catch(() => {})));
          await load();
        }} />
      </Toolbar>
      <Split
        id="cookie-preview"
        vertical
        initial={110}
        min={60}
        first={
          <DataGrid
            columns={columns}
            rows={rows}
            rowKey={key}
            selected={selected}
            onSelect={(c) => setSelected(key(c))}
            onActivate={(c) => setEditing(key(c))}
            onContextMenu={(e, c) =>
              openMenu(e, [
                { label: t("Edit value"), onClick: () => setEditing(key(c)) },
                { label: t("Copy value"), onClick: () => void copyText(c.value) },
                { label: t("Delete"), onClick: () => void remove(c) },
              ])
            }
            empty={cookies === null ? t("Loading…") : t("No cookies.")}
          />
        }
        second={<ValuePreview value={current ? decodeURIComponentSafe(current.value) : undefined} />}
      />
      {menu}
    </div>
  );
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// ---- IndexedDB ---------------------------------------------------------------------------

interface IdbEntry {
  key: RemoteObject;
  primaryKey: RemoteObject;
  value: RemoteObject;
}

function IndexedDbView({ session, origin, database, onDeleted }: { session: DevtoolsSession; origin: Origin; database: string; onDeleted: () => void }) {
  const [info, setInfo] = useState<Payload | null>(null);
  const [store, setStore] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ entries: IdbEntry[]; hasMore: boolean } | null>(null);
  const target = storageTarget(origin);
  const PAGE = 50;

  useEffect(() => {
    let live = true;
    session.cdp
      .send("IndexedDB.requestDatabase", { ...target, databaseName: database })
      .then(({ databaseWithObjectStores }) => {
        if (!live) return;
        setInfo(databaseWithObjectStores);
        setStore((current) => current ?? databaseWithObjectStores.objectStores[0]?.name ?? null);
      })
      .catch(() => live && setInfo({ name: database, version: 0, objectStores: [] }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, database, origin.origin]);

  const load = useCallback(async () => {
    if (!store) return;
    setData(null);
    try {
      const r = await session.cdp.send("IndexedDB.requestData", {
        ...target,
        databaseName: database,
        objectStoreName: store,
        indexName: "",
        skipCount: page * PAGE,
        pageSize: PAGE,
      });
      setData({ entries: r.objectStoreDataEntries, hasMore: r.hasMore });
    } catch {
      setData({ entries: [], hasMore: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, database, store, page]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!info) return <Empty>{t("Loading…")}</Empty>;
  return (
    <div className={s.storageView}>
      <Toolbar>
        <span className={s.appSubtitle}>
          {info.name} <span className={s.dim}>v{info.version}</span>
        </span>
        <ToolSep />
        {info.objectStores.map((os: { name: string }) => (
          <button key={os.name} type="button" className={cx(s.chip, store === os.name && s.chipActive)} onClick={() => { setStore(os.name); setPage(0); }}>
            {os.name}
          </button>
        ))}
        <ToolSep />
        <ToolButton icon={RefreshCw} title={t("Refresh")} onClick={() => void load()} />
        <ToolButton
          icon={Ban}
          title={t("Clear object store")}
          disabled={!store}
          onClick={async () => {
            await session.cdp.send("IndexedDB.clearObjectStore", { ...target, databaseName: database, objectStoreName: store }).catch(() => {});
            void load();
          }}
        />
        <ToolButton
          icon={Trash2}
          title={t("Delete database")}
          onClick={async () => {
            await session.cdp.send("IndexedDB.deleteDatabase", { ...target, databaseName: database }).catch(() => {});
            onDeleted();
          }}
        />
      </Toolbar>
      <div className={s.idbList}>
        {!data && <Empty>{t("Loading…")}</Empty>}
        {data?.entries.length === 0 && <Empty>{t("No data.")}</Empty>}
        {data?.entries.map((entry, i) => (
          <div key={i} className={s.idbRow}>
            <span className={s.dim}>{page * PAGE + i}</span>
            <span className={s.idbKey}>
              <ValueInline obj={entry.primaryKey} session={session} />
            </span>
            <span className={s.idbValue}>
              <ObjectTree obj={entry.value} session={session} />
            </span>
          </div>
        ))}
      </div>
      <div className={s.statusBar}>
        <button type="button" className={s.textButton} disabled={page === 0} onClick={() => setPage(page - 1)}>
          ‹ {t("Previous")}
        </button>
        <button type="button" className={s.textButton} disabled={!data?.hasMore} onClick={() => setPage(page + 1)}>
          {t("Next")} ›
        </button>
      </div>
    </div>
  );
}

// ---- Cache storage --------------------------------------------------------------------------

interface CacheEntry {
  requestURL: string;
  requestMethod: string;
  responseStatus: number;
  responseStatusText: string;
  responseType: string;
  responseTime: number;
}

function CacheView({ session, cacheId, onDeleted }: { session: DevtoolsSession; cacheId: string; onDeleted: () => void }) {
  const [entries, setEntries] = useState<CacheEntry[] | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const { cacheDataEntries } = await session.cdp.send("CacheStorage.requestEntries", { cacheId, skipCount: 0, pageSize: 1000, pathFilter: filter });
      setEntries(cacheDataEntries);
    } catch {
      setEntries([]);
    }
  }, [session, cacheId, filter]);
  useEffect(() => {
    void load();
  }, [load]);
  const columns: Column<CacheEntry>[] = [
    { id: "url", label: t("Name"), width: "1fr", render: (e) => e.requestURL, sort: (a, b) => a.requestURL.localeCompare(b.requestURL) },
    { id: "type", label: t("Response type"), width: "100px", render: (e) => e.responseType },
    { id: "status", label: t("Status"), width: "60px", render: (e) => e.responseStatus },
    { id: "time", label: t("Time cached"), width: "170px", render: (e) => new Date(e.responseTime * 1000).toLocaleString() },
  ];
  return (
    <div className={s.storageView}>
      <Toolbar>
        <ToolButton icon={RefreshCw} title={t("Refresh")} onClick={() => void load()} />
        <Filter value={filter} onChange={setFilter} placeholder={t("Filter by path")} />
        <ToolButton
          icon={Trash2}
          title={t("Delete selected")}
          disabled={!selected}
          onClick={async () => {
            await session.cdp.send("CacheStorage.deleteEntry", { cacheId, request: selected }).catch(() => {});
            void load();
          }}
        />
        <ToolButton
          icon={Ban}
          title={t("Delete cache")}
          onClick={async () => {
            await session.cdp.send("CacheStorage.deleteCache", { cacheId }).catch(() => {});
            onDeleted();
          }}
        />
      </Toolbar>
      <DataGrid columns={columns} rows={entries ?? []} rowKey={(e) => e.requestURL} selected={selected} onSelect={(e) => setSelected(e.requestURL)} empty={entries === null ? t("Loading…") : t("No entries.")} />
    </div>
  );
}
