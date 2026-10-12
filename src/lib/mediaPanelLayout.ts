/**
 * Geometry shared by the media panel and the toolbar button that opens it.
 *
 * The overlay is a real OS-level window: `MediaButton` picks its size when it
 * opens, and `MediaPanel` re-sizes it when a row expands. Both have to agree
 * on the collapsed height or the panel jumps by a few pixels the first time a
 * row is opened — which is exactly what a duplicated set of magic numbers in
 * two files eventually drifts into.
 */

export const MEDIA_PANEL_WIDTH = 320;
/** Row (26px control + 2*6px padding) plus the 2px gap below it. */
export const MEDIA_ROW_HEIGHT = 40;
/** Panel padding (2*6px) + border (2*1px), minus the gap after the last row. */
export const MEDIA_PANEL_PADDING = 12;
/** Most rows shown before the list scrolls: a single player fits exactly,
 *  a second tab is what brings the scrollbar. */
export const MEDIA_MAX_ROWS = 1;
/** Extra height the expanded speed/volume block needs.
 *  Segments (30) + slider row (24) + gaps and padding (24). Dropped from 118
 *  when the two heading rows came out — they only repeated the value the
 *  control next to them was already showing. */
export const MEDIA_CONTROLS_HEIGHT = 78;
/** The "Reset" button, which is only rendered when something is off-normal.
 *  Counted separately rather than always reserved: reserving it would leave a
 *  strip of empty panel below the slider in the ordinary case, and not
 *  counting it at all would push it past the window's bottom edge in the case
 *  it does appear. */
export const MEDIA_RESET_HEIGHT = 33;

/** Panel height for `rowCount` tabs and the current expansion state. */
export function mediaPanelHeight(
  rowCount: number,
  expanded: boolean,
  showsReset = false,
): number {
  const rows = Math.min(rowCount, MEDIA_MAX_ROWS);
  return (
    MEDIA_PANEL_PADDING +
    rows * MEDIA_ROW_HEIGHT +
    (expanded ? MEDIA_CONTROLS_HEIGHT : 0) +
    (expanded && showsReset ? MEDIA_RESET_HEIGHT : 0)
  );
}
