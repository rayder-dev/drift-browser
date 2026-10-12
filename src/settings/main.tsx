import "../lib/tauriEventFix";
import React from "react";
import ReactDOM from "react-dom/client";
import { SettingsPage } from "./SettingsPage";
import "./settings.css";
import { initI18n } from "../i18n";
import { Localized } from "../i18n/Localized";

initI18n();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Localized>{() => <SettingsPage />}</Localized>
  </React.StrictMode>,
);
