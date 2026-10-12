import { N_, getUiLanguage, t } from "../i18n";
/**
 * Bucketing history rows into the headings the page lists them under.
 *
 * Kept apart from the page because it is the part with the awkward edges —
 * week starts, month lengths, "today" moving while the page is open — and
 * those are worth testing without a DOM around them.
 */

export type HistoryRange = "day" | "week" | "month" | "year";

export const HISTORY_RANGES: { value: HistoryRange; label: string }[] = [
  { value: "day", label: N_("Day") },
  { value: "week", label: N_("Week") },
  { value: "month", label: N_("Month") },
  { value: "year", label: N_("Year") },
];

/** Local midnight of the day `ts` falls in. */
function startOfDay(ts: number): Date {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Monday of the week `ts` falls in. Monday rather than Sunday because a
 *  "week of" heading that splits the weekend reads as two weeks to most of
 *  the people using this. */
function startOfWeek(ts: number): Date {
  const d = startOfDay(ts);
  // getDay() is 0 for Sunday, which is 6 days *after* the Monday we want.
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

/** The first instant of the bucket `ts` belongs to — the grouping key.
 *
 * A timestamp rather than a formatted string: two different weeks can format
 * the same way across a year boundary, and a key that collides merges two
 * headings into one. */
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

/** The heading for a bucket, relative to `now`.
 *
 * The nearest one or two buckets get a name instead of a date, the way the
 * day list has always said "Today" — at the moment you are looking at it,
 * "This month" is both shorter and easier to place than "August 2026". */
export function bucketLabel(start: number, range: HistoryRange, now: number = Date.now()): string {
  const current = bucketStart(now, range);

  if (start === current) {
    return t({ day: "Today", week: "This week", month: "This month", year: "This year" }[range]);
  }
  // One bucket back is found by stepping to just before this one starts,
  // rather than by subtracting a fixed length: months and years have none,
  // and weeks lose an hour twice a year to daylight saving.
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

/** Splits rows into buckets, keeping the order they arrived in.
 *
 * The store hands back newest first and the headings follow from that, so no
 * sort happens here: re-sorting would only hide it if that ever stopped being
 * true. */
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
