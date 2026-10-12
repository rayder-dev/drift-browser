import { useEffect, useState } from "react";
import { listen } from "./events";

interface OverlayOpenPayload {
  kind: string;
}

interface OverlayOpenPayloadWithPayload {
  kind: string;
  payload?: { tabId?: string };
}

/**
 * Tracks whether *this* trigger's dropdown is the one currently showing in
 * the overlay webview (see lib/tauriApi.ts's showOverlay/hideOverlay and
 * src-tauri/src/commands/tabs.rs). Only one dropdown can be open at a time,
 * so opening any one of them implicitly closes whichever other was open —
 * every trigger listens for the same two broadcast events rather than each
 * tracking its own local "open" state, so they can't drift out of sync with
 * what's actually on screen (e.g. one trigger still showing itself as
 * "expanded" after a *different* trigger's click took over the overlay).
 */
export function useOverlayOpen(kind: string): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const unlistenOpened = listen<OverlayOpenPayload>("overlay-opened", (event) => {
      setOpen(event.payload.kind === kind);
    });
    const unlistenClosed = listen("overlay-closed", () => setOpen(false));
    return () => {
      unlistenOpened.then((fn) => fn());
      unlistenClosed.then((fn) => fn());
    };
  }, [kind]);

  return open;
}

/**
 * Whether *any* dropdown is currently showing in the overlay webview,
 * whichever one it is.
 *
 * For chrome that is drawn in the main window and therefore cannot appear
 * above an overlay: the overlay is a separate native webview stacked over
 * this one, so a tab preview opening underneath an open address-bar
 * dropdown was drawn half-covered, with no way to raise it. Anything that
 * would land in that region checks this and stays hidden instead.
 */
export function useAnyOverlayOpen(): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const unlistenOpened = listen("overlay-opened", () => setOpen(true));
    const unlistenClosed = listen("overlay-closed", () => setOpen(false));
    return () => {
      unlistenOpened.then((fn) => fn());
      unlistenClosed.then((fn) => fn());
    };
  }, []);

  return open;
}

/**
 * Same idea as `useOverlayOpen`, but for the tab right-click context menu
 * ("tab-context"), which every open tab can trigger — a plain `kind` check
 * can't tell *which* tab's menu is showing, since they all share one kind.
 * TabCard.tsx uses this to know when its own row is the one behind the
 * currently open menu, both to toggle it closed on a second right-click and
 * to close it on an outside click (see that file — this overlay had no way
 * to close itself before, short of picking one of its own menu items).
 */
export function useTabContextMenuOpenFor(tabId: string): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const unlistenOpened = listen<OverlayOpenPayloadWithPayload>("overlay-opened", (event) => {
      setOpen(event.payload.kind === "tab-context" && event.payload.payload?.tabId === tabId);
    });
    const unlistenClosed = listen("overlay-closed", () => setOpen(false));
    return () => {
      unlistenOpened.then((fn) => fn());
      unlistenClosed.then((fn) => fn());
    };
  }, [tabId]);

  return open;
}
