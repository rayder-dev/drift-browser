import { app, shell, type DownloadItem, type Session } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { Settings } from "../settings/settings";
import { isExecutable, isHtmlMasquerading, markAsDownloaded, safeFileName, uniqueDownloadPath } from "./safety";
import type { DownloadsStore, ResumeData } from "./storage";

/** Progress is reported to the pages at most this often. */
const PROGRESS_INTERVAL_MS = 200;

type Notify = (event: string, payload: unknown) => void;

/**
 * Plain file downloads, on Electron's own download items: they carry the tab's cookies, referrer
 * and login, and can be paused and resumed. (Streams and page-to-video jobs are a separate job runner.)
 */
export class DownloadManager {
  private readonly active = new Map<string, DownloadItem>();
  /** Target paths of downloads in flight, so two of the same name do not share a file. */
  private readonly reserved = new Set<string>();
  private regularSession: Session | null = null;
  /** The record the next download event belongs to, when a stopped download is being picked up again. */
  private resuming: { id: string; path: string } | null = null;

  constructor(
    private readonly store: DownloadsStore,
    private readonly settings: () => Settings,
    private readonly notify: Notify,
  ) {}

  /** Starts watching a session for downloads. Private sessions' downloads are kept off disk. */
  attach(ses: Session, incognito: boolean): void {
    if (!incognito) this.regularSession ??= ses;
    ses.on("will-download", (_e, item) => this.begin(item, incognito));
  }

  private begin(item: DownloadItem, incognito: boolean): void {
    const url = item.getURL();
    const picked = this.resuming;
    this.resuming = null;

    let id: string;
    let target: string;
    let askFirst = false;
    if (picked) {
      id = picked.id;
      target = picked.path;
      item.setSavePath(target);
      this.store.setState(id, "inProgress");
      this.store.setFailure(id, null, null);
    } else {
      const filename = safeFileName(item.getFilename());
      const dir = this.settings().downloadDir || app.getPath("downloads");
      fs.mkdirSync(dir, { recursive: true });
      askFirst = this.settings().askWhereToSave;
      if (askFirst) {
        target = path.join(dir, filename);
        item.setSaveDialogOptions({ defaultPath: target });
      } else {
        target = uniqueDownloadPath(dir, filename, this.reserved);
        item.setSavePath(target);
      }
      id = this.store.start(url, path.basename(target), target, incognito);
    }
    this.reserved.add(target);
    this.active.set(id, item);
    const total = item.getTotalBytes();
    this.store.updateProgress(id, item.getReceivedBytes(), total > 0 ? total : null);
    this.notify("downloads-changed", null);

    let lastTick = 0;
    item.on("updated", (_e, state) => {
      const savePath = item.getSavePath();
      // With "ask where to save" the person picks the place after the download has begun.
      if (askFirst && savePath && savePath !== target) {
        this.reserved.delete(target);
        target = savePath;
        this.reserved.add(target);
        this.store.renameTarget(id, target, path.basename(target));
        askFirst = false;
        this.notify("downloads-changed", null);
      }
      const received = item.getReceivedBytes();
      const size = item.getTotalBytes();
      this.store.updateProgress(id, received, size > 0 ? size : null);
      if (state === "interrupted") {
        this.store.setState(id, "interrupted");
        this.store.setFailure(id, "network", null);
        this.store.setResume(id, resumeDataOf(item));
        this.notify("downloads-changed", null);
        return;
      }
      if (item.isPaused()) return;
      const now = Date.now();
      if (now - lastTick >= PROGRESS_INTERVAL_MS) {
        lastTick = now;
        this.notify("download-progress", { id, receivedBytes: received, totalBytes: size > 0 ? size : null });
      }
    });

    item.once("done", (_e, state) => {
      this.active.delete(id);
      this.reserved.delete(target);
      if (!this.store.get(id)) return; // removed while it was running
      const final = item.getSavePath() || target;
      if (state === "completed") this.complete(id, final, url, item.getMimeType());
      else if (state === "cancelled") this.store.setState(id, "cancelled");
      else {
        this.store.setState(id, "interrupted");
        this.store.setFailure(id, "network", null);
        this.store.setResume(id, resumeDataOf(item));
      }
      this.notify("downloads-changed", null);
    });
  }

  private complete(id: string, file: string, url: string, mimeType: string): void {
    const name = path.basename(file);
    // A page that answered a request for a file (login wall, error page) is not the file.
    if (isHtmlMasquerading(mimeType, name)) {
      fs.rmSync(file, { force: true });
      this.store.setState(id, "failed");
      this.store.setFailure(id, "html_response", mimeType);
      return;
    }
    markAsDownloaded(file, url);
    const size = (() => {
      try {
        return fs.statSync(file).size;
      } catch {
        return null;
      }
    })();
    if (size !== null) this.store.updateProgress(id, size, size);
    this.store.finish(id, file, name);
    if (this.settings().openDownloadWhenDone) {
      if (isExecutable(name)) console.info(`not auto-opening ${file}: it is executed rather than opened`);
      else void shell.openPath(file).then((err) => err && console.warn(`could not open the finished download: ${err}`));
    }
  }

  pause(id: string): void {
    const item = this.active.get(id);
    if (!item || item.isPaused()) return;
    item.pause();
    this.store.setState(id, "paused");
    this.store.setResume(id, resumeDataOf(item));
    this.notify("downloads-changed", null);
  }

  resume(id: string): void {
    const entry = this.store.get(id);
    if (!entry || entry.byEngine) return;
    const item = this.active.get(id);
    if (item?.canResume()) {
      item.resume();
      this.store.setState(id, "inProgress");
      this.store.setFailure(id, null, null);
      this.notify("downloads-changed", null);
      return;
    }
    const ses = this.regularSession;
    if (!ses) return;
    // The download is no longer in this run: pick it up again from the bytes on disk if Chromium
    // kept enough to do so, otherwise start the file over.
    const data = this.store.resumeOf(id);
    this.resuming = { id, path: entry.path };
    this.store.setState(id, "inProgress");
    this.notify("downloads-changed", null);
    if (data && fs.existsSync(entry.path)) {
      ses.createInterruptedDownload({ path: entry.path, ...data });
    } else {
      ses.downloadURL(entry.url);
    }
  }

  cancel(id: string): void {
    const item = this.active.get(id);
    if (item) {
      item.cancel(); // the "done" handler records it
      return;
    }
    const entry = this.store.get(id);
    if (entry && (entry.state === "paused" || entry.state === "interrupted")) {
      this.store.setState(id, "cancelled");
      this.notify("downloads-changed", null);
    }
  }

  /** Stops caring about a download whose record has been deleted. */
  forget(id: string): void {
    const item = this.active.get(id);
    this.active.delete(id);
    item?.cancel();
  }
}

function resumeDataOf(item: DownloadItem): ResumeData {
  return {
    urlChain: item.getURLChain(),
    mimeType: item.getMimeType(),
    offset: item.getReceivedBytes(),
    length: item.getTotalBytes(),
    lastModified: item.getLastModifiedTime(),
    eTag: item.getETag(),
    startTime: item.getStartTime(),
  };
}
