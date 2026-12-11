import type { MouseEvent as ReactMouseEvent } from "react";
import { showOverlay } from "./ipcApi";

export const NEW_TAB_MENU_KIND = "new-tab-menu";
const NEW_TAB_MENU_WIDTH = 210;
const NEW_TAB_MENU_HEIGHT = 2 * 28 + 20;

export function openNewTabMenu(e: ReactMouseEvent<HTMLElement>): void {
  e.preventDefault();
  const rect = e.currentTarget.getBoundingClientRect();
  void showOverlay(NEW_TAB_MENU_KIND, { left: rect.left, top: rect.bottom + 4, width: NEW_TAB_MENU_WIDTH, height: NEW_TAB_MENU_HEIGHT });
}
