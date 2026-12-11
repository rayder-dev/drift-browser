import { useEffect } from "react";
import { hideOverlay } from "../../lib/ipcApi";
import { t } from "../../i18n";

export const FULLSCREEN_HINT_MS = 3500;

export function FullscreenHintPanel() {
  useEffect(() => {
    const timer = window.setTimeout(() => void hideOverlay(), FULLSCREEN_HINT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div
      role="status"
      style={{
        margin: "4px auto",
        width: "fit-content",
        maxWidth: "calc(100% - 8px)",
        padding: "10px 18px",
        borderRadius: 10,
        background: "rgb(24 24 28 / 92%)",
        color: "#f2f2f5",
        font: "600 13.5px/1.35 'Segoe UI', system-ui, sans-serif",
        textAlign: "center",
        boxShadow: "0 8px 24px rgb(0 0 0 / 45%), 0 0 0 1px rgb(255 255 255 / 12%)",
        userSelect: "none",
        pointerEvents: "none",
      }}
    >
      {t("Press Esc to exit full screen")}
    </div>
  );
}
