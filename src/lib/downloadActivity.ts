import { useEffect, useState } from "react";
import { listen } from "./events";
import { getCurrentWebview } from "@ipc/webview";
import { getDownloads } from "./ipcApi";
import { playSound } from "./uiSounds";
import { isChromeLabel } from "./windowLabel";

function isChromeDocument(): boolean {
  try {
    return isChromeLabel(getCurrentWebview().label);
  } catch {
    return false;
  }
}

const UNSEEN_KEY = "drift-downloads-unseen";

export type DownloadDot = "none" | "busy" | "done" | "error";

type Unseen = "" | "done" | "error";

function readUnseen(): Unseen {
  try {
    const v = localStorage.getItem(UNSEEN_KEY);
    return v === "error" ? "error" : v === "1" ? "done" : "";
  } catch {
    return "";
  }
}

function writeUnseen(v: Unseen): void {
  try {
    if (v === "") localStorage.removeItem(UNSEEN_KEY);
    else localStorage.setItem(UNSEEN_KEY, v === "error" ? "error" : "1");
  } catch {
    void 0;
  }
}

export function markDownloadsSeen(): void {
  writeUnseen("");
}

export function useDownloadDot(): DownloadDot {
  const [busy, setBusy] = useState(false);
  const [unseen, setUnseen] = useState<Unseen>(readUnseen);

  useEffect(() => {
    let alive = true;
    let running = new Set<string>();
    function refresh() {
      void getDownloads().then((downloads) => {
        if (!alive) return;
        const ended = downloads.filter((d) => running.has(d.id));
        if (ended.some((d) => d.state === "failed" || d.state === "interrupted")) {
          writeUnseen("error");
          setUnseen("error");
        } else if (ended.some((d) => d.state === "completed") && readUnseen() !== "error") {
          writeUnseen("done");
          setUnseen("done");
          if (isChromeDocument()) playSound("done");
        }
        running = new Set(downloads.filter((d) => d.state === "inProgress").map((d) => d.id));
        setBusy(running.size > 0);
      });
    }
    function onStorage(e: StorageEvent) {
      if (e.key === UNSEEN_KEY || e.key === null) setUnseen(readUnseen());
    }
    refresh();
    const unlisten = listen("downloads-changed", refresh);
    window.addEventListener("storage", onStorage);
    return () => {
      alive = false;
      window.removeEventListener("storage", onStorage);
      unlisten.then((fn) => fn());
    };
  }, []);

  if (unseen === "error") return "error";
  return busy ? "busy" : unseen === "done" ? "done" : "none";
}
