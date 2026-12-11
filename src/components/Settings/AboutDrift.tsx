import { useEffect, useState } from "react";
import { Check, CircleAlert, Copy, Download, RefreshCw } from "lucide-react";
import {
  AboutInfo,
  checkForUpdatesNow,
  openLicenses,
  getAboutInfo,
  getUpdateState,
  installUpdateNow,
  UpdateState,
} from "../../lib/ipcApi";
import { listen } from "../../lib/events";
import { t } from "../../i18n";
import logo from "../../assets/drift-logo.png";
import styles from "./AboutDrift.module.css";

function bitness(arch: string): string {
  if (arch === "x64") return t("64-bit");
  if (arch === "ia32") return t("32-bit");
  return arch.toUpperCase();
}

function versionLine(info: AboutInfo): string {
  const build = info.official ? t("official build") : t("developer build");
  return `${t("Version")} ${info.version} (${build}) (${bitness(info.arch)})`;
}

function updateText(state: UpdateState): string {
  switch (state.kind) {
    case "unavailable":
      return t("Updates are not checked in a developer build");
    case "off":
      return t("Automatic updates are off");
    case "idle":
      return t("Drift checks for updates on its own");
    case "checking":
      return t("Checking for updates…");
    case "up-to-date":
      return t("Drift is up to date");
    case "downloading":
      return `${t("Downloading Drift")} ${state.version} (${state.percent}%)`;
    case "ready":
      return `${t("Restart to update Drift to")} ${state.version}`;
    case "error":
      return t("Couldn’t check for updates");
  }
}

function UpdateIcon({ state }: { state: UpdateState }) {
  if (state.kind === "checking" || state.kind === "downloading") return <RefreshCw size={18} className={`${styles.statusIcon} ${styles.spin}`} />;
  if (state.kind === "up-to-date") return <Check size={18} className={`${styles.statusIcon} ${styles.ok}`} />;
  if (state.kind === "ready") return <Download size={18} className={`${styles.statusIcon} ${styles.ok}`} />;
  if (state.kind === "error") return <CircleAlert size={18} className={`${styles.statusIcon} ${styles.warn}`} />;
  return <Check size={18} className={styles.statusIcon} />;
}

export function AboutDrift() {
  const [info, setInfo] = useState<AboutInfo | null>(null);
  const [update, setUpdate] = useState<UpdateState>({ kind: "unavailable" });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void getAboutInfo().then(setInfo, () => setInfo(null));
    void getUpdateState().then(setUpdate, () => {});
    const unlisten = listen<UpdateState>("update-state", (e) => setUpdate(e.payload));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  if (!info) return null;

  const details: [string, string][] = [
    [t("Engine"), `Chromium ${info.chromium}`],
    ["Electron", info.electron],
    ["Node.js", info.node],
    ["V8", info.v8],
    [t("System"), `${info.os} (${info.arch})`],
  ];

  const copy = () => {
    const text = [`${info.name} ${versionLine(info)}`, ...details.map(([k, v]) => `${k}: ${v}`)].join("\n");
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };

  const canCheck = update.kind !== "unavailable" && update.kind !== "checking" && update.kind !== "downloading" && update.kind !== "ready";

  return (
    <div className={styles.stack}>
      <section className={styles.card}>
        <div className={styles.head}>
          <img src={logo} alt="" className={styles.logo} />
          <h3 className={styles.name}>{info.name}</h3>
        </div>
        <div className={styles.row}>
          <UpdateIcon state={update} />
          <div className={styles.rowText}>
            <div className={styles.status}>{updateText(update)}</div>
            <div className={styles.version}>{versionLine(info)}</div>
          </div>
          {update.kind === "ready" ? (
            <button type="button" className={styles.primary} onClick={() => void installUpdateNow()}>
              {t("Restart")}
            </button>
          ) : (
            canCheck && (
              <button type="button" className={styles.secondary} onClick={() => void checkForUpdatesNow()}>
                {t("Check for updates")}
              </button>
            )
          )}
        </div>
      </section>

      <section className={styles.card}>
        <div className={styles.detailsHead}>
          <h3 className={styles.detailsTitle}>{t("What Drift runs on")}</h3>
          <button type="button" className={styles.secondary} onClick={copy}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? t("Copied") : t("Copy")}
          </button>
        </div>
        <dl className={styles.details}>
          {details.map(([k, v]) => (
            <div key={k} className={styles.detail}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={styles.card}>
        <div className={styles.detailsHead}>
          <h3 className={styles.detailsTitle}>{t("Open-source licences")}</h3>
          <button type="button" className={styles.secondary} onClick={() => void openLicenses().catch(() => {})}>
            {t("Show")}
          </button>
        </div>
        <p className={styles.version}>
          {t("Drift is built on Chromium, Electron and other open-source software. The ad-blocking scripts come from uBlock Origin (GPL-3.0), the filter lists from EasyList.")}
        </p>
      </section>
    </div>
  );
}
