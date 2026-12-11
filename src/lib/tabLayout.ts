export const MIN_TAB_WIDTH = 70;

export function effectiveMinTabWidth(saved: number): number {
  return Math.max(MIN_TAB_WIDTH, saved);
}
