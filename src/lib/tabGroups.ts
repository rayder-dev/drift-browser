// Shared between TabSystemContext.tsx (which owns actual group state) and
// the overlay webview's TabContextMenuPanel.tsx (which offers these same
// swatches when creating a group from the tab context menu, but lives in a
// separate document and can't reach into the tab-system provider directly).
export const GROUP_COLORS = ["#8b5cf6", "#5b8cff", "#ef4b4b", "#22c55e", "#f59e0b"];
