import { useEffect, useRef, useState } from "react";
import { listen } from "../lib/events";
import {
  PluginPageInfo,
  pluginFileUrl,
  pluginPageInfo,
  pluginPageSend,
  pluginPageStorageGet,
} from "../lib/tauriApi";
import { getUiLanguage, t } from "../i18n";
import { answerCall, parseFrameMessage, ShellApi, THEME_VARS } from "./protocol";
import styles from "./PluginPage.module.css";

// One plugin's page, in a sandboxed frame.
//
// A plugin is third-party code, so it does not run here. This shell, which is
// the browser's own code, frames the plugin's file in a sandboxed iframe
// (opaque origin, no Tauri) and passes it just two things: reading its own
// storage and messaging its background page. See protocol.ts for how what the
// frame says is checked, and src-tauri/src/plugins/page.rs for how its files
// are served.
//
// Which plugin this is comes from the caller (the tab's own address, or the
// panel the window opened) and is confirmed by Rust -- never from the frame.

const SHELL_API: ShellApi = {
  storageGet: (key) => pluginPageStorageGet(key),
  send: (message) => pluginPageSend(message),
};

interface PluginFrameProps {
  pluginId: string;
  /** Changes whenever the theme does, so the page is sent the new colours. */
  themeKey: string;
}

export function PluginFrame({ pluginId, themeKey }: PluginFrameProps) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [info, setInfo] = useState<PluginPageInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    pluginPageInfo()
      .then((answer) => {
        // Rust names the plugin; one that is not the plugin asked for is not shown.
        if (answer.id === pluginId) setInfo(answer);
        else setFailed(true);
      })
      .catch(() => setFailed(true));
  }, [pluginId]);

  function post(message: unknown) {
    // "*": the frame has an opaque origin, which cannot be named as a target.
    // `contentWindow` is the only recipient.
    frameRef.current?.contentWindow?.postMessage(message, "*");
  }

  function sendInit() {
    const style = getComputedStyle(document.documentElement);
    const vars: Record<string, string> = {};
    for (const name of THEME_VARS) vars[name] = style.getPropertyValue(name).trim();
    post({
      kind: "drift-init",
      theme: document.documentElement.getAttribute("data-theme") ?? "light",
      colorScheme: style.colorScheme,
      lang: getUiLanguage(),
      vars,
    });
  }

  // Held in a ref so the one `message` listener below always calls the
  // current `sendInit`.
  const sendInitRef = useRef(sendInit);
  useEffect(() => {
    sendInitRef.current = sendInit;
  });

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const frame = frameRef.current?.contentWindow;
      if (!frame || event.source !== frame) return;
      const parsed = parseFrameMessage(event.data, pluginId);
      if (!parsed.ok) {
        console.warn("[plugin-page] refused a message:", parsed.reason);
        return;
      }
      if (parsed.call.method === "ready") {
        sendInitRef.current();
        return;
      }
      void answerCall(parsed.call, SHELL_API).then((reply) => {
        if (reply) post(reply);
      });
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [pluginId]);

  // The theme is chosen elsewhere in the browser; the page follows it.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => sendInitRef.current());
    return () => window.cancelAnimationFrame(frame);
  }, [themeKey]);

  // The background page wrote something: tell the page to read again.
  useEffect(() => {
    const unlisten = listen<{ pluginId: string; key: string }>("plugin-storage-changed", (event) => {
      if (event.payload.pluginId !== pluginId) return;
      post({ kind: "drift-event", name: "storage-changed", key: event.payload.key });
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, [pluginId]);

  if (failed) {
    return <div className={styles.unavailable}>{t("This extension page is not available.")}</div>;
  }
  if (!info) return null;

  return (
    <iframe
      ref={frameRef}
      className={styles.frame}
      title={info.name}
      sandbox="allow-scripts"
      src={pluginFileUrl(info.id, info.page)}
    />
  );
}
