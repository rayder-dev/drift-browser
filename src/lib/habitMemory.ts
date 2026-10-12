import { HistoryEntry } from "./tauriApi";

export interface HabitSite {
  url: string;
  title: string;
  /** Distinct calendar days (excluding today) this site was visited around
   * the same time of day, within the lookback window. */
  distinctDays: number;
}

// How close (in minutes of day) a past visit has to be to "now" to count
// toward the same habit. Wide enough to catch "usually check email between
// 8 and 9" without also catching everything visited that whole day.
const WINDOW_MINUTES = 45;
// A site has to show up around this time on at least this many *different*
// days before it reads as a pattern rather than coincidence.
const MIN_DISTINCT_DAYS = 3;
const MAX_SUGGESTIONS = 4;
// Only mines recent history — a habit from months ago that's since stopped
// shouldn't keep getting suggested forever just because it's still in the
// history file.
const LOOKBACK_DAYS = 30;

function minutesSinceMidnight(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

// Circular distance between two times-of-day in minutes, so 23:50 and 00:10
// come out 20 minutes apart instead of ~23h40m — habits that straddle
// midnight (rare, but "wraps" here rather than being silently excluded)
// still match correctly.
function circularDiff(a: number, b: number): number {
  const diff = Math.abs(a - b) % (24 * 60);
  return Math.min(diff, 24 * 60 - diff);
}

/**
 * Finds sites `entries` shows a habitual pattern of visiting around `now`'s
 * time of day — the data behind the "you usually open these" suggestion
 * prompt. Pure function (no I/O) so it's cheaply testable and reusable
 * regardless of where the history list came from.
 */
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
    // Today itself doesn't count as evidence — the point is recognizing a
    // pattern from *other* days, not echoing back a visit from minutes ago.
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
/** The key this used before the app was renamed to Drift. Still read (once,
 * on the way to writing the current one) so the rename doesn't hand everyone
 * a second suggestion on the same day it ships. */
const LEGACY_LAST_SHOWN_KEY = "fjord-habit-suggestion-last-shown";

/** Whether the suggestion has already been offered today — at most once a
 * day, not once per tab or per relaunch, or it would nag. Local to this
 * device/profile (localStorage), not synced anywhere. */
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
