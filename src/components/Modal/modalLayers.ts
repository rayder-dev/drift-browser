/** Explicit stacking order for the app's full-window modals.
 *
 * Settings and Shortcuts previously both sat at a hard-coded `z-index: 2000`
 * and were both mounted unconditionally, so opening one while the other was
 * up left the winner decided by render order, and each one's backdrop
 * click-outside could close the wrong dialog. Naming the layers makes the
 * intended order reviewable in one place.
 *
 * Its own module rather than a second export from `ModalShell.tsx`: a file
 * that exports both a component and a constant cannot be hot-reloaded on its
 * own during development — every edit to the modal shell reloads the whole
 * window instead of swapping the component in place.
 */
export const MODAL_LAYER = {
  settings: 2000,
  shortcuts: 2010,
  // No `insight` entry: InsightPanel is a docked side panel (see
  // components/Insight/InsightPanel.module.css), not a ModalShell — it
  // deliberately doesn't hide the page it's inspecting.
  commandPalette: 2020,
  /** Confirmations sit above whatever raised them. */
  confirm: 2100,
} as const;
