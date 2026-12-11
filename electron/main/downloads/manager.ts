import { app, shell, type DownloadItem, type Session, type WebContents } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { Settings } from "../settings/settings";
import { Failure } from "./failure";
import { discardPartialFiles, isExecutable, isHtmlMasquerading, markAsDownloaded, safeFileName, uniqueDownloadPath } from "./safety";
import type { DownloadsStore, ResumeData } from "./storage";

const PROGRESS_INTERVAL_MS = 200;

type Notify = (event: string, payload: unknown) => void;

export interface JobControl {
  owns(id: string): boolean;
  pause(id: string): Promise<void>;
  resume(id: string): void;
  cancel(id: string): Promise<void>;
  forget(id: string): void;
}

const ADOPT_WAIT_MS = 15_000;

export class DownloadManager {
  private readonly active = new Map<string, DownloadItem>();
  private readonly reserved = new Set<string>();
  private regularSession: Session | null = null;
  private readonly sessionOf = new Map<string, Session>();
  private resuming: { id: string; path: string; url: string } | null = null;
  private readonly adopted = new Map<string, { id: string; path: string }>();
  private jobs: JobControl | null = null;

  constructor(
    private readonly store: DownloadsStore,
    private readonly settings: () => Settings,
    private readonly notify: Notify,
  ) {}

  attach(ses: Session, incognito: boolean): void {
    if (!incognito) this.regularSession ??= ses;
    ses.on("will-download", (_e, item, wc) => {
      this.begin(item, incognito, ses);
      if (wc) this.fromPage?.(wc);
    });
  }

  private fromPage: ((wc: WebContents) => void) | null = null;

  onFromPage(fn: (wc: WebContents) => void): void {
    this.fromPage = fn;
  }

  attachJobs(jobs: JobControl): void {
    this.jobs = jobs;
  }

  adopt(url: string, id: string, target: string): void {
    const earlier = this.adopted.get(url);
    if (earlier) this.dropAdopted(url, earlier.id);
    this.adopted.set(url, { id, path: target });
    setTimeout(() => {
      if (this.adopted.get(url)?.id === id) this.dropAdopted(url, id);
    }, ADOPT_WAIT_MS).unref();
  }

  private dropAdopted(url: string, id: string): void {
    this.adopted.delete(url);
    if (this.active.has(id) || this.store.get(id)?.state !== "inProgress") return;
    const failure = Failure.network("the transfer did not start");
    this.store.setFailure(id, failure.code, failure.detail);
    this.store.setState(id, "failed");
    this.notify("downloads-changed", null);
  }

  private begin(item: DownloadItem, incognito: boolean, ses: Session): void {
    const url = item.getURL();
    const chainStart = item.getURLChain()[0] ?? url;
    const ahead = this.adopted.get(chainStart) ?? this.adopted.get(url) ?? null;
    this.adopted.delete(chainStart);
    this.adopted.delete(url);
    const mine = this.resuming && (this.resuming.url === url || this.resuming.url === chainStart) ? this.resuming : null;
    if (mine) this.resuming = null;
    const picked = mine ?? ahead;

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
      let dir = this.settings().downloadDir || app.getPath("downloads");
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (e) {
        console.warn(`download folder ${dir} is not usable: ${e instanceof Error ? e.message : String(e)}`);
        dir = app.getPath("downloads");
        try {
          fs.mkdirSync(dir, { recursive: true });
        } catch {
          item.cancel();
          return;
        }
      }
      askFirst = this.settings().askWhereToSave;
      if (askFirst) {
        target = path.join(dir, filename);
        item.setSaveDialogOptions({ defaultPath: target });
      } else {
        const unfinished = this.store.list().filter((e) => e.state === "inProgress" || e.state === "paused" || e.state === "interrupted" || e.state === "failed");
        target = uniqueDownloadPath(dir, filename, new Set([...this.reserved, ...unfinished.map((e) => e.path)]));
        item.setSavePath(target);
      }
      id = this.store.start(url, path.basename(target), target, incognito);
    }
    this.reserved.add(target);
    this.active.set(id, item);
    this.sessionOf.set(id, ses);
    const total = item.getTotalBytes();
    this.store.updateProgress(id, item.getReceivedBytes(), total > 0 ? total : null);
    this.notify("downloads-changed", null);

    let lastTick = 0;
    item.on("updated", (_e, state) => {
      const savePath = item.getSavePath();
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
      if (!this.store.get(id)) return;
      const final = item.getSavePath() || target;
      if (state === "completed") {
        try {
          this.complete(id, final, url, item.getMimeType());
        } catch (e) {
          console.warn(`could not finish download ${id}: ${e instanceof Error ? e.message : String(e)}`);
          this.store.setState(id, "failed");
          this.store.setFailure(id, "disk", e instanceof Error ? e.message : String(e));
        }
      }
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
    if (this.jobs?.owns(id)) {
      void this.jobs.pause(id);
      return;
    }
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
    if (this.jobs?.owns(id)) return this.jobs.resume(id);
    if (entry.source !== "direct") {
      const failure = Failure.noStream("the browser was closed while it was downloading; start it again from the page");
      this.store.setFailure(id, failure.code, failure.detail);
      this.store.setState(id, "failed");
      this.notify("downloads-changed", null);
      return;
    }
    if (entry.state !== "paused" && entry.state !== "interrupted" && entry.state !== "failed" && entry.state !== "cancelled") return;
    const item = this.active.get(id);
    if (item?.canResume()) {
      item.resume();
      this.store.setState(id, "inProgress");
      this.store.setFailure(id, null, null);
      this.notify("downloads-changed", null);
      return;
    }
    const ses = entry.incognito ? this.sessionOf.get(id) : this.regularSession;
    if (!ses) return;
    const data = this.store.resumeOf(id);
    if (this.resuming && this.resuming.id !== id) this.store.setState(this.resuming.id, "interrupted");
    this.resuming = { id, path: entry.path, url: entry.url };
    this.store.setState(id, "inProgress");
    this.notify("downloads-changed", null);
    if (data && fs.existsSync(entry.path)) {
      ses.createInterruptedDownload({ path: entry.path, ...data });
    } else {
      ses.downloadURL(entry.url);
    }
  }

  cancel(id: string): void {
    if (this.jobs?.owns(id)) {
      void this.jobs.cancel(id);
      return;
    }
    const item = this.active.get(id);
    if (item) {
      item.cancel();
      return;
    }
    const entry = this.store.get(id);
    if (entry && (entry.state === "paused" || entry.state === "interrupted")) {
      if (entry.source !== "direct") discardPartialFiles([entry]);
      this.store.setState(id, "cancelled");
      this.notify("downloads-changed", null);
    }
  }

  forget(id: string): void {
    this.jobs?.forget(id);
    this.sessionOf.delete(id);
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
