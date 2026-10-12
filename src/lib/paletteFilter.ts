/** The command palette's rows for `query`, at most 40: every item whose label
 * contains what was typed, or the first 40 when nothing has been typed. */
export function filterPaletteItems<T extends { label: string }>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, 40);
  return items.filter((item) => item.label.toLowerCase().includes(q)).slice(0, 40);
}
