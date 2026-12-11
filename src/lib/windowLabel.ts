import { getCurrentWindow } from "@ipc/window";

export const MAIN_WINDOW = "main";

export function windowLabel(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    return MAIN_WINDOW;
  }
}

export function isMainWindow(): boolean {
  return windowLabel() === MAIN_WINDOW;
}

export function isChromeLabel(label: string): boolean {
  return label === MAIN_WINDOW || label.startsWith("win-");
}
