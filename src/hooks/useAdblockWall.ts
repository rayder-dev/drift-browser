import { useEffect, useRef } from "react";
import { listen } from "../lib/events";
import { showOverlay } from "../lib/ipcApi";
import type { AdblockWallPayload } from "../overlay/panels/AdblockWallPanel";

export const ADBLOCK_WALL_KIND = "adblock-wall";
const WIDTH = 380;
const HEIGHT = 190;

export function useAdblockWall(activeTabId: string | null | undefined): void {
  const activeRef = useRef(activeTabId);
  activeRef.current = activeTabId;

  useEffect(() => {
    const unlisten = listen<AdblockWallPayload>("adblock-wall", (event) => {
      const payload = event.payload;
      if (!payload || payload.tabId !== activeRef.current) return;
      const anchor = document.querySelector('[data-toolbar-anchor="more"]')?.getBoundingClientRect();
      const left = Math.max(8, (anchor ? anchor.right : window.innerWidth - 16) - WIDTH);
      const top = (anchor ? anchor.bottom : 56) + 8;
      void showOverlay(ADBLOCK_WALL_KIND, { left, top, width: WIDTH, height: HEIGHT }, payload);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);
}
