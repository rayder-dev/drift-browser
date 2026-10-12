import "../lib/tauriEventFix";
import React from "react";
import ReactDOM from "react-dom/client";
import { PluginsPage } from "./PluginsPage";
import "./plugins.css";
import { initI18n } from "../i18n";
import { Localized } from "../i18n/Localized";

initI18n();

// A plugin's hidden background webview also loads this same
// plugins.html/main.tsx entry (see spawn_plugin_background in
// src-tauri/src/commands/plugins.rs) — its actual JS runtime is the
// initialization_script Rust injects before this even runs (see
// background_bridge.rs), so this document has nothing to render for it.
// Only the user-visible manager tab (no `bg` param) mounts the React UI.
const isBackgroundHost = new URLSearchParams(window.location.search).has("bg");

if (!isBackgroundHost) {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Localized>{() => <PluginsPage />}</Localized>
    </React.StrictMode>,
  );
}
