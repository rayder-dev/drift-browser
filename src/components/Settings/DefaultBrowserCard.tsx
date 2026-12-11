import { useEffect, useState } from "react";
import { getDefaultBrowser, makeDefaultBrowser } from "../../lib/ipcApi";
import { t } from "../../i18n";
import type { Season } from "../../lib/season";
import styles from "./DefaultBrowserCard.module.css";

const PICTURES = import.meta.glob<string>("../../assets/mascot/*.png", { eager: true, query: "?url", import: "default" });
const picture = (season: Season, mood: "ask" | "happy"): string => PICTURES[`../../assets/mascot/${season}-${mood}.png`] ?? "";

export function DefaultBrowserCard({ season }: { season: Season }) {
  const [isDefault, setIsDefault] = useState<boolean | null>(null);

  useEffect(() => {
    const check = () => void getDefaultBrowser().then(setIsDefault, () => setIsDefault(null));
    check();
    const shown = () => document.visibilityState === "visible" && check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", shown);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", shown);
    };
  }, []);

  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    if (!choosing || isDefault !== false) return;
    const timer = setInterval(() => void getDefaultBrowser().then(setIsDefault, () => undefined), 2500);
    const stop = setTimeout(() => setChoosing(false), 3 * 60_000);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [choosing, isDefault]);

  if (isDefault === null) return null;

  return (
    <div className={styles.card} data-default={isDefault ? "" : undefined}>
      <div className={styles.text}>
        <p className={styles.title}>{isDefault ? t("Your links land in Drift") : t("Where should your links land?")}</p>
        <p className={styles.body}>
          {isDefault
            ? t("Whatever you open from mail, chats and other apps ends up here.")
            : t("Links from mail and chat apps open in another browser for now. Let them land in Drift.")}
        </p>
        {!isDefault && (
          <button type="button" className={styles.button} onClick={() => {
              setChoosing(true);
              void makeDefaultBrowser().catch(() => setChoosing(false));
            }}>
            {t("Make Drift my main browser")}
          </button>
        )}
      </div>
      <img className={styles.mascot} src={picture(season, isDefault ? "happy" : "ask")} alt="" draggable={false} />
    </div>
  );
}
