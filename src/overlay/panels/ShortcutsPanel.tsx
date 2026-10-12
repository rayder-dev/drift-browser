import { useEffect, useState } from "react";
import { Keyboard, RotateCcw } from "lucide-react";
import { useSettings } from "../../hooks/useSettings";
import { hideOverlay } from "../../lib/tauriApi";
import {
  comboFromKeyboardEvent,
  effectiveCombo,
  formatComboForDisplay,
  isReservedCombo,
  SHORTCUT_DEFS,
} from "../../lib/shortcuts";
import styles from "./ShortcutsPanel.module.css";
import { t, tn } from "../../i18n";

/**
 * The keyboard shortcuts, as a side panel like the stash list.
 *
 * It was a dialog in the middle of the window that dimmed everything behind
 * it, which is the wrong weight for a reference you glance at and change one
 * row of. As a panel the page stays in view and in reach, and it is opened
 * and dismissed the way the stash list is (see `lib/sidePanel.ts`).
 *
 * Settings are read and written from here directly. This is the overlay's own
 * document, so the chrome's state is out of reach; `useSettings` keeps this
 * copy in step through the same `settings-changed` broadcast the chrome uses.
 */
export function ShortcutsPanel() {
  const { settings, patch } = useSettings();
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);

  // Captures the next Ctrl(+Shift)+key combo while a row is "recording", ahead
  // of anything else listening: without stopPropagation, recording a new
  // combo for "print" would also run whatever Ctrl+P already did.
  useEffect(() => {
    if (recordingId === null) return;
    const id = recordingId;
    function handleKeyDown(e: KeyboardEvent) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingId(null);
        return;
      }
      // A bare modifier, or a key outside the recordable set, is not a combo
      // yet: keep waiting rather than treating it as "no combo chosen".
      const combo = comboFromKeyboardEvent(e);
      if (!combo) return;
      if (isReservedCombo(combo)) {
        setConflictMessage(t("Ctrl+1–9 are reserved for switching tabs"));
        return;
      }
      const conflict = SHORTCUT_DEFS.find(
        (d) => d.id !== id && effectiveCombo(d, settings.customShortcuts) === combo,
      );
      if (conflict) {
        setConflictMessage(t("Already used by \"{0}\"", { 0: t(conflict.label) }));
        return;
      }
      patch({ customShortcuts: { ...settings.customShortcuts, [id]: combo } });
      setConflictMessage(null);
      setRecordingId(null);
    }
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [recordingId, settings.customShortcuts, patch]);

  // Escape closes the panel, unless it is being used to cancel a recording
  // (the handler above takes that one first).
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && recordingId === null) void hideOverlay();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [recordingId]);

  function resetShortcut(id: string) {
    const next = { ...settings.customShortcuts };
    delete next[id];
    patch({ customShortcuts: next });
    setConflictMessage(null);
  }

  const changed = SHORTCUT_DEFS.filter(
    (d) => effectiveCombo(d, settings.customShortcuts) !== d.defaultCombo,
  ).length;

  return (
    <div className={styles.page}>
      <div className={styles.panel}>
        <div>
          <h1 className={styles.title}>
            <Keyboard size={18} strokeWidth={2} />
            {t("Keyboard Shortcuts")}
          </h1>
          <p className={styles.subtitle}>
            {changed === 0
              ? t("Click a shortcut, then press the keys you want.")
              : tn(changed, "{n} changed from the default", "{n} changed from the default")}
          </p>
        </div>

        <section className={styles.group}>
          {SHORTCUT_DEFS.map((def) => {
            const combo = effectiveCombo(def, settings.customShortcuts);
            const isCustom = combo !== def.defaultCombo;
            const recording = recordingId === def.id;
            return (
              <div className={styles.row} key={def.id}>
                <span className={styles.rowLabel}>{t(def.label)}</span>
                <div className={styles.controls}>
                  {isCustom && (
                    <button
                      className={styles.reset}
                      title={t("Reset to default")}
                      aria-label={t("Reset {0} to default", { 0: t(def.label) })}
                      onClick={() => resetShortcut(def.id)}
                    >
                      <RotateCcw size={12} strokeWidth={2.25} />
                    </button>
                  )}
                  <button
                    className={styles.combo}
                    data-recording={recording}
                    onClick={() => {
                      setConflictMessage(null);
                      setRecordingId(recording ? null : def.id);
                    }}
                  >
                    {recording ? t("Press a key…") : formatComboForDisplay(combo)}
                  </button>
                </div>
              </div>
            );
          })}
        </section>

        {conflictMessage && <div className={styles.conflict}>{conflictMessage}</div>}
      </div>
    </div>
  );
}
