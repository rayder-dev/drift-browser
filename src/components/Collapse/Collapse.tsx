import { ReactNode } from "react";
import { useExitDelay } from "../../lib/useExitDelay";
import styles from "./Collapse.module.css";

export const COLLAPSE_MS = 170;

export function Collapse({ open, center, children }: { open: boolean; center?: boolean; children: ReactNode }) {
  const mounted = useExitDelay(open, COLLAPSE_MS);
  return (
    <div className={styles.collapse} data-open={open || undefined} aria-hidden={!open || undefined}>
      <div className={styles.inner} data-center={center || undefined}>{mounted ? children : null}</div>
    </div>
  );
}
