import React from "react";
import ReactDOM from "react-dom/client";
import { PluginsPage } from "./PluginsPage";
import "./plugins.css";
import { initI18n } from "../i18n";
import { Localized } from "../i18n/Localized";

initI18n();

const isBackgroundHost = new URLSearchParams(window.location.search).has("bg");

if (!isBackgroundHost) {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Localized>{() => <PluginsPage />}</Localized>
    </React.StrictMode>,
  );
}
