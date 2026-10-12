import { showOverlay } from "./tauriApi";
import { t } from "../i18n";

/** Wide enough for a couple of sentences, with room for the card's shadow. */
const NOTICE_WIDTH = 432;
/** A first guess at the height; the panel replaces it with its real one. */
const NOTICE_HEIGHT = 190;

/**
 * Tells the person something went wrong and why, in the browser's own notice
 * (see `overlay/panels/NoticePanel`) over the page – instead of the failure
 * ending in a rejected promise that nothing shows.
 *
 * Whatever comes in goes through `t()`: errors raised by the backend are plain
 * English sentences, translated here by their exact text when the dictionary
 * has them.
 */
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

/** For `.catch(reportFailure)`: shows what a rejected call said. */
export function reportFailure(error: unknown): void {
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  if (message) showNotice(message);
}
