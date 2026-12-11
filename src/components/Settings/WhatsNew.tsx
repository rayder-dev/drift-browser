import { CHANGELOG, groupByDay } from "../../lib/changelog";
import { getUiLanguage, t } from "../../i18n";
import styles from "./WhatsNew.module.css";

function formatDate(iso: string): string {
  const parsed = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(getUiLanguage() === "ru" ? "ru-RU" : "en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export function WhatsNew() {
  return (
    <div className={styles.list}>
      {groupByDay(CHANGELOG).map((day) => (
        <section key={day.date} className={styles.release}>
          <h3 className={styles.date}>{formatDate(day.date)}</h3>
          {day.groups.map((group) => (
            <div key={group.title} className={styles.group}>
              <h4 className={styles.groupTitle}>{t(group.title)}</h4>
              <ul className={styles.items}>
                {group.items.map((item) => (
                  <li key={item}>{t(item)}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
