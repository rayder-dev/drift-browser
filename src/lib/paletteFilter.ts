export function filterPaletteItems<T extends { label: string }>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, 40);
  return items.filter((item) => item.label.toLowerCase().includes(q)).slice(0, 40);
}
