export const MEDIA_PANEL_WIDTH = 320;
export const MEDIA_ROW_HEIGHT = 40;
export const MEDIA_PANEL_PADDING = 12;
export const MEDIA_MAX_ROWS = 1;
export const MEDIA_CONTROLS_HEIGHT = 78;
export const MEDIA_RESET_HEIGHT = 33;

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
