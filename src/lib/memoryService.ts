import { useEffect, useState } from "react";
import { TabMemory, getTabMemory } from "./ipcApi";
import { t, fixed1 } from "../i18n";

const POLL_INTERVAL_MS = 4000;

let subscribers = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let latest: Map<string, TabMemory> = new Map();
const listeners = new Set<(value: Map<string, TabMemory>) => void>();

async function poll() {
  try {
    const rows = await getTabMemory();
    latest = new Map(rows.map((row) => [row.id, row]));
    for (const listener of listeners) listener(latest);
  } catch {
    void 0;
  }
}

function subscribe(listener: (value: Map<string, TabMemory>) => void) {
  listeners.add(listener);
  subscribers += 1;
  if (subscribers === 1) {
    void poll();
    timer = setInterval(() => void poll(), POLL_INTERVAL_MS);
  } else {
    listener(latest);
  }
  return () => {
    listeners.delete(listener);
    subscribers -= 1;
    if (subscribers === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function useTabMemory(tabId: string, polling: boolean): TabMemory | null {
  const [value, setValue] = useState<TabMemory | null>(() => latest.get(tabId) ?? null);

  useEffect(() => {
    if (!polling) return;
    return subscribe((rows) => setValue(rows.get(tabId) ?? null));
  }, [tabId, polling]);

  return value;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "–";
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.round(bytes / 1024)} ${t("KB")}`;
  if (mb < 1024) return `${Math.round(mb)} ${t("MB")}`;
  return `${fixed1(mb / 1024)} ${t("GB")}`;
}

export function useAllTabMemory(polling: boolean): ReadonlyMap<string, TabMemory> {
  const [value, setValue] = useState<ReadonlyMap<string, TabMemory>>(() => latest);

  useEffect(() => {
    if (!polling) return;
    return subscribe(setValue);
  }, [polling]);

  return value;
}
