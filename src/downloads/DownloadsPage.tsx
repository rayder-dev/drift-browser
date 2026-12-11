import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "../lib/events";
import { markDownloadsSeen } from "../lib/downloadActivity";
import {
  AppWindow,
  Archive,
  Code2,
  Disc3,
  Download,
  File,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Music,
  Pause,
  Play,
  Search,
  ShieldAlert,
  Table2,
  Trash2,
  Type,
  X,
  type LucideIcon,
} from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import {
  cancelDownload,
  clearDownloads,
  DownloadEntry,
  getDownloads,
  openDownload,
  pauseDownload,
  removeDownload,
  resumeDownload,
  showDownloadInFolder,
} from "../lib/ipcApi";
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

const FILE_KINDS: [LucideIcon, string][] = [
  [Music, "mp3 m4a aac wav flac ogg oga opus wma aiff mid midi"],
  [Film, "mp4 m4v mkv webm avi mov wmv flv mpg mpeg 3gp ts"],
  [ImageIcon, "jpg jpeg png gif webp bmp svg ico tif tiff heic avif raw psd"],
  [FileText, "pdf doc docx odt rtf txt md epub fb2 mobi djvu ppt pptx odp"],
  [Table2, "xls xlsx ods csv tsv"],
  [Archive, "zip rar 7z tar gz tgz bz2 xz zst cab"],
  [Disc3, "iso img dmg vhd vhdx"],
  [AppWindow, "exe msi msix appx bat cmd com scr apk jar"],
  [Code2, "js ts jsx tsx json html htm css xml py java c cpp cs go rs php sh ps1 sql yml yaml"],
  [Type, "ttf otf woff woff2"],
];
const KIND_BY_EXT = new Map<string, LucideIcon>(FILE_KINDS.flatMap(([icon, exts]) => exts.split(" ").map((e) => [e, icon] as const)));

function iconFor(filename: string): LucideIcon {
  const dot = filename.lastIndexOf(".");
  return (dot > 0 && KIND_BY_EXT.get(filename.slice(dot + 1).toLowerCase())) || File;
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

  const requestRef = useRef(0);

  function refresh() {
    const request = ++requestRef.current;
    void getDownloads().then((result) => {
      if (request !== requestRef.current) return;
      setEntries(result);
      setLoaded(true);
      const underWay = new Set(result.filter((e) => e.state === "inProgress").map((e) => e.id));
      for (const id of [...lastSampleRef.current.keys()]) if (!underWay.has(id)) lastSampleRef.current.delete(id);
      setSpeeds((prev) => {
        const active = new Set(result.filter((e) => e.state === "inProgress").map((e) => e.id));
        const next: Record<string, number> = {};
        for (const id of Object.keys(prev)) {
          if (active.has(id)) next[id] = prev[id];
        }
        return next;
      });
    }).catch(() => undefined);
  }

  useEffect(() => {
    refresh();
    markDownloadsSeen();
    const unlistenChanged = listen("downloads-changed", () => {
      refresh();
      markDownloadsSeen();
    });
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
    setEntries((prev) => prev.filter((e) => ACTIVE_STATES.has(e.state)));
  }

  async function handleRemove(entry: DownloadEntry) {
    if (ACTIVE_STATES.has(entry.state)) {
      await cancelDownload(entry.id);
      return;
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
    if (risk === "image") return t("Disk image");
    return t("Not secure");
  }

  function riskTitle(risk: NonNullable<DownloadEntry["risk"]>): string {
    if (risk === "disguised") {
      return t("The name ends in a document's extension, but the file is a program. Do not run it.");
    }
    if (risk === "image") {
      return t("Windows opens a disk image as a drive. Open it only if you trust where it came from; an operating system's installer from its own site is fine.");
    }
    if (risk === "program") {
      return t("Windows would run this file. Open it only if you trust where it came from.");
    }
    return t("Fetched over plain http: anything on the way could have swapped the file.");
  }

  function openEntry(entry: DownloadEntry) {
    if (entry.state === "completed") void openDownload(entry.path).catch(() => undefined);
  }

  function renderRow(entry: DownloadEntry) {
    const FileIcon = iconFor(entry.filename);
    const openable = entry.state === "completed";
    const percent =
      entry.totalBytes && entry.totalBytes > 0
        ? Math.min(100, (entry.receivedBytes / entry.totalBytes) * 100)
        : null;
    const showProgress = entry.state === "inProgress" || entry.state === "paused" || entry.state === "interrupted";
    return (
      <div
        key={entry.id}
        className={styles.row}
        data-openable={openable || undefined}
        role={openable ? "button" : undefined}
        tabIndex={openable ? 0 : undefined}
        title={openable ? t("Open") : undefined}
        onClick={openable ? (e) => { if (!(e.target as HTMLElement).closest("button")) openEntry(entry); } : undefined}
        onKeyDown={
          openable
            ? (e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  openEntry(entry);
                }
              }
            : undefined
        }
      >
        {entry.state === "inProgress" ? (
          <Loader2 size={16} className={styles.rowIcon} data-spinning="true" />
        ) : entry.state === "completed" ? (
          <FileIcon size={18} strokeWidth={1.75} className={styles.rowIcon} />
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
              <span className={styles.risk} data-risk={entry.risk} title={riskTitle(entry.risk)}>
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
