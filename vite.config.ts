import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const shim = (name: string) => fileURLToPath(new URL(`./electron/renderer-shim/${name}.ts`, import.meta.url));

export default defineConfig({
  plugins: [react()],

  resolve: {
    alias: {
      "@ipc/core": shim("core"),
      "@ipc/event": shim("event"),
      "@ipc/window": shim("window"),
      "@ipc/webview": shim("webview"),
    },
  },

  build: {
    outDir: "dist-electron/ui",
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

  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
});
