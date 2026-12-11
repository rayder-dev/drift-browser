import { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { PluginButtonIcon } from "../components/Toolbar/PluginButtons";
import { t } from "../i18n";
import styles from "./PluginCard.module.css";

interface PluginCardProps {
  pluginId: string;
  icon: string | null;
  name: string;
  version: string;
  author?: string;
  description?: string;
  permissions: string[];
  enabled?: boolean;
  offer?: boolean;
  actions: ReactNode;
}

export function PluginCard({
  pluginId,
  icon,
  name,
  version,
  author,
  description,
  permissions,
  enabled,
  offer,
  actions,
}: PluginCardProps) {
  return (
    <article className={styles.card} data-offer={offer || undefined} data-off={enabled === false || undefined}>
      <div className={styles.icon} aria-hidden="true">
        <PluginButtonIcon pluginId={pluginId} icon={icon} size={22} />
      </div>

      <div className={styles.main}>
        <div className={styles.head}>
          <h3 className={styles.name}>{name}</h3>
          {enabled !== undefined && (
            <span className={styles.state} data-on={enabled || undefined}>
              {enabled ? t("Enabled") : t("Disabled")}
            </span>
          )}
        </div>
        <div className={styles.meta}>
          v{version}
          {author && <> · {author}</>}
        </div>

        {description && (
          <p className={styles.description} title={description}>
            {description}
          </p>
        )}

        {permissions.length > 0 && (
          <details className={styles.permissions}>
            <summary className={styles.permissionsSummary}>
              <ChevronRight size={13} strokeWidth={2.5} className={styles.chevron} />
              {t("Permissions")} · {permissions.length}
            </summary>
            <ul className={styles.permissionList}>
              {permissions.map((permission) => (
                <li key={permission}>{permission}</li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <div className={styles.actions}>{actions}</div>
    </article>
  );
}
