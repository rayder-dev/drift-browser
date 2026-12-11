import { showOverlay } from "./ipcApi";
import { t } from "../i18n";

const NOTICE_WIDTH = 432;
const NOTICE_HEIGHT = 190;

export function showNotice(message: string, title = t("Couldn't do that")): void {
  const width = Math.min(NOTICE_WIDTH, Math.max(window.innerWidth - 32, 240));
  void showOverlay(
    "notice",
    {
      left: Math.max((window.innerWidth - width) / 2, 8),
      top: Math.max(window.innerHeight * 0.22, 96),
      width,
      height: NOTICE_HEIGHT,
    },
    { title, message: t(message) },
  ).catch(() => {});
}

export function reportFailure(error: unknown): void {
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  if (message) showNotice(message);
}
