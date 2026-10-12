import { useEffect, useState } from "react";
import { Download, ShieldAlert, Upload } from "lucide-react";
import {
  BackupManifest,
  BackupPreview,
  BackupSummary,
  exportProfileBackup,
  inspectProfileBackup,
  profileBackupSummary,
  restoreProfileBackup,
} from "../../lib/tauriApi";
import styles from "./TabSettings.module.css";

import { getUiLanguage, t, tn, fixed1 } from "../../i18n";

/** The shortest password the Rust side will accept — repeated here so the
 * button can refuse before a file dialog opens, rather than after. */
const MIN_PASSWORD = 8;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${t("B")}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} ${t("KB")}`;
  return `${fixed1(bytes / 1024 / 1024)} ${t("MB")}`;
}

function formatDate(millis: number): string {
  return new Date(millis).toLocaleString(getUiLanguage());
}

/**
 * Making and opening the one file that holds everything.
 *
 * Two halves that deliberately do not share a password box. They are opposite
 * actions — one writes a file, the other overwrites a profile — and a single
 * field between them is how somebody types the password for the backup they
 * are making and presses Restore.
 */
export function ProfileBackup() {
  const [summary, setSummary] = useState<BackupSummary | null>(null);
  useEffect(() => {
    void profileBackupSummary().then(setSummary);
  }, []);

  const [exportPassword, setExportPassword] = useState("");
  const [exportRepeat, setExportRepeat] = useState("");
  const [exportState, setExportState] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A backup nobody can open is worse than no backup: it is a backup somebody
  // *thinks* they have. Hence the second field, and hence the warning below
  // that there is no way to recover the password — it is not stored anywhere
  // to be recovered from.
  const mismatch = exportRepeat.length > 0 && exportRepeat !== exportPassword;
  const canExport =
    !busy && exportPassword.length >= MIN_PASSWORD && exportRepeat === exportPassword;

  async function makeBackup() {
    setBusy(true);
    setExportError(null);
    setExportState(null);
    try {
      const path = await exportProfileBackup(exportPassword);
      if (path) {
        setExportState(t("Saved to {0}", { 0: path }));
        setExportPassword("");
        setExportRepeat("");
      }
    } catch (e) {
      setExportError(typeof e === "string" ? e : t("Couldn’t make that backup."));
    } finally {
      setBusy(false);
    }
  }

  // --- Restoring -------------------------------------------------------
  //
  // Two steps on purpose. The file is read and described first, and only a
  // second, explicit press replaces anything — because this is the one
  // control on the settings page that can overwrite everything the person
  // has, and "are you sure" written on the thing itself is worth more than a
  // dialog nobody reads.
  const [restorePassword, setRestorePassword] = useState("");
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restored, setRestored] = useState<{ manifest: BackupManifest; rollback: string } | null>(
    null,
  );

  async function openBackup() {
    setBusy(true);
    setRestoreError(null);
    setPreview(null);
    try {
      setPreview(await inspectProfileBackup(restorePassword));
    } catch (e) {
      setRestoreError(typeof e === "string" ? e : t("Couldn’t open that backup."));
    } finally {
      setBusy(false);
    }
  }

  async function applyBackup() {
    if (!preview) return;
    setBusy(true);
    setRestoreError(null);
    try {
      const result = await restoreProfileBackup(preview.path, restorePassword);
      setPreview(null);
      setRestorePassword("");
      setRestored({ manifest: result.manifest, rollback: result.rollback });
    } catch (e) {
      setRestoreError(typeof e === "string" ? e : t("Couldn’t restore that backup."));
      setBusy(false);
    }
    // Deliberately not clearing `busy` on success: the app restarts a moment
    // from now, and the controls should not invite another press in between.
  }

  return (
    <div className={styles.section}>
      <span className={styles.sectionTitle}>{t("Backup")}</span>

      <p className={styles.rowHint}>
        {t("One encrypted file holding this profile: bookmarks and their folders, history, settings, notes, reading list, site permissions, New Tab shortcuts, extensions, and the wallpaper and picture you chose.")}
        {summary && summary.files > 0 && (
          <>
            {" "}
            {t("Right now that is")}{" "}{tn(summary.files, "{n} file", "{n} files")},{" "}
            {formatBytes(summary.bytes)}.
          </>
        )}
      </p>
      <p className={styles.rowHint}>
        {t("Logged-in sessions are")}{" "}<strong>{t("not")}</strong>{" "}{t("included: Windows encrypts those against this machine, so they could not be read on another one.")}
      </p>

      <span className={styles.subTitle}>{t("Make a backup")}</span>

      <label className={styles.row}>
        <span className={styles.rowLabel}>{t("Password")}</span>
        <input
          className={styles.textInput}
          type="password"
          autoComplete="new-password"
          placeholder={t("At least {0} characters", { 0: MIN_PASSWORD })}
          value={exportPassword}
          onChange={(e) => setExportPassword(e.target.value)}
        />
      </label>

      <label className={styles.row}>
        <span className={styles.rowLabel}>{t("Again")}</span>
        <input
          className={styles.textInput}
          type="password"
          autoComplete="new-password"
          value={exportRepeat}
          onChange={(e) => setExportRepeat(e.target.value)}
        />
      </label>

      {mismatch && <p className={styles.rowHint}>{t("Those two don’t match.")}</p>}

      <p className={styles.rowHint}>
        <ShieldAlert size={13} strokeWidth={2.25} />{" "}{t("The password is not stored anywhere – not in this browser, not in the file. If it is lost, the backup cannot be opened by anyone, including you.")}
      </p>

      <div className={styles.buttonPair}>
        <button
          type="button"
          className={styles.smallButton}
          disabled={!canExport}
          onClick={() => void makeBackup()}
        >
          <Download size={13} strokeWidth={2.25} />
          {t("Save backup…")}
        </button>
      </div>

      {exportState && <p className={styles.rowHint}>{exportState}</p>}
      {exportError && <p className={styles.rowHint}>{exportError}</p>}

      <span className={styles.subTitle}>{t("Restore from a backup")}</span>

      <p className={styles.rowHint}>
        {t("Replaces everything listed above with what is in the file. What is here now is moved into a folder inside this profile rather than deleted, so a mistake can be undone by hand.")}
      </p>

      <label className={styles.row}>
        <span className={styles.rowLabel}>{t("Password for that file")}</span>
        <input
          className={styles.textInput}
          type="password"
          autoComplete="off"
          value={restorePassword}
          onChange={(e) => {
            setRestorePassword(e.target.value);
            // The preview belongs to the password it was opened with.
            setPreview(null);
          }}
        />
      </label>

      <div className={styles.buttonPair}>
        <button
          type="button"
          className={styles.smallButton}
          disabled={busy || restorePassword.length === 0}
          onClick={() => void openBackup()}
        >
          <Upload size={13} strokeWidth={2.25} />
          {t("Choose a file…")}
        </button>
      </div>

      {preview && (
        <>
          <p className={styles.rowHint}>
            <strong>{preview.manifest.profileName}</strong>{t(", backed up")}{" "}
            {formatDate(preview.manifest.createdAt)} – {tn(preview.manifest.fileCount, "{n} file", "{n} files")}
          </p>
          <div className={styles.buttonPair}>
            <button
              type="button"
              className={styles.dangerButton}
              disabled={busy}
              onClick={() => void applyBackup()}
            >
              {t("Replace this profile and restart")}
            </button>
            <button
              type="button"
              className={styles.smallButton}
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              {t("Cancel")}
            </button>
          </div>
        </>
      )}

      {restored && (
        <p className={styles.rowHint}>
          {t("Restored")}{" "}{restored.manifest.profileName}{" "}{t("– restarting. What was here before is in the “")}{restored.rollback}{t("” folder of this profile.")}
        </p>
      )}
      {restoreError && <p className={styles.rowHint}>{restoreError}</p>}
    </div>
  );
}
