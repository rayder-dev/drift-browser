import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
// `vite build --mode electron` builds the same UI for the Electron shell: the four
// @tauri-apps/api modules the UI uses are swapped for electron/renderer-shim/*,
// and the output goes where the Electron main process serves it from.
const shim = (name: string) => fileURLToPath(new URL(`./electron/renderer-shim/${name}.ts`, import.meta.url));

export default defineConfig(async ({ mode }) => ({
  plugins: [react()],

  resolve:
    mode === "electron"
      ? {
          alias: {
            "@tauri-apps/api/core": shim("core"),
            "@tauri-apps/api/event": shim("event"),
            "@tauri-apps/api/window": shim("window"),
            "@tauri-apps/api/webview": shim("webview"),
          },
        }
      : undefined,

  build: {
    outDir: mode === "electron" ? "dist-electron/ui" : "dist",
    rollupOptions: {
      input: {
        main: "index.html",
        newtab: "newtab.html",
        overlay: "overlay.html",
        history: "history.html",
        bookmarks: "bookmarks.html",
        downloads: "downloads.html",
        plugins: "plugins.html",
        pluginPage: "plugin-page.html",
        adblockStats: "adblock-stats.html",
        screenshot: "screenshot.html",
        permissions: "permissions.html",
        savedArticles: "saved-articles.html",
        settings: "settings.html",
        hidden: "hidden.html",
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
