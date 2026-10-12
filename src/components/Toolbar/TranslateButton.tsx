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
} from "../../lib/tauriApi";
import { languageName } from "../../lib/languageNames";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import styles from "./Toolbar.module.css";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import { t } from "../../i18n";

const KIND = "translate";
const MENU_WIDTH = 260;
/** Fixed height with an internal scroll: the catalogue is over a hundred
 *  directions, so sizing the window to the list is not an option. */
const MENU_HEIGHT = 360;

/**
 * One-click page translation.
 *
 * The direction is not something to pick. The page's language is detected and
 * the target comes from settings, so the whole decision is already made by the
 * time the button is clicked — press once to translate, press again to get the
 * original back. Listing `ru→en` and `en→ru` as separate choices, as this did
 * before, exposed the shape of the model files rather than anything a reader
 * cares about.
 *
 * Right-click (or the menu) is for the rarer question: read in a different
 * language, or manage what is downloaded.
 */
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
  /** The direction currently on the page, from "translation-applied". */
  const [applied, setApplied] = useState<{ source: string; target: string } | null>(null);
  // What `refreshPlan`'s in-flight call is actually for, read back when the
  // IPC round trip resolves — `activeTabId` itself may have moved on to a
  // different tab by then (switching right after a page loads is enough:
  // the request fires ~1.2s after load, the switch can land before it
  // resolves), and applying a stale plan would show the wrong tab's source
  // language, and translate the *new* tab with the *old* tab's language pair
  // on the next click.
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  useEffect(() => {
    const unlisten = listen<TranslationProgress>("translation-progress", (event) => {
      if (event.payload.tabId !== activeTabId) return;
      setProgress(event.payload);
      if (event.payload.stage === "done") {
        setTranslated(true);
        setTimeout(() => setProgress(null), 1500);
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
      void unlisten.then((fn) => fn());
      void unlistenApplied.then((fn) => fn());
    };
  }, [activeTabId]);

  // A navigation builds a new document, so the previous plan and translation
  // no longer describe what is on screen. Cleared during the render that
  // notices the change rather than in an effect — an effect runs after the
  // paint, so the button showed the previous tab's "translated" state for a
  // frame on every switch. See useResetOnChange.
  // The address too, not only the tab: a site that navigates without
  // reloading (YouTube, most web apps) puts a new, untranslated page in the
  // same tab, and the button went on claiming it was translated — a click
  // then "showed the original" of a page nothing had touched.
  // Without the `#fragment`: jumping to a heading is the same document, still
  // translated, and the button used to forget that and offer to translate it
  // again.
  const documentUrl = (currentUrl ?? "").split("#")[0];
  useResetOnChange(`${activeTabId}\u0000${documentUrl}`, () => {
    setTranslated(false);
    setApplied(null);
    setProgress(null);
    setPlan(null);
  });

  // The plan is fetched up front rather than on click, so the tooltip can say
  // what will happen ("Translate from English") and a click needs no round
  // trip before it starts working.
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
    // Delayed a little: on a fresh navigation the page often has no text yet,
    // and detecting from an empty document gives nothing useful.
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
    // No usable plan (undetectable language, or no model for the pair): open
    // the picker instead of failing silently, so there is somewhere to go.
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

  // Lit only when there is something to do or something was done, so the icon
  // is not permanently highlighted on pages already in the reader's language.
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

      {/* Progress as a bar under the icon: the toolbar has no room for a
          percentage, and a 20 MB download otherwise looks like a button that
          did nothing. Translation reports a real figure too now that results
          are applied in batches rather than all at the end, so the bar fills
          for both stages instead of sitting full while the page is worked
          on. */}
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
