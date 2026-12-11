import { N_, getUiLanguage, t } from "../i18n";

export type HistoryRange = "day" | "week" | "month" | "year";

export const HISTORY_RANGES: { value: HistoryRange; label: string }[] = [
  { value: "day", label: N_("Day") },
  { value: "week", label: N_("Week") },
  { value: "month", label: N_("Month") },
  { value: "year", label: N_("Year") },
];

function startOfDay(ts: number): Date {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d;
}

function startOfWeek(ts: number): Date {
  const d = startOfDay(ts);
  const offset = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - offset);
  return d;
}

function startOfMonth(ts: number): Date {
  const d = startOfDay(ts);
  d.setDate(1);
  return d;
}

function startOfYear(ts: number): Date {
  const d = startOfMonth(ts);
  d.setMonth(0);
  return d;
}

export function bucketStart(ts: number, range: HistoryRange): number {
  switch (range) {
    case "day":
      return startOfDay(ts).getTime();
    case "week":
      return startOfWeek(ts).getTime();
    case "month":
      return startOfMonth(ts).getTime();
    case "year":
      return startOfYear(ts).getTime();
  }
}

export function bucketLabel(start: number, range: HistoryRange, now: number = Date.now()): string {
  const current = bucketStart(now, range);

  if (start === current) {
    return t({ day: "Today", week: "This week", month: "This month", year: "This year" }[range]);
  }
  const previous = bucketStart(current - 1, range);
  if (start === previous) {
    return t({ day: "Yesterday", week: "Last week", month: "Last month", year: "Last year" }[range]);
  }

  const date = new Date(start);
  switch (range) {
    case "day":
      return date.toLocaleDateString(getUiLanguage(), { month: "long", day: "numeric", year: "numeric" });
    case "week": {
      const end = new Date(start);
      end.setDate(end.getDate() + 6);
      const from = date.toLocaleDateString(getUiLanguage(), { month: "short", day: "numeric" });
      const to = end.toLocaleDateString(getUiLanguage(), {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
      return `${from} – ${to}`;
    }
    case "month":
      return date.toLocaleDateString(getUiLanguage(), { month: "long", year: "numeric" });
    case "year":
      return String(date.getFullYear());
  }
}

export interface HistoryGroup<T> {
  key: number;
  label: string;
  entries: T[];
}

export function groupHistory<T extends { visitedAt: number }>(
  entries: T[],
  range: HistoryRange,
  now: number = Date.now(),
): HistoryGroup<T>[] {
  const buckets = new Map<number, T[]>();
  for (const entry of entries) {
    const key = bucketStart(entry.visitedAt, range);
    const list = buckets.get(key);
    if (list) list.push(entry);
    else buckets.set(key, [entry]);
  }
  return Array.from(buckets, ([key, groupEntries]) => ({
    key,
    label: bucketLabel(key, range, now),
    entries: groupEntries,
  }));
}
