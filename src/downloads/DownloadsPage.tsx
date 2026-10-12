import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "../lib/events";
import { Download, FolderOpen, Loader2, Pause, Play, Search, ShieldAlert, Trash2, X } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import {
  cancelDownload,
  clearDownloads,
  DownloadEntry,
  getDownloads,
  pauseDownload,
  removeDownload,
  resumeDownload,
  showDownloadInFolder,
} from "../lib/tauriApi";
import styles from "./DownloadsPage.module.css";
import { getUiLanguage, t, fixed1 } from "../i18n";

const ACTIVE_STATES = new Set(["inProgress", "paused", "interrupted"]);
const RESUMABLE_STATES = new Set(["paused", "interrupted", "failed"]);

interface DownloadProgressPayload {
  id: string;
  receivedBytes: number;
  totalBytes: number | null;
}

function timeLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date();
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  const time = date.toLocaleTimeString(getUiLanguage(), { hour: "numeric", minute: "2-digit" });
  return sameDay ? time : `${date.toLocaleDateString(getUiLanguage(), { month: "short", day: "numeric" })}, ${time}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${t("B")}`;
  const units = [t("KB"), t("MB"), t("GB"), t("TB")];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : fixed1(value)} ${units[unit]}`;
}

function formatSpeed(bytesPerSec: number): string {
  return t("{0}/s", { 0: formatBytes(bytesPerSec) });
}

/** What the backend's failure code (src-tauri/src/downloads/failure.rs) means,
 * in words. `null` when the download has not recorded a reason. */
function reasonText(entry: DownloadEntry): string | null {
  const code = entry.error;
  if (!code) return null;
  const status = /^http_(\d{3})$/.exec(code)?.[1];
  if (status) {
    switch (status) {
      case "401":
        return t("Sign-in is required (401)");
      case "403":
        return t("The site refused the download (403)");
      case "404":
        return t("The link no longer exists (404)");
      case "410":
        return t("The link has expired (410)");
      case "429":
        return t("Too many requests (429) — try again later");
      default:
        return status.startsWith("5")
          ? t("The server failed ({0})", { 0: status })
          : t("The server answered {0}", { 0: status });
    }
  }
  switch (code) {
    case "html_response":
      return t("The site sent a web page instead of the file (a sign-in or check page)");
    case "network":
      return t("Could not reach the server");
    case "stream":
      return t("The connection kept dropping");
    case "disk":
      return t("Could not write to the disk");
    case "drm":
      return t("Protected by DRM — this can't be downloaded");
    case "unsupported":
      return t("Encrypted in a way that can't be removed");
    case "no_stream":
      return t("No video was found");
    case "tool_missing_ffmpeg":
      return t("ffmpeg could not be installed");
    case "tool_missing_ytdlp":
      return t("yt-dlp could not be installed");
    case "tool_failed_ffmpeg":
      return t("ffmpeg could not process the stream");
    case "tool_failed_ytdlp":
      return t("yt-dlp could not get the video");
    default:
      return null;
  }
}

/** What a media job is busy with besides moving bytes. */
function noteText(note: string): string | null {
  if (note === "fetching-ffmpeg") return t("Fetching ffmpeg, needed to join the stream…");
  if (note === "fetching-ytdlp") return t("Fetching yt-dlp, needed to read the page…");
  return null;
}

export function DownloadsPage() {
  useTheme();

  const [entries, setEntries] = useState<DownloadEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [speeds, setSpeeds] = useState<Record<string, number>>({});
  const lastSampleRef = useRef<Map<string, { bytes: number; time: number }>>(new Map());

  function refresh() {
    void getDownloads().then((result) => {
      setEntries(result);
      setLoaded(true);
      // Drop stale speed readings for anything that isn't downloading
      // anymore, so a finished/removed entry never keeps a leftover number.
      setSpeeds((prev) => {
        const active = new Set(result.filter((e) => e.state === "inProgress").map((e) => e.id));
        const next: Record<string, number> = {};
        for (const id of Object.keys(prev)) {
          if (active.has(id)) next[id] = prev[id];
        }
        return next;
      });
    });
  }

  useEffect(() => {
    refresh();
    const unlistenChanged = listen("downloads-changed", refresh);
    const unlistenProgress = listen<DownloadProgressPayload>("download-progress", (event) => {
      const { id, receivedBytes, totalBytes } = event.payload;
      const now = Date.now();
      const last = lastSampleRef.current.get(id);
      if (last) {
        const deltaBytes = receivedBytes - last.bytes;
        const deltaSeconds = (now - last.time) / 1000;
        if (deltaSeconds > 0) {
          setSpeeds((prev) => ({ ...prev, [id]: Math.max(deltaBytes, 0) / deltaSeconds }));
        }
      }
      lastSampleRef.current.set(id, { bytes: receivedBytes, time: now });
      setEntries((prev) =>
        prev.map((e) => (e.id === id ? { ...e, receivedBytes, totalBytes } : e)),
      );
    });
    return () => {
      unlistenChanged.then((fn) => fn());
      unlistenProgress.then((fn) => fn());
    };
  }, []);

  async function handleClear() {
    await clearDownloads();
    setEntries([]);
  }

  async function handleRemove(entry: DownloadEntry) {
    if (ACTIVE_STATES.has(entry.state)) {
      await cancelDownload(entry.id);
      return; // stays in the list as "Cancelled" — see DownloadState::Cancelled
    }
    await removeDownload(entry.id);
    setEntries((prev) => prev.filter((e) => e.id !== entry.id));
  }

  async function handlePause(entry: DownloadEntry) {
    await pauseDownload(entry.id);
  }

  async function handleResume(entry: DownloadEntry) {
    await resumeDownload(entry.id);
  }

  // Every word here in the interface language: these were the one part of
  // the page left in English.
  function metaLabel(entry: DownloadEntry): string {
    const note = entry.state === "inProgress" && entry.note ? noteText(entry.note) : null;
    if (note) return note;
    const reason = reasonText(entry);
    if (reason && entry.state === "failed") return reason;
    if (reason && entry.state === "interrupted") {
      const done = entry.receivedBytes > 0 ? `${formatBytes(entry.receivedBytes)} · ` : "";
      return `${done}${reason}`;
    }
    if (entry.state === "failed") return t("Failed");
    if (entry.state === "cancelled") return t("Cancelled");
    if (entry.state === "completed") return formatBytes(entry.receivedBytes);
    const size = entry.totalBytes
      ? t("{0} of {1}", { 0: formatBytes(entry.receivedBytes), 1: formatBytes(entry.totalBytes) })
      : formatBytes(entry.receivedBytes);
    if (entry.state === "paused") return `${size} · ${t("Paused")}`;
    if (entry.state === "interrupted") return `${size} · ${t("Interrupted")}`;
    const speed = speeds[entry.id];
    return speed ? `${size} · ${formatSpeed(speed)}` : size;
  }

  const active = useMemo(() => entries.filter((e) => ACTIVE_STATES.has(e.state)), [entries]);
  const history = useMemo(() => {
    const finished = entries.filter((e) => !ACTIVE_STATES.has(e.state));
    const q = query.trim().toLowerCase();
    if (!q) return finished;
    return finished.filter(
      (e) => e.filename.toLowerCase().includes(q) || e.url.toLowerCase().includes(q),
    );
  }, [entries, query]);

  function riskLabel(risk: NonNullable<DownloadEntry["risk"]>): string {
    if (risk === "disguised") return t("Looks like a document");
    if (risk === "program") return t("Program");
    return t("Not secure");
  }

  function riskTitle(risk: NonNullable<DownloadEntry["risk"]>): string {
    if (risk === "disguised") {
      return t("The name ends in a document's extension, but the file is a program. Do not run it.");
    }
    if (risk === "program") {
      return t("Windows would run this file. Open it only if you trust where it came from.");
    }
    return t("Fetched over plain http: anything on the way could have swapped the file.");
  }

  function renderRow(entry: DownloadEntry) {
    const percent =
      entry.totalBytes && entry.totalBytes > 0
        ? Math.min(100, (entry.receivedBytes / entry.totalBytes) * 100)
        : null;
    const showProgress = entry.state === "inProgress" || entry.state === "paused" || entry.state === "interrupted";
    return (
      <div key={entry.id} className={styles.row}>
        {entry.state === "inProgress" ? (
          <Loader2 size={16} className={styles.rowIcon} data-spinning="true" />
        ) : (
          <Download size={16} className={styles.rowIcon} />
        )}
        <div className={styles.rowMain}>
          <div className={styles.rowTitle} title={entry.filename}>
            {entry.filename}
          </div>
          <div className={styles.rowMeta}>
            <span className={styles.status} data-state={entry.state} title={entry.detail ?? undefined}>
              {metaLabel(entry)}
            </span>
            {entry.risk && (
              <span className={styles.risk} title={riskTitle(entry.risk)}>
                <ShieldAlert size={12} strokeWidth={2.25} />
                {riskLabel(entry.risk)}
              </span>
            )}
            <span className={styles.rowUrl} title={entry.url}>
              {hostOf(entry.url)}
            </span>
            <span>·</span>
            <span>{timeLabel(entry.startedAt)}</span>
          </div>
          {showProgress && (
            <div className={styles.progressTrack}>
              {/* The sweeping bar says "working on it", so it only runs while
                  the download is: a paused or interrupted one of unknown
                  size used to sweep on as if it were still coming in. */}
              {percent === null ? (
                entry.state === "inProgress" && <div className={styles.progressFill} />
              ) : (
                <div className={styles.progressFillDeterminate} style={{ width: `${percent}%` }} />
              )}
            </div>
          )}
        </div>
        <div className={styles.rowActions}>
          {entry.state === "inProgress" && !entry.byEngine && (
            <button className={styles.actionButton} title={t("Pause")} onClick={() => void handlePause(entry)}>
              <Pause size={14} strokeWidth={2.25} />
            </button>
          )}
          {RESUMABLE_STATES.has(entry.state) && !entry.byEngine && (
            <button className={styles.actionButton} title={t("Resume")} onClick={() => void handleResume(entry)}>
              <Play size={14} strokeWidth={2.25} />
            </button>
          )}
          {/* Only a finished download has a file to show: a failed or
              cancelled one never got one. */}
          {entry.state === "completed" && (
            <button
              className={styles.actionButton}
              title={t("Show in folder")}
              onClick={() => void showDownloadInFolder(entry.path)}
            >
              <FolderOpen size={14} strokeWidth={2.25} />
            </button>
          )}
          <button
            className={styles.actionButton}
            title={ACTIVE_STATES.has(entry.state) ? t("Cancel download") : t("Remove from list")}
            onClick={() => void handleRemove(entry)}
          >
            <X size={14} strokeWidth={2.25} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>{t("Downloads")}</h1>
        <div style={{ position: "relative" }}>
          <Search
            size={13}
            strokeWidth={2.25}
            style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", opacity: 0.5 }}
          />
          <input
            className={styles.searchInput}
            style={{ paddingLeft: 30 }}
            placeholder={t("Search downloads…")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button
          className={styles.clearButton}
          onClick={() => void handleClear()}
          disabled={entries.length === 0}
        >
          <Trash2 size={13} strokeWidth={2.25} />
          {t("Clear downloads")}
        </button>
      </div>

      {loaded && entries.length === 0 && (
        <div className={styles.empty}>{t("No downloads yet.")}</div>
      )}

      {active.length > 0 && (
        <>
          <div className={styles.sectionLabel}>{t("Active")}</div>
          <div className={styles.list}>{active.map(renderRow)}</div>
        </>
      )}

      {loaded && entries.length > 0 && (
        <div className={styles.sectionLabel}>{t("History")}</div>
      )}
      {loaded && history.length === 0 && query.trim() && (
        <div className={styles.empty}>{t("No downloads match \"")}{query.trim()}".</div>
      )}
      <div className={styles.list} data-stagger>{history.map(renderRow)}</div>
    </div>
  );
}
