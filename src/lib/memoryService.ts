import { useEffect, useState } from "react";
import { TabMemory, getTabMemory } from "./tauriApi";
import { t, fixed1 } from "../i18n";

/** How often the memory figures refresh while at least one preview is
 * showing them. Sampling walks every live renderer process, so this is
 * deliberately slow — the number is an at-a-glance indicator, not a live
 * graph, and a tighter interval would cost more than the information is
 * worth. */
const POLL_INTERVAL_MS = 4000;

/** One in-flight poll shared by every mounted preview, rather than one per
 * card: several previews can be open at once (and each re-renders on hover),
 * and sampling is a process walk that should happen once per interval no
 * matter how many components are watching. */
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
    // A failed sample just leaves the previous figures in place; the row
    // renders "—" until one succeeds.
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

/** Latest memory figure for one tab, or null when it has none (suspended,
 * or the runtime doesn't report frame ids).
 *
 * `polling` is what actually costs something — a sample walks every live
 * renderer process — so it is the caller's job to say when the figure is
 * being *looked at*, not merely when its component exists. That distinction
 * is the whole point: a tab preview stays mounted after the pointer leaves
 * it (it is only hidden by CSS, so it can fade out), and while `polling`
 * was tied to mounting, one hover left the 4-second sample running for the
 * rest of the session.
 *
 * The last figure is kept when polling stops rather than blanked, so a
 * preview fading out doesn't visibly drop to "—" on its way. */
export function useTabMemory(tabId: string, polling: boolean): TabMemory | null {
  const [value, setValue] = useState<TabMemory | null>(() => latest.get(tabId) ?? null);

  useEffect(() => {
    if (!polling) return;
    return subscribe((rows) => setValue(rows.get(tabId) ?? null));
  }, [tabId, polling]);

  return value;
}

/** Bytes as a short human-readable string, e.g. `128 MB`. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "–";
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.round(bytes / 1024)} ${t("KB")}`;
  if (mb < 1024) return `${Math.round(mb)} ${t("MB")}`;
  return `${fixed1(mb / 1024)} ${t("GB")}`;
}

/** Every live tab's latest figure, by tab id — the task manager's view.
 * Same sampling, and the same rule about `polling`, as `useTabMemory`. */
export function useAllTabMemory(polling: boolean): ReadonlyMap<string, TabMemory> {
  const [value, setValue] = useState<ReadonlyMap<string, TabMemory>>(() => latest);

  useEffect(() => {
    if (!polling) return;
    return subscribe(setValue);
  }, [polling]);

  return value;
}
