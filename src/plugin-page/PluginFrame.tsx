import { useEffect, useRef, useState } from "react";
import { listen } from "../lib/events";
import {
  PluginPageInfo,
  pluginFileUrl,
  pluginPageInfo,
  pluginPageSend,
  pluginPageStorageGet,
} from "../lib/ipcApi";
import { getUiLanguage, t } from "../i18n";
import { localizedTitle } from "../lib/usePluginUi";
import { answerCall, parseFrameMessage, ShellApi, THEME_VARS } from "./protocol";
import styles from "./PluginPage.module.css";

const SHELL_API: ShellApi = {
  storageGet: (key) => pluginPageStorageGet(key),
  send: (message) => pluginPageSend(message),
};

interface PluginFrameProps {
  pluginId: string;
  themeKey: string;
}

export function PluginFrame({ pluginId, themeKey }: PluginFrameProps) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [info, setInfo] = useState<PluginPageInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    pluginPageInfo()
      .then((answer) => {
        if (answer.id === pluginId) setInfo(answer);
        else setFailed(true);
      })
      .catch(() => setFailed(true));
  }, [pluginId]);

  useEffect(() => {
    if (!info || window.top !== window) return;
    document.title = localizedTitle(info.name, info.names ?? {});
    if (!info.icon) return;
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.head.appendChild(Object.assign(document.createElement("link"), { rel: "icon" }));
    const url = `drift-plugin://app/${encodeURIComponent(info.id)}/${encodeURIComponent(info.icon)}`;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext("2d");
      if (!ctx || !accent) return;
      ctx.drawImage(img, 0, 0, 64, 64);
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = accent;
      ctx.fillRect(0, 0, 64, 64);
      try {
        link.href = canvas.toDataURL("image/png");
      } catch {
        link.href = url;
      }
    };
    img.onerror = () => {
      if (!cancelled) link.href = url;
    };
    const frame = requestAnimationFrame(() => {
      img.src = url;
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [info, themeKey]);

  function post(message: unknown) {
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

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => sendInitRef.current());
    return () => window.cancelAnimationFrame(frame);
  }, [themeKey]);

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
