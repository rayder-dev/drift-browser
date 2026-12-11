import { HistoryEntry } from "./ipcApi";

export interface HabitSite {
  url: string;
  title: string;
  distinctDays: number;
}

const WINDOW_MINUTES = 45;
const MIN_DISTINCT_DAYS = 3;
const MAX_SUGGESTIONS = 4;
const LOOKBACK_DAYS = 30;

function minutesSinceMidnight(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

function circularDiff(a: number, b: number): number {
  const diff = Math.abs(a - b) % (24 * 60);
  return Math.min(diff, 24 * 60 - diff);
}

export function computeHabitualSites(entries: HistoryEntry[], now: Date): HabitSite[] {
  const nowMinutes = minutesSinceMidnight(now);
  const cutoff = now.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
  const todayKey = now.toDateString();

  const daysByUrl = new Map<string, Set<string>>();
  const latestTitleByUrl = new Map<string, { title: string; at: number }>();

  for (const entry of entries) {
    if (entry.visitedAt < cutoff) continue;
    const visited = new Date(entry.visitedAt);
    if (circularDiff(minutesSinceMidnight(visited), nowMinutes) > WINDOW_MINUTES) continue;

    const dayKey = visited.toDateString();
    if (dayKey === todayKey) continue;

    const days = daysByUrl.get(entry.url) ?? new Set<string>();
    days.add(dayKey);
    daysByUrl.set(entry.url, days);

    const latest = latestTitleByUrl.get(entry.url);
    if (!latest || entry.visitedAt > latest.at) {
      latestTitleByUrl.set(entry.url, { title: entry.title, at: entry.visitedAt });
    }
  }

  const sites: HabitSite[] = [];
  for (const [url, days] of daysByUrl) {
    if (days.size < MIN_DISTINCT_DAYS) continue;
    sites.push({
      url,
      title: latestTitleByUrl.get(url)?.title ?? url,
      distinctDays: days.size,
    });
  }

  sites.sort((a, b) => b.distinctDays - a.distinctDays);
  return sites.slice(0, MAX_SUGGESTIONS);
}

const LAST_SHOWN_KEY = "drift-habit-suggestion-last-shown";
const LEGACY_LAST_SHOWN_KEY = "fjord-habit-suggestion-last-shown";

export function habitSuggestionShownToday(): boolean {
  const today = new Date().toDateString();
  return (
    localStorage.getItem(LAST_SHOWN_KEY) === today ||
    localStorage.getItem(LEGACY_LAST_SHOWN_KEY) === today
  );
}

export function markHabitSuggestionShown(): void {
  localStorage.setItem(LAST_SHOWN_KEY, new Date().toDateString());
  localStorage.removeItem(LEGACY_LAST_SHOWN_KEY);
}
