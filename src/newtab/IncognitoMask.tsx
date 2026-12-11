import { useEffect, useState } from "react";
import styles from "./NewTabPage.module.css";

export function IncognitoMask({ size = 30 }: { size?: number }) {
  const [round, setRound] = useState(0);
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === "visible") setRound((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, []);

  return (
    <svg
      className={styles.logoMark}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 6a2 2 0 0 0-2 2v4a5 5 0 0 0 5 5 8 8 0 0 1 5 2 8 8 0 0 1 5-2 5 5 0 0 0 5-5V8a2 2 0 0 0-2-2h-3a8 8 0 0 0-5 2 8 8 0 0 0-5-2z" />
      <path d="M6 11c1.5 0 2.5.5 3 2" />
      <path key={round} className={styles.winkEye} d="M18 11c-1.5 0-2.5.5-3 2" />
    </svg>
  );
}
