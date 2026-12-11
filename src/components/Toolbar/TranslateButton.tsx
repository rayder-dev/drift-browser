import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "../../lib/events";
import { Languages } from "lucide-react";
import {
  hideOverlay,
  planTranslation,
  revertTranslation,
  showOverlay,
  translatePage,
  TranslationPlan,
  TranslationProgress,
} from "../../lib/ipcApi";
import { languageName } from "../../lib/languageNames";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import styles from "./Toolbar.module.css";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import { t } from "../../i18n";

const KIND = "translate";
const MENU_WIDTH = 260;
const MENU_HEIGHT = 360;

export function TranslateButton({
  activeTabId,
  currentUrl,
}: {
  activeTabId: string | null;
  currentUrl?: string;
}) {
  const menuOpen = useOverlayOpen(KIND);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [progress, setProgress] = useState<TranslationProgress | null>(null);
  const [translated, setTranslated] = useState(false);
  const [plan, setPlan] = useState<TranslationPlan | null>(null);
  const [applied, setApplied] = useState<{ source: string; target: string } | null>(null);
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  useEffect(() => {
    let hideTimer: number | undefined;
    const unlisten = listen<TranslationProgress>("translation-progress", (event) => {
      if (event.payload.tabId !== activeTabId) return;
      window.clearTimeout(hideTimer);
      setProgress(event.payload);
      if (event.payload.stage === "done") {
        setTranslated(true);
        hideTimer = window.setTimeout(() => setProgress(null), 1500);
      }
    });
    const unlistenApplied = listen<{ tabId: string; source: string; target: string }>(
      "translation-applied",
      (event) => {
        if (event.payload.tabId !== activeTabId) return;
        setApplied({ source: event.payload.source, target: event.payload.target });
        setTranslated(true);
      },
    );
    return () => {
      window.clearTimeout(hideTimer);
      void unlisten.then((fn) => fn());
      void unlistenApplied.then((fn) => fn());
    };
  }, [activeTabId]);

  const documentUrl = (currentUrl ?? "").split("#")[0];
  useResetOnChange(`${activeTabId}\u0000${documentUrl}`, () => {
    setTranslated(false);
    setApplied(null);
    setProgress(null);
    setPlan(null);
  });

  const refreshPlan = useCallback(() => {
    if (!activeTabId) return;
    const forTabId = activeTabId;
    planTranslation(forTabId)
      .then((next) => {
        if (activeTabIdRef.current === forTabId) setPlan(next);
      })
      .catch(() => {
        if (activeTabIdRef.current === forTabId) setPlan(null);
      });
  }, [activeTabId]);

  useEffect(() => {
    if (!activeTabId) return;
    const timer = setTimeout(refreshPlan, 1200);
    return () => clearTimeout(timer);
  }, [activeTabId, documentUrl, refreshPlan]);

  useEffect(() => {
    if (!menuOpen) return;
    function handleClick(e: MouseEvent) {
      if (triggerRef.current && !triggerRef.current.contains(e.target as Node)) {
        void hideOverlay();
      }
    }
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, [menuOpen]);

  const busy = progress?.stage === "downloading" || progress?.stage === "translating";

  function primary() {
    if (!activeTabId || busy) return;
    if (menuOpen) {
      void hideOverlay();
      return;
    }
    if (translated) {
      setTranslated(false);
      setApplied(null);
      void revertTranslation(activeTabId).catch(() => {});
      return;
    }
    if (!plan?.source || plan.sameLanguage || !plan.supported) {
      openMenu();
      return;
    }
    void translatePage(activeTabId, plan.source, plan.target).catch(() => {});
  }

  function openMenu() {
    if (!activeTabId) return;
    const rect = triggerRef.current!.getBoundingClientRect();
    void showOverlay(
      KIND,
      {
        left: rect.right - MENU_WIDTH,
        top: rect.bottom + OVERLAY_GAP_PX,
        width: MENU_WIDTH,
        height: MENU_HEIGHT,
      },
      {
        tabId: activeTabId,
        translated,
        applied,
        source: applied?.source ?? plan?.source ?? null,
        target: plan?.target ?? "ru",
        host: (() => {
          try {
            return currentUrl ? new URL(currentUrl).hostname : null;
          } catch {
            return null;
          }
        })(),
      },
    );
  }

  const title = (() => {
    if (busy) {
      if (progress?.stage === "downloading") {
        return t("Downloading language… {0}%", { 0: progress.percent ?? 0 });
      }
      return progress?.percent === undefined
        ? t("Translating…")
        : t("Translating… {0}%", { 0: progress.percent });
    }
    if (progress?.stage === "error") return t("Couldn't translate: {0}", { 0: progress.message ?? "" });
    if (translated) {
      return applied
        ? t("Translated {0} → {1} – click for the original", {
            0: languageName(applied.source),
            1: languageName(applied.target),
          })
        : t("Show the original");
    }
    if (!plan) return t("Translate this page");
    if (plan.sameLanguage) return t("This page is already in your language");
    if (!plan.source) return t("Page language unknown – choose one");
    if (!plan.supported) {
      return t("No model for {0} → {1}", { 0: languageName(plan.source), 1: languageName(plan.target) });
    }
    const size = plan.downloaded ? "" : t(" (needs a download)");
    return t("Translate: {0} → {1}{2}", {
      0: languageName(plan.source),
      1: languageName(plan.target),
      2: size,
    });
  })();

  const active = translated || busy || (plan?.supported && !plan.sameLanguage) || undefined;

  return (
    <div style={{ position: "relative", display: "flex" }}>
      <button
        ref={triggerRef}
        className={styles.navButton}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-active={active}
        style={progress?.stage === "error" ? { color: "var(--accent)" } : undefined}
        onClick={primary}
        onContextMenu={(e) => {
          e.preventDefault();
          if (!busy) openMenu();
        }}
        disabled={!activeTabId}
      >
        <Languages size={15} strokeWidth={2.25} />
      </button>

      {busy && (
        <span
          aria-hidden
          style={{
            position: "absolute",
            left: 4,
            right: 4,
            bottom: 2,
            height: 2,
            borderRadius: 1,
            background: "var(--border-soft)",
            overflow: "hidden",
          }}
        >
          <span
            style={{
              display: "block",
              height: "100%",
              width: "100%",
              transform: `scaleX(${progress?.percent === undefined ? 1 : progress.percent / 100})`,
              transformOrigin: "left",
              background: "var(--accent)",
              transition: "transform 200ms linear",
            }}
          />
        </span>
      )}
    </div>
  );
}
