import { useEffect, useState } from "react";
import styles from "./NewTabPage.module.css";

/**
 * The incognito mask (Lucide's `VenetianMask`, redrawn so one eye can move),
 * which winks when the tab is shown: once a moment after the page loads and
 * again each time the tab comes back to the front.
 *
 * The right eye is its own path so the wink is only that eye drawing itself
 * shut and open again (`maskWink` in NewTabPage.module.css); under
 * prefers-reduced-motion the global rule in theme.css makes it instant, so it
 * simply stays open.
 */
export function IncognitoMask({ size = 30 }: { size?: number }) {
  // Changing the key restarts the animation: a tab that was hidden and is
  // shown again is a tab someone just walked back into.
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
