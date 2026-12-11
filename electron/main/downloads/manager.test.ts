// @vitest-environment node
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DownloadItem, Session } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../settings/settings";
import { DownloadManager } from "./manager";
import { DownloadsStore } from "./storage";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-dlmgr-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function fakeSession() {
  const ses = Object.assign(new EventEmitter(), { downloadURL: vi.fn(), createInterruptedDownload: vi.fn() });
  return ses as unknown as Session & { downloadURL: ReturnType<typeof vi.fn> };
}

function fakeItem(url: string) {
  let savePath = "";
  const item = Object.assign(new EventEmitter(), {
    getURL: () => url,
    getURLChain: () => [url],
    getFilename: () => "file.bin",
    setSavePath: (p: string) => void (savePath = p),
    getSavePath: () => savePath,
    getTotalBytes: () => 100,
    getReceivedBytes: () => 10,
    getMimeType: () => "application/octet-stream",
    getLastModifiedTime: () => "",
    getETag: () => "",
    getStartTime: () => 0,
    isPaused: () => false,
    canResume: () => false,
  });
  return item as unknown as DownloadItem & EventEmitter;
}

describe("picking a download up again", () => {
  it("sends a private download through its own private session, not the ordinary profile", () => {
    const store = new DownloadsStore(dir);
    const settings = { downloadDir: path.join(dir, "out"), askWhereToSave: false, openDownloadWhenDone: false } as unknown as Settings;
    const manager = new DownloadManager(store, () => settings, () => undefined);
    const regular = fakeSession();
    const priv = fakeSession();
    manager.attach(regular, false);
    manager.attach(priv, true);

    const item = fakeItem("https://files.test/file.bin");
    priv.emit("will-download", {}, item, null);
    const entry = store.list()[0];
    expect(entry.incognito).toBe(true);
    item.emit("done", {}, "interrupted");

    manager.resume(entry.id);
    expect(priv.downloadURL).toHaveBeenCalledWith("https://files.test/file.bin");
    expect(regular.downloadURL).not.toHaveBeenCalled();
  });
});
