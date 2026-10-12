import { useEffect, useMemo, useState } from "react";
import { listen } from "../lib/events";
import { ShieldCheck, Trash2 } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import {
  listAllPermissions,
  removePermission,
  removeAllPermissionsForOrigin,
  setPermission,
  PermissionKind,
  PermissionValue,
} from "../lib/tauriApi";
import { KINDS } from "../lib/permissionKinds";
import { SiteDataSection } from "./SiteDataSection";
import styles from "./SitePermissionsPage.module.css";
import { t } from "../i18n";

type OriginPermissions = [string, Partial<Record<PermissionKind, PermissionValue>>];

export function SitePermissionsPage() {
  useTheme();

  const [entries, setEntries] = useState<OriginPermissions[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState("");

  function refresh() {
    void listAllPermissions().then((result) => {
      setEntries(result);
      setLoaded(true);
    });
  }

  useEffect(() => {
    refresh();
    const unlisten = listen("permissions-changed", refresh);
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  function change(origin: string, kind: PermissionKind, value: PermissionValue) {
    setEntries((prev) =>
      prev.map(([o, kinds]) => (o === origin ? [o, { ...kinds, [kind]: value }] : [o, kinds])),
    );
    if (value === "ask") {
      void removePermission(origin, kind);
    } else {
      void setPermission(origin, kind, value);
    }
  }

  async function handleReset(origin: string) {
    await removeAllPermissionsForOrigin(origin);
    setEntries((prev) => prev.filter(([o]) => o !== origin));
  }

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter(([origin]) => origin.toLowerCase().includes(needle));
  }, [entries, filter]);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <ShieldCheck size={20} strokeWidth={2.25} className={styles.headerIcon} />
        <h1 className={styles.title}>{t("Site Permissions")}</h1>
      </div>

      {loaded && entries.length > 0 && (
        <input
          className={styles.filterInput}
          type="text"
          placeholder={t("Filter sites…")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}

      {loaded && entries.length === 0 && (
        <div className={styles.empty}>{t("No sites have saved permissions yet.")}</div>
      )}

      {loaded && entries.length > 0 && filtered.length === 0 && (
        <div className={styles.empty}>{t("No sites match \"")}{filter}".</div>
      )}

      <div className={styles.list}>
        {filtered.map(([origin, kinds]) => (
          <div className={styles.siteCard} key={origin}>
            <div className={styles.siteRow}>
              <span className={styles.siteName}>{origin}</span>
              <button className={styles.resetButton} onClick={() => void handleReset(origin)}>
                <Trash2 size={12} strokeWidth={2.25} />
                {t("Reset")}
              </button>
            </div>
            <div className={styles.kindGrid}>
              {KINDS.map(({ kind, label }) => (
                <div className={styles.kindRow} key={kind}>
                  <span className={styles.kindLabel}>{t(label)}</span>
                  <select
                    className={styles.kindSelect}
                    value={kinds[kind] ?? "ask"}
                    onChange={(e) => change(origin, kind, e.target.value as PermissionValue)}
                  >
                    <option value="ask">{t("Ask")}</option>
                    <option value="allow">{t("Allow")}</option>
                    <option value="deny">{t("Block")}</option>
                  </select>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <SiteDataSection />
    </div>
  );
}
