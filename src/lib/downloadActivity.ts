import { useEffect, useState } from "react";
import { listen } from "./events";
import { getDownloads } from "./tauriApi";

/** Whether any download is currently in progress — shared by the toolbar's
 * overflow-menu trigger (components/Toolbar/OverflowMenu.tsx) and the
 * dropdown's own Downloads item (overlay/panels/OverflowMenuPanel.tsx, a
 * separate document/webview) so both can show the same pulsing indicator
 * without either guessing at the other's state. The backend broadcasts
 * "downloads-changed" app-wide on every start/finish (see
 * src-tauri/src/downloads/native.rs and src-tauri/src/commands/downloads.rs),
 * so this just re-checks the list each time rather than tracking individual
 * downloads itself. */
export function useDownloadActivity(): boolean {
  const [active, setActive] = useState(false);

  useEffect(() => {
    function refresh() {
      void getDownloads().then((downloads) => {
        setActive(downloads.some((d) => d.state === "inProgress"));
      });
    }
    refresh();
    const unlisten = listen("downloads-changed", refresh);
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  return active;
}
