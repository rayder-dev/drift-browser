import { Hourglass } from "lucide-react";
import { ModalShell } from "../Modal/ModalShell";
import { MODAL_LAYER } from "../Modal/modalLayers";
import styles from "./CloseWindowPrompt.module.css";
import { t } from "../../i18n";

interface UnresponsivePromptProps {
  title: string | null;
  onWait: () => void;
  onReload: () => void;
  onClose: () => void;
}

export function UnresponsivePrompt({ title, onWait, onReload, onClose }: UnresponsivePromptProps) {
  return (
    <ModalShell
      open={title !== null}
      onClose={onWait}
      label={t("This page isn't responding")}
      layer={MODAL_LAYER.confirm}
      className={styles.card}
    >
      <div className={styles.title}>
        <Hourglass className={styles.icon} size={17} strokeWidth={2.4} aria-hidden />
        {t("This page isn't responding")}
      </div>
      <p className={styles.body}>
        <span className={styles.count}>{title}</span>{" "}
        {t("has stopped responding. You can wait for it to come back, or reload it – anything unsaved on the page will be lost.")}
      </p>
      <div className={styles.actions}>
        <button type="button" className={styles.keep} onClick={onWait}>
          {t("Wait")}
        </button>
        <button type="button" className={styles.keep} onClick={onReload}>
          {t("Reload page")}
        </button>
        <button type="button" className={styles.close} onClick={onClose}>
          {t("Close tab")}
        </button>
      </div>
    </ModalShell>
  );
}
