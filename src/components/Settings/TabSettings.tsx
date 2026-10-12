import { ReactNode, useContext, useEffect, useState } from "react";
import { ChevronDown, FolderOpen, Plus, RefreshCw, Trash2 } from "lucide-react";
import {
  clearBrowsingData,
  ClearDataKind,
  ClearDataRange,
  CustomEngine,
  NEW_TAB_URL,
  makeDefaultBrowser,
  clearPageTextIndex,
  getSyncStatus,
  pickDownloadDir,
  pickSyncFolder,
  Settings,
  SyncReport,
  syncNow,
  TabCloseButton,
  TabShape,
  TrackingPrevention,
  AppLockStatus,
  getAppLockStatus,
  setAppLockPassword,
  SettingsPatch,
  StartupMode,
  BudgetPolicy,
  TabBudgetRule,
} from "../../lib/tauriApi";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import { effectiveMinTabWidth, MIN_TAB_WIDTH } from "../../lib/tabLayout";
import { ThemePicker } from "../ThemeSwitcher/ThemePicker";
import { ProfileBackup } from "./ProfileBackup";
import { RESERVED_ENGINE_KEYWORDS, SEARCH_ENGINES } from "../../lib/searchEngine";
import { CustomColors, ThemeSelection } from "../../lib/theme";
import { SettingsCategoryContext } from "./SettingsCategoryContext";
import { SettingsSlider } from "./SettingsSlider";
import { SettingPreview } from "./SettingPreview";
import styles from "./TabSettings.module.css";
import { TranslationSection } from "./TranslationSection";
import { listen } from "../../lib/events";

import { N_, t, tn } from "../../i18n";

/** One page of the settings sidebar, or nothing.
 *
 * Wrapped around each settings card so the card can say which page it
 * belongs to without being moved next to its neighbours in this file. A
 * card on a page nobody is looking at is not rendered at all rather than
 * hidden with CSS: several of these do real work on mount (reading the
 * user's styles off disk, asking the sync folder how it is getting on), and
 * a wall of cards all doing that at once is what made this page slow to open
 * back when it was a wall.
 */
function Group({ id, children }: { id: string; children: ReactNode }) {
  return useContext(SettingsCategoryContext) === id ? <>{children}</> : null;
}

/** Per-tab CPU/RAM budgets, and the per-site exceptions to them.
 *
 * The two numbers are the whole feature for most people; the rules exist for
 * the two cases a number cannot express on its own — the site whose
 * background tab is the point (a music player), and the site you already
 * know spins for nothing. See src-tauri/src/throttle. */
function TabBudgetSection({
  settings,
  patchSettings,
}: {
  settings: Settings;
  patchSettings: (patch: SettingsPatch) => void;
}) {
  const [host, setHost] = useState("");
  const [policy, setPolicy] = useState<BudgetPolicy>("never");
  const rules = settings.tabBudgetRules;

  function write(next: TabBudgetRule[]) {
    patchSettings({ tabBudgetRules: next });
  }

  function update(index: number, changes: Partial<TabBudgetRule>) {
    write(rules.map((rule, i) => (i === index ? { ...rule, ...changes } : rule)));
  }

  return (
    <div className={styles.section}>
      <span className={styles.sectionTitle}>{t("Tab budgets")}</span>

      <label className={styles.row}>
        <span className={styles.rowLabel}>
          {t("Throttle background tabs over budget")}
          <Hint>
            {t("Slows a background tab's own timers and animation callbacks once it goes over the limits below, one step at a time, and hands them back when it settles or you switch to it. Nothing is reloaded. A tab making sound is never touched unless a rule below says so.")}
          </Hint>
        </span>
        <input
          className={styles.checkbox}
          type="checkbox"
          checked={settings.tabBudgetEnabled}
          onChange={(e) => patchSettings({ tabBudgetEnabled: e.target.checked })}
        />
      </label>

      {settings.tabBudgetEnabled && (
        <>
          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("CPU budget")}
              <Hint>
                {settings.tabCpuBudgetPercent}{t("% of the whole machine, across every core – the same figure the tab preview card shows.")}
              </Hint>
            </span>
            <SettingsSlider
              className={styles.slider}
              min={5}
              max={100}
              step={5}
              value={settings.tabCpuBudgetPercent}
              format={(v) => `${v}%`}
              onCommit={(v) => patchSettings({ tabCpuBudgetPercent: v })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Memory budget")}
              <Hint>
                {settings.tabMemoryBudgetMb}{" "}{t("MB. Skipped for a tab sharing one process with others, where the figure belongs to the group rather than to any one of them.")}
              </Hint>
            </span>
            <SettingsSlider
              className={styles.slider}
              min={100}
              max={4000}
              step={100}
              value={settings.tabMemoryBudgetMb}
              format={(v) => `${v} ${t("MB")}`}
              onCommit={(v) => patchSettings({ tabMemoryBudgetMb: v })}
            />
          </label>

          {rules.map((rule, index) => (
            <div
              key={`${rule.host}-${index}`}
              className={styles.row}
              style={{ alignItems: "flex-start" }}
            >
              <span className={styles.rowLabel}>
                {rule.host}
                <Hint>
                  {rule.policy === "never"
                    ? t("Never throttled, whatever it costs.")
                    : rule.policy === "always"
                      ? t("Throttled as soon as it goes to the background.")
                      : t("Throttled only once it is over budget.")}
                  {rule.throttleWithAudio
                    ? t(" Throttled even while playing sound.")
                    : t(" Left alone while playing sound.")}
                </Hint>
              </span>
              <select
                className={styles.textInput}
                style={{ maxWidth: 130 }}
                value={rule.policy}
                onChange={(e) => update(index, { policy: e.target.value as BudgetPolicy })}
              >
                <option value="auto">{t("Over budget")}</option>
                <option value="never">{t("Never")}</option>
                <option value="always">{t("Always")}</option>
              </select>
              <label className={styles.rowLabel} style={{ flex: "none", fontSize: 12 }}>
                <input
                  className={styles.checkbox}
                  type="checkbox"
                  checked={rule.throttleWithAudio}
                  onChange={(e) => update(index, { throttleWithAudio: e.target.checked })}
                />{" "}
                {t("even with audio")}
              </label>
              <button
                type="button"
                className={styles.smallButton}
                onClick={() => write(rules.filter((_, i) => i !== index))}
              >
                <Trash2 size={13} strokeWidth={2.25} />
              </button>
            </div>
          ))}

          <label className={styles.row} style={{ alignItems: "flex-start" }}>
            <span className={styles.rowLabel}>
              {t("Site")}
              <Hint>
                {t("A hostname, or paste any address from the site. Applies to that host and its subdomains; where two rules both match, the one naming more of the host wins.")}
              </Hint>
            </span>
            <input
              className={styles.textInput}
              type="text"
              spellCheck={false}
              placeholder="youtube.com"
              value={host}
              onChange={(e) => setHost(e.target.value)}
            />
            <select
              className={styles.textInput}
              style={{ maxWidth: 130 }}
              value={policy}
              onChange={(e) => setPolicy(e.target.value as BudgetPolicy)}
            >
              <option value="auto">{t("Over budget")}</option>
              <option value="never">{t("Never")}</option>
              <option value="always">{t("Always")}</option>
            </select>
            <button
              type="button"
              className={styles.smallButton}
              disabled={!host.trim()}
              onClick={() => {
                // Replacing rather than appending when the same host is
                // added twice: two rules for one host would both match, and
                // the one that lost would sit in the list looking like it
                // was in effect.
                write([
                  ...rules.filter((rule) => rule.host !== host.trim().toLowerCase()),
                  {
                    host: host.trim(),
                    policy,
                    cpuPercent: null,
                    memoryMb: null,
                    throttleWithAudio: false,
                  },
                ]);
                setHost("");
              }}
            >
              <Plus size={13} strokeWidth={2.25} />
              {t("Add")}
            </button>
          </label>
        </>
      )}
    </div>
  );
}

/** Storing the text of visited pages, which is a bigger ask than storing
 * their addresses — so it gets its own row, its own explanation, and a way to
 * throw away what has already been captured. */
/** The privacy signals, link cleaning, tracking prevention, the approximate
 * location, the warnings, and automatic deletion of old history. One block of
 * rows, each a single setting — see src-tauri/src/privacy.rs for what the
 * browser does with them. */
function PrivacyProtectionsSection({
  settings,
  patchSettings,
}: {
  settings: Settings;
  patchSettings: (patch: SettingsPatch) => void;
}) {
  const toggle = (
    label: string,
    hint: string,
    checked: boolean,
    key: keyof SettingsPatch,
  ) => (
    <label className={styles.row}>
      <span className={styles.rowLabel}>
        {label}
        <Hint>{hint}</Hint>
      </span>
      <input
        className={styles.checkbox}
        type="checkbox"
        checked={checked}
        onChange={(e) => patchSettings({ [key]: e.target.checked })}
      />
    </label>
  );

  return (
    <>
      {toggle(
        t("Tell sites not to sell my data"),
        t("Sends the Global Privacy Control signal with every request. Where the law recognises it (California, Colorado and others) a site has to honour it. It changes nothing on the page itself."),
        settings.sendGpc,
        "sendGpc",
      )}
      {toggle(
        t("Send Do Not Track"),
        t("The older Do Not Track signal. Hardly any site reads it any more, and it makes this browser a little easier to recognise, so it stays off unless you want it."),
        settings.sendDnt,
        "sendDnt",
      )}
      {toggle(
        t("Remove tracking marks from links"),
        t("Cuts utm_*, fbclid, gclid and similar marks from an address before the page opens. They only tell the site where you came from; nothing on the page needs them."),
        settings.stripTrackingParams,
        "stripTrackingParams",
      )}

      <label className={styles.row}>
        <span className={styles.rowLabel}>
          {t("Tracking prevention")}
          <Hint>
            {t("How hard the browser engine works to stop known trackers from using storage and, at the strict level, from loading at all. Strict can break sites that mix in third-party content.")}
          </Hint>
        </span>
        <select
          className={styles.select}
          value={settings.trackingPrevention}
          onChange={(e) => patchSettings({ trackingPrevention: e.target.value as TrackingPrevention })}
        >
          <option value="off">{t("Off")}</option>
          <option value="basic">{t("Basic")}</option>
          <option value="balanced">{t("Balanced")}</option>
          <option value="strict">{t("Strict")}</option>
        </select>
      </label>

      {toggle(
        t("Approximate location"),
        t("When you let a site know where you are, it gets a position rounded to about a city instead of your exact spot. Takes effect on tabs opened afterwards."),
        settings.approximateLocation,
        "approximateLocation",
      )}
      {toggle(
        t("Warn about passwords on insecure pages"),
        t("Shows a banner when a password field on a plain http page is used, because anything typed there can be read on the way."),
        settings.warnInsecureForms,
        "warnInsecureForms",
      )}
      {toggle(
        t("Warn about look-alike addresses"),
        t("Holds back an address whose name mixes letters of different alphabets (a Cyrillic а among Latin letters) and explains why – the way fake bank and service sites are made."),
        settings.warnLookalikeDomains,
        "warnLookalikeDomains",
      )}
      {toggle(
        t("Mark risky downloads"),
        t("Programs, files with a double extension (invoice.pdf.exe) and files fetched over plain http are marked in the downloads list."),
        settings.warnRiskyDownloads,
        "warnRiskyDownloads",
      )}

      <label className={styles.row}>
        <span className={styles.rowLabel}>
          {t("Delete old history")}
          <Hint>
            {t("Checked at launch and every few hours. The page text kept for searching history goes with it.")}
          </Hint>
        </span>
        <select
          className={styles.select}
          value={settings.historyRetentionDays}
          onChange={(e) => patchSettings({ historyRetentionDays: Number(e.target.value) })}
        >
          <option value={0}>{t("Never")}</option>
          <option value={7}>{t("After 1 week")}</option>
          <option value={30}>{t("After 1 month")}</option>
          <option value={90}>{t("After 3 months")}</option>
          <option value={365}>{t("After 1 year")}</option>
        </select>
      </label>
    </>
  );
}

/** The password asked for when the browser starts. Set, changed and removed
 * here; asked for by the lock screen (src/lock/LockGate.tsx) before anything
 * else loads. */
function AppLockSection() {
  const [status, setStatus] = useState<AppLockStatus | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getAppLockStatus().then(setStatus).catch(() => {});
    const unlisten = listen<AppLockStatus>("app-lock-changed", (event) => setStatus(event.payload));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const enabled = status?.enabled ?? false;

  async function save(remove: boolean) {
    if (!remove && next.length === 0) return;
    if (!remove && next !== repeat) {
      setMessage(t("The passwords don't match."));
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await setAppLockPassword(enabled ? current : null, remove ? null : next);
      setCurrent("");
      setNext("");
      setRepeat("");
      setMessage(remove ? t("Password removed.") : t("Password saved."));
    } catch {
      setMessage(t("That isn't the current password."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className={styles.row} style={{ alignItems: "flex-start" }}>
        <span className={styles.rowLabel}>
          {t("Password on launch")}
          <Hint>
            {t("Asks for a password before the browser shows anything – no tabs open and no session is restored until it is typed. It keeps the window closed to someone sitting down at your computer; it does not encrypt your profile files, so it is no defence against someone who can read your disk.")}
          </Hint>
        </span>
        <span style={{ opacity: 0.75, fontSize: 12 }}>{enabled ? t("On") : t("Off")}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "0 0 8px" }}>
        {enabled && (
          <input
            className={styles.textInput}
            type="password"
            autoComplete="off"
            placeholder={t("Current password")}
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        )}
        <input
          className={styles.textInput}
          type="password"
          autoComplete="new-password"
          placeholder={enabled ? t("New password") : t("Password")}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
        <input
          className={styles.textInput}
          type="password"
          autoComplete="new-password"
          placeholder={t("Repeat password")}
          value={repeat}
          onChange={(e) => setRepeat(e.target.value)}
        />
        <div className={styles.buttonPair}>
          <button
            type="button"
            className={styles.smallButton}
            disabled={busy || next.length === 0 || (enabled && current.length === 0)}
            onClick={() => void save(false)}
          >
            {enabled ? t("Change password") : t("Set password")}
          </button>
          {enabled && (
            <button
              type="button"
              className={styles.smallButton}
              disabled={busy || current.length === 0}
              onClick={() => void save(true)}
            >
              {t("Remove password")}
            </button>
          )}
        </div>
        {message && <span style={{ fontSize: 12, opacity: 0.8 }}>{message}</span>}
      </div>
    </>
  );
}

function PageTextIndexSection({
  settings,
  patchSettings,
}: {
  settings: Settings;
  patchSettings: (patch: SettingsPatch) => void;
}) {
  const [cleared, setCleared] = useState(false);

  return (
    <>
      <label className={styles.row}>
        <span className={styles.rowLabel}>
          {t("Search history by page content")}
          <Hint>
            {t("Keeps the opening few thousand characters of each page you visit, so History can find a page by something it said rather than only by its title. This stores the text of pages, not just their addresses – never for incognito tabs, and cleared whenever you clear history.")}
          </Hint>
        </span>
        <input
          className={styles.checkbox}
          type="checkbox"
          checked={settings.indexPageText}
          onChange={(e) => {
            patchSettings({ indexPageText: e.target.checked });
            setCleared(false);
          }}
        />
      </label>

      {/* Offered whatever the toggle says: someone turning it *off* is the
          person most likely to want what was already captured gone. */}
      <div className={styles.row} style={{ alignItems: "flex-start" }}>
        <span className={styles.rowLabel}>
          {t("Stored page text")}
          <Hint>
            {t("Clears the saved page text without touching your history.")}
          </Hint>
        </span>
        <button
          type="button"
          className={styles.smallButton}
          onClick={() => {
            void clearPageTextIndex().then(() => setCleared(true));
          }}
        >
          <Trash2 size={13} strokeWidth={2.25} />
          {cleared ? t("Cleared") : t("Clear")}
        </button>
      </div>
    </>
  );
}



/** How long ago, in the coarsest unit that is still honest. */
function timeAgo(at: number): string {
  if (!at) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + (minutes === 1 ? " minute ago" : " minutes ago");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + (hours === 1 ? " hour ago" : " hours ago");
  const days = Math.round(hours / 24);
  return days + (days === 1 ? " day ago" : " days ago");
}

/** What a finished sync actually did, in a sentence.
 *
 * "Synced" on its own is not worth showing. The question a person has after
 * pressing the button is whether the other machine was found at all, and a
 * report of no peers answers it. `unreadable` is called out separately
 * because its usual cause is a passphrase that does not match, which
 * otherwise looks exactly like a device that has never synced. */
function describeReport(report: SyncReport): string {
  const parts: string[] = [
    report.peers === 0
      ? t("No other device has synced into this folder yet")
      : report.peers + (report.peers === 1 ? " other device" : " other devices"),
  ];
  const changes: string[] = [];
  if (report.bookmarksAdded) changes.push("+" + report.bookmarksAdded + " bookmarks");
  if (report.bookmarksRemoved) changes.push("-" + report.bookmarksRemoved + " bookmarks");
  if (report.foldersAdded) changes.push("+" + report.foldersAdded + " folders");
  if (report.historyAdded) changes.push("+" + report.historyAdded + " visits");
  if (changes.length) parts.push(changes.join(", "));
  else if (report.peers > 0) parts.push("already up to date");
  if (report.unreadable) {
    parts.push(
      report.unreadable +
        (report.unreadable === 1 ? " file" : " files") +
        " could not be read – check every device uses the same passphrase",
    );
  }
  return parts.join(" · ");
}

/** Bookmarks, folders and history across several machines — see
 * src-tauri/src/sync.
 *
 * Its own component because it is the only part of this page that *runs*
 * something and reports back, so it holds state (in flight, last outcome)
 * that no other setting here needs. */
function SyncSection({
  settings,
  patchSettings,
}: {
  settings: Settings;
  patchSettings: (patch: SettingsPatch) => void;
}) {
  const [running, setRunning] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState(0);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  // Read once on mount: the last sync may have happened in a previous run of
  // the app, or on the interval while this page was closed. And listened for
  // afterwards, because it also happens on the interval while this page is
  // *open* — the backend announces every run (see `sync-finished` in
  // sync/mod.rs), and without this the line went on naming the last sync the
  // user had started by hand.
  useEffect(() => {
    getSyncStatus()
      .then((status) => setLastSyncAt(status.lastSyncAt))
      .catch(() => {});
    const unlisten = listen<SyncReport>("sync-finished", (event) => {
      setLastSyncAt(event.payload.at);
      setOutcome(describeReport(event.payload));
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  function run() {
    setRunning(true);
    setFailure(null);
    syncNow()
      .then((report) => {
        setOutcome(describeReport(report));
        setLastSyncAt(report.at);
      })
      .catch((error: unknown) => setFailure(String(error)))
      .finally(() => setRunning(false));
  }

  return (
    <div className={styles.section}>
      <span className={styles.sectionTitle}>{t("Sync")}</span>

      <div className={styles.row} style={{ alignItems: "flex-start" }}>
        <span className={styles.rowLabel}>
          {t("Sync through this folder")}
          <Hint>
            {settings.syncFolder || t("No folder chosen yet.")}{" "}{t("Point every machine at the same folder – one a cloud client already keeps in step works well. Each device only ever writes its own file there, so two machines syncing at once cannot overwrite each other.")}
          </Hint>
        </span>
        <div className={styles.buttonPair}>
          <button
            type="button"
            className={styles.smallButton}
            onClick={() => void pickSyncFolder()}
          >
            <FolderOpen size={13} strokeWidth={2.25} />
            {settings.syncFolder ? t("Change") : t("Choose")}
          </button>
          {settings.syncFolder && (
            <button
              type="button"
              className={styles.smallButton}
              onClick={() => patchSettings({ syncFolder: "", syncEnabled: false })}
            >
              {t("Reset")}
            </button>
          )}
        </div>
      </div>

      <label className={styles.row}>
        <span className={styles.rowLabel}>
          {t("Sync bookmarks and history")}
          <Hint>
            {t("Merged record by record rather than overwritten, so edits made on two machines while both were offline both survive, and a bookmark deleted on one stays deleted everywhere. Settings, cookies and open tabs are not carried.")}
          </Hint>
        </span>
        <input
          className={styles.checkbox}
          type="checkbox"
          disabled={!settings.syncFolder}
          checked={settings.syncEnabled}
          onChange={(e) => patchSettings({ syncEnabled: e.target.checked })}
        />
      </label>

      {settings.syncEnabled && (
        <>
          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Sync every")}
              <Hint>
                {tn(settings.syncIntervalMinutes, "{n} minute", "{n} minutes")}{t(". Not on every change: the folder is usually being uploaded somewhere, and a sync a few minutes later carries exactly the same result.")}
              </Hint>
            </span>
            <SettingsSlider
              className={styles.slider}
              min={1}
              max={120}
              step={1}
              value={settings.syncIntervalMinutes}
              format={(v) => tn(v, "{n} minute", "{n} minutes")}
              onCommit={(v) => patchSettings({ syncIntervalMinutes: v })}
            />
          </label>

          <label className={styles.row} style={{ alignItems: "flex-start" }}>
            <span className={styles.rowLabel}>
              {t("Encrypt with a passphrase")}
              <Hint>
                {t("Left empty, the files are plain JSON – fine on a share between your own machines, not on a public cloud drive. Set, every device has to be given the same passphrase; one that does not match shows up below as a file that could not be read.")}
                {" "}
                {t("Bookmarks behind a hidden-bookmarks password are synced only when a passphrase is set.")}
              </Hint>
            </span>
            <input
              className={styles.textInput}
              type="password"
              placeholder={t("Optional")}
              value={settings.syncPassphrase}
              onChange={(e) => patchSettings({ syncPassphrase: e.target.value })}
            />
          </label>

          <div className={styles.row} style={{ alignItems: "flex-start" }}>
            <span className={styles.rowLabel}>
              {t("Last synced")}{" "}{timeAgo(lastSyncAt)}
              {(outcome || failure) && <Hint>{failure ?? outcome}</Hint>}
            </span>
            <button
              type="button"
              className={styles.smallButton}
              disabled={running}
              onClick={run}
            >
              <RefreshCw size={13} strokeWidth={2.25} />
              {running ? t("Syncing…") : t("Sync now")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Collapsible description for a setting.
 *
 * These used to be printed under every label, which made the settings page a
 * wall of prose and left cards wildly different heights — one six-line
 * paragraph was worth five other settings. The text is worth keeping, so it
 * moves behind a chevron next to the label: closed by default, one click to
 * read it.
 *
 * The chevron lives inside the row's `<label>`, so a plain click on it would
 * also toggle the setting it belongs to — `preventDefault` is what stops the
 * label from forwarding the activation to its control. */
function Hint({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={styles.hintToggle}
        aria-expanded={open}
        aria-label={open ? t("Hide details") : t("Show details")}
        title={open ? t("Hide details") : t("Show details")}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
      >
        <ChevronDown
          size={12}
          strokeWidth={2.5}
          className={open ? `${styles.hintChevron} ${styles.hintChevronOpen}` : styles.hintChevron}
        />
      </button>
      {open && <div className={styles.rowHint}>{children}</div>}
    </>
  );
}

/** One-per-line hostname list editor, backing the three allowlist/whitelist
 * settings below (referrer protection, HTTPS-only, clear-on-exit). Parses
 * on blur rather than every keystroke so typing "example.co" doesn't get
 * treated as a complete (wrong) entry mid-word. */
function HostListField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string[];
  onChange: (hosts: string[]) => void;
}) {
  const joined = value.join("\n");
  const [text, setText] = useState(joined);
  useResetOnChange(joined, () => setText(joined));

  function commit() {
    const hosts = text
      .split(/[\n,]/)
      .map((h) => h.trim())
      .filter(Boolean);
    onChange(hosts);
  }

  return (
    <div className={styles.row} style={{ alignItems: "flex-start" }}>
      <span className={styles.rowLabel}>
        {label}
        <Hint>{hint}</Hint>
      </span>
      <textarea
        className={styles.textInput}
        style={{ minHeight: 52, resize: "vertical", fontFamily: "inherit", padding: "6px 10px" }}
        placeholder="example.com"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
      />
    </div>
  );
}

/** One-per-line list editor for plain text lines (startup pages). Same
 * commit-on-blur reasoning as HostListField. */
function LineListField({
  label,
  hint,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  placeholder: string;
  value: string[];
  onChange: (lines: string[]) => void;
}) {
  const joined = value.join("\n");
  const [text, setText] = useState(joined);
  useResetOnChange(joined, () => setText(joined));

  return (
    <div className={styles.row} style={{ alignItems: "flex-start" }}>
      <span className={styles.rowLabel}>
        {label}
        <Hint>{hint}</Hint>
      </span>
      <textarea
        className={styles.textInput}
        style={{ minHeight: 52, resize: "vertical", fontFamily: "inherit", padding: "6px 10px" }}
        placeholder={placeholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() =>
          onChange(
            text
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean),
          )
        }
      />
    </div>
  );
}

/** Add/remove editor for per-site user agents (`Settings.siteUserAgents`).
 *
 * The setting has been honoured by the backend all along — a header rewrite
 * in `adblock::webview_filter`, scoped to the named host and its
 * subdomains — but there was nowhere to set it: the only way in was to
 * close the browser and hand-edit `settings.json`, which is not a feature,
 * it is a file format. This is the missing half.
 *
 * Hosts are normalised by `Settings::apply_patch` on the way in (lowercased,
 * reduced to a bare host if a whole URL was pasted), so the row shown after
 * the round-trip may not read exactly as it was typed. The duplicate check
 * here only lowercases — it is a hint, not the rule, and the rule lives in
 * one place. */
function SiteUserAgentEditor({
  agents,
  onChange,
}: {
  agents: Record<string, string>;
  onChange: (agents: Record<string, string>) => void;
}) {
  const [host, setHost] = useState("");
  const [ua, setUa] = useState("");

  const entries = Object.entries(agents);
  const trimmedHost = host.trim().toLowerCase();
  const duplicate = entries.some(([h]) => h.toLowerCase() === trimmedHost);
  const canAdd = Boolean(trimmedHost) && Boolean(ua.trim()) && !duplicate;

  // Same rule as `EngineEditor`: a form that will not accept something has
  // to say why rather than presenting a greyed-out button and no reason.
  const problem =
    !host.trim() && !ua.trim()
      ? null
      : !host.trim()
        ? t("Name the site this applies to – a hostname like example.com.")
        : duplicate
          ? t("You already have a user agent for \"{0}\".", { 0: trimmedHost })
          : !ua.trim()
            ? t("Paste the user-agent string to send to that site.")
            : null;

  function add() {
    if (!canAdd) return;
    onChange({ ...agents, [trimmedHost]: ua.trim() });
    setHost("");
    setUa("");
  }

  function remove(key: string) {
    const next = { ...agents };
    delete next[key];
    onChange(next);
  }

  return (
    <div className={styles.row} style={{ alignItems: "flex-start", flexDirection: "column", gap: 8 }}>
      <span className={styles.rowLabel}>
        {t("Per-site user agent")}
        <Hint>
          {t("Sends a different")}{" "}<code>{t("User-Agent")}</code>{" "}{t("header to one site and its subdomains – the escape hatch for a site that refuses to work in anything it does not recognise. Everywhere else is untouched. Takes effect on the next request.")}
        </Hint>
      </span>

      {entries.length > 0 && (
        <div className={styles.engineList}>
          {entries.map(([entryHost, entryUa]) => (
            <div className={styles.engineRow} key={entryHost}>
              <span className={styles.engineKeyword}>{entryHost}</span>
              <span className={styles.engineLabel} title={entryUa}>
                {entryUa}
              </span>
              <button
                type="button"
                className={styles.engineRemove}
                title={t("Remove {0}", { 0: entryHost })}
                onClick={() => remove(entryHost)}
              >
                <Trash2 size={13} strokeWidth={2.25} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className={styles.engineForm}>
        <input
          className={styles.textInput}
          style={{ maxWidth: 160 }}
          placeholder="example.com"
          value={host}
          onChange={(e) => setHost(e.target.value)}
        />
        <input
          className={styles.textInput}
          placeholder={t("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 …")}
          value={ua}
          onChange={(e) => setUa(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") add();
          }}
        />
        <button type="button" className={styles.smallButton} disabled={!canAdd} onClick={add}>
          <Plus size={13} strokeWidth={2.5} />
          {t("Add")}
        </button>
      </div>

      {problem && <span className={styles.rowHint}>{problem}</span>}
    </div>
  );
}

/** Add/remove editor for keyword search engines. The keyword is what makes
 * one usable (`w rust` → Wikipedia), so it's the first field and the one
 * validated before the row can be added. */
function EngineEditor({
  engines,
  onChange,
}: {
  engines: CustomEngine[];
  onChange: (engines: CustomEngine[]) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const [label, setLabel] = useState("");
  const [template, setTemplate] = useState("");

  const keywordOk = /^\S+$/.test(keyword.trim());
  const templateOk = template.includes("%s");
  const duplicate = engines.some((e) => e.keyword === keyword.trim().toLowerCase());
  // A keyword that is also a built-in engine's id does not sit next to that
  // engine, it hides it: `buildSearchUrl` resolves an id against the custom
  // list first, so an engine keyworded "google" quietly became what the
  // "Google" entry in the default-engine dropdown searched. Refused here and
  // again in `normalize_engines` (src-tauri/src/settings/storage.rs).
  const reserved =
    RESERVED_ENGINE_KEYWORDS.includes(keyword.trim().toLowerCase()) && keywordOk;
  const canAdd = keywordOk && templateOk && !duplicate && !reserved;

  // Why the button is refusing, in the order the fields are filled in.
  //
  // It used to just sit there greyed out: the rule it enforces (the address
  // needs a %s) is written in the hint above, which is collapsed by default,
  // so from the outside a correctly-refusing button and a broken one look
  // exactly the same. Anything a form will not accept, it has to say.
  const problem =
    !keyword.trim() && !template.trim()
      ? null // untouched form: nothing to complain about yet
      : !keyword.trim()
        ? t("Give it a keyword – the word you type before the query.")
        : !keywordOk
          ? t("A keyword is one word, with no spaces – it is matched against the first word you type.")
          : reserved
            ? t("\"{0}\" is one of the built-in engines – pick another word, or this would replace it everywhere.", { 0: keyword.trim().toLowerCase() })
            : duplicate
            ? t("You already have an engine for \"{0}\".", { 0: keyword.trim().toLowerCase() })
            : !template.trim()
              ? t("Paste the search address, with %s where the query goes.")
              : !templateOk
                ? t("The address needs %s where the query goes. Search the site once, copy the address of the results page, and replace what you searched for with %s.")
                : null;

  // A pasted results-page address, with the query still in it — the common
  // shape of "I copied this out of the address bar". Offering the edit is
  // better than describing it: the person already has the right URL, only
  // one value in it has to become a placeholder.
  const suggestion = (() => {
    if (templateOk || !template.trim()) return null;
    let url: URL;
    try {
      url = new URL(template.trim());
    } catch {
      return null; // not a whole address (yet) — nothing to point at
    }
    // The last non-empty parameter: on a search URL that is nearly always
    // the query itself, and the earlier ones are language or source tags.
    const entries = Array.from(url.searchParams.entries()).filter(([, value]) => value.trim());
    const last = entries[entries.length - 1];
    if (!last) return null;
    url.searchParams.set(last[0], "%s");
    // `%s` must survive as those two characters; URLSearchParams escapes the
    // percent sign on the way out, which would leave the engine looking
    // right and never matching.
    return { param: last[0], url: url.toString().replace(/%25s/g, "%s") };
  })();

  function add() {
    if (!canAdd) return;
    onChange([
      ...engines,
      { keyword: keyword.trim().toLowerCase(), label: label.trim(), urlTemplate: template.trim() },
    ]);
    setKeyword("");
    setLabel("");
    setTemplate("");
  }

  return (
    <div className={styles.row} style={{ alignItems: "flex-start", flexDirection: "column", gap: 8 }}>
      <span className={styles.rowLabel}>
        {t("Keyword engines")}
        <Hint>
          <code>{t("w rust")}</code>{" "}{t("searches that engine instead of the default one. The address must contain %s.")}
        </Hint>
      </span>

      {engines.length > 0 && (
        <div className={styles.engineList}>
          {engines.map((engine) => (
            <div className={styles.engineRow} key={engine.keyword}>
              <span className={styles.engineKeyword}>{engine.keyword}</span>
              <span className={styles.engineLabel}>{engine.label || engine.urlTemplate}</span>
              <button
                type="button"
                className={styles.engineRemove}
                title={t("Remove {0}", { 0: engine.keyword })}
                onClick={() => onChange(engines.filter((e) => e.keyword !== engine.keyword))}
              >
                <Trash2 size={13} strokeWidth={2.25} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className={styles.engineForm}>
        <input
          className={styles.textInput}
          style={{ maxWidth: 90 }}
          placeholder="w"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
        <input
          className={styles.textInput}
          style={{ maxWidth: 130 }}
          placeholder={t("Wikipedia")}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <input
          className={styles.textInput}
          placeholder="https://en.wikipedia.org/w/index.php?search=%s"
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          onKeyDown={(e) => {
            // Enter finishes the row, the way it finishes any other form.
            if (e.key === "Enter") add();
          }}
        />
        <button type="button" className={styles.smallButton} disabled={!canAdd} onClick={add}>
          <Plus size={13} strokeWidth={2.5} />
          {t("Add")}
        </button>
      </div>

      {problem && <span className={styles.rowHint}>{problem}</span>}

      {suggestion && (
        <button
          type="button"
          className={styles.smallButton}
          onClick={() => setTemplate(suggestion.url)}
        >
          {t("Use %s for “")}{suggestion.param}”
        </button>
      )}
    </div>
  );
}

const CLEAR_KINDS: { id: ClearDataKind; label: string }[] = [
  { id: "history", label: N_("Browsing history") },
  { id: "downloads", label: N_("Download list") },
  { id: "cookies", label: N_("Cookies and site storage") },
  { id: "cache", label: N_("Cached files") },
  { id: "site-data", label: N_("All other site data") },
];

/** "Clear now", as opposed to the clear-on-exit sweep above it. Deliberately
 * a two-step (pick, then press) with an explicit result line — this deletes
 * things and can't be undone. */
function ClearDataBlock() {
  const [kinds, setKinds] = useState<Set<ClearDataKind>>(new Set(["history", "cache"]));
  const [range, setRange] = useState<ClearDataRange>("all");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  function toggle(kind: ClearDataKind) {
    setKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  }

  async function run() {
    if (kinds.size === 0 || busy) return;
    setBusy(true);
    setDone(null);
    try {
      await clearBrowsingData([...kinds], range);
      setDone(t("Cleared"));
      setTimeout(() => setDone(null), 4000);
    } catch (e) {
      setDone(t("Could not clear: {0}", { 0: e }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {CLEAR_KINDS.map((kind) => (
        <label className={styles.row} key={kind.id}>
          <span className={styles.rowLabel}>{t(kind.label)}</span>
          <input
            className={styles.checkbox}
            type="checkbox"
            checked={kinds.has(kind.id)}
            onChange={() => toggle(kind.id)}
          />
        </label>
      ))}
      <label className={styles.row}>
        <span className={styles.rowLabel}>{t("Time range")}</span>
        <select
          className={styles.select}
          value={range}
          onChange={(e) => setRange(e.target.value as ClearDataRange)}
        >
          <option value="hour">{t("Last hour")}</option>
          <option value="day">{t("Last 24 hours")}</option>
          <option value="week">{t("Last 7 days")}</option>
          <option value="month">{t("Last 4 weeks")}</option>
          <option value="all">{t("Everything")}</option>
        </select>
      </label>
      <div className={styles.row}>
        <span className={styles.rowHint} style={{ margin: 0 }}>
          {done ?? t("Downloaded files themselves are never deleted – only the list.")}
        </span>
        <button
          type="button"
          className={styles.dangerButton}
          disabled={kinds.size === 0 || busy}
          onClick={() => void run()}
        >
          {busy ? t("Clearing…") : t("Clear now")}
        </button>
      </div>
    </>
  );
}

interface TabSettingsProps {
  settings: Settings;
  patchSettings: (patch: SettingsPatch) => void;
  /** Theme selection (and, for Custom, its two colors), owned by the page
   * (see SettingsPage.tsx) — none of this is part of `Settings`, it lives in
   * per-profile localStorage. */
  theme?: {
    selection: ThemeSelection;
    setSelection: (next: ThemeSelection) => void;
    customColors: CustomColors;
    setCustomColors: (next: Partial<CustomColors>) => void;
    ownColors?: CustomColors;
  };
}

// Settings and the patch function are passed in rather than read from
// TabSystemContext: this renders inside the `browser://settings` page
// (src/settings/SettingsPage.tsx), a separate webview document with no
// access to the main window's context.
export function TabSettings({ settings, patchSettings, theme }: TabSettingsProps) {
  return (
    <>
      <Group id="startup">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Startup & Homepage")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("On launch, open")}
              <Hint>
                {t("\"Last session\" offers to reopen your last tabs – nothing reopens unless you accept.")}
              </Hint>
            </span>
            <select
              className={styles.select}
              value={settings.startupMode}
              onChange={(e) => patchSettings({ startupMode: e.target.value as StartupMode })}
            >
              <option value="new-tab">{t("New Tab page")}</option>
              <option value="homepage">{t("Homepage")}</option>
              <option value="pages">{t("Specific pages")}</option>
              <option value="restore-session">{t("Last session")}</option>
            </select>
          </label>

          {settings.startupMode === "pages" && (
            <LineListField
              label={t("Pages to open")}
              hint={t("One address per line – each opens in its own tab, in this order.")}
              placeholder="example.com"
              value={settings.startupPages}
              onChange={(startupPages) => patchSettings({ startupPages })}
            />
          )}

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Homepage")}</span>
            <input
              className={styles.textInput}
              type="text"
              placeholder={NEW_TAB_URL}
              value={settings.homepage === NEW_TAB_URL ? "" : settings.homepage}
              onChange={(e) => patchSettings({ homepage: e.target.value || NEW_TAB_URL })}
            />
          </label>

          <label
            className={styles.row}
            style={settings.startupMode === "restore-session" ? undefined : { opacity: 0.5 }}
          >
            <span className={styles.rowLabel}>
              {t("Restore the last session without asking")}
              <Hint>
                {t("Skips the prompt entirely – only applies while \"On launch\" is set to Last session.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              disabled={settings.startupMode !== "restore-session"}
              checked={settings.restoreSessionWithoutAsking}
              onChange={(e) => patchSettings({ restoreSessionWithoutAsking: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Reopen the window where it was")}
              <Hint>
                {t("Same size and position as when you last closed it.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.restoreWindowGeometry}
              onChange={(e) => patchSettings({ restoreWindowGeometry: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Warn before closing several tabs at once")}
              <Hint>
                {t("Asks for confirmation when closing a window holding more than one tab.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.warnClosingMultipleTabs}
              onChange={(e) => patchSettings({ warnClosingMultipleTabs: e.target.checked })}
            />
          </label>

          <div className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Default browser")}
              <Hint>
                {t("Registers Drift with Windows and opens the Default apps page – Windows only lets you make the choice there yourself.")}
              </Hint>
            </span>
            <button
              type="button"
              className={styles.smallButton}
              onClick={() => void makeDefaultBrowser()}
            >
              {t("Make default")}
            </button>
          </div>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Suggest your usual tabs on launch")}
              <Hint>
                {t("Offers the sites you usually open around this time of day. Once a day at most; nothing leaves this device.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.habitSuggestionsEnabled}
              onChange={(e) => patchSettings({ habitSuggestionsEnabled: e.target.checked })}
            />
          </label>
        </div>
      </Group>

      <Group id="search">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Search")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Default search engine")}</span>
            <select
              className={styles.select}
              value={settings.searchEngine}
              onChange={(e) => patchSettings({ searchEngine: e.target.value })}
            >
              {SEARCH_ENGINES.map((engine) => (
                <option key={engine.id} value={engine.id}>
                  {engine.label}
                </option>
              ))}
              {/* A keyword engine can also be the default one, so it doesn't
                  have to be retyped as a "custom" template as well. */}
              {settings.customEngines.map((engine) => (
                <option key={engine.keyword} value={engine.keyword}>
                  {engine.label || engine.keyword}
                </option>
              ))}
              <option value="custom">{t("Custom…")}</option>
            </select>
          </label>

          {settings.searchEngine === "custom" && (
            <label className={styles.row}>
              <span className={styles.rowLabel}>
                {t("Custom search URL")}
                <Hint>
                  {t("Must contain %s, replaced with your search terms.")}
                </Hint>
              </span>
              <input
                className={styles.textInput}
                type="text"
                placeholder="https://example.com/search?q=%s"
                value={settings.customSearchUrl}
                onChange={(e) => patchSettings({ customSearchUrl: e.target.value })}
              />
            </label>
          )}

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Show the full address")}
              <Hint>
                {t("Instead of emphasising the domain and dimming the rest.")}
              </Hint>
            </span>
            <SettingPreview kind="showFullUrl" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.showFullUrl}
              onChange={(e) => patchSettings({ showFullUrl: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Select the whole address on click")}
              <Hint>
                {t("Off lets you click into the middle of the address to edit it.")}
              </Hint>
            </span>
            <SettingPreview kind="selectUrlOnClick" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.selectUrlOnClick}
              onChange={(e) => patchSettings({ selectUrlOnClick: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Engine for incognito tabs")}
              <Hint>
                {t("Leave as \"Same as above\" to use the default engine everywhere.")}
              </Hint>
            </span>
            <select
              className={styles.select}
              value={settings.incognitoSearchEngine}
              onChange={(e) => patchSettings({ incognitoSearchEngine: e.target.value })}
            >
              <option value="">{t("Same as above")}</option>
              {SEARCH_ENGINES.map((engine) => (
                <option key={engine.id} value={engine.id}>
                  {engine.label}
                </option>
              ))}
              {settings.customEngines.map((engine) => (
                <option key={engine.keyword} value={engine.keyword}>
                  {engine.label || engine.keyword}
                </option>
              ))}
            </select>
          </label>

          <EngineEditor
            engines={settings.customEngines}
            onChange={(customEngines) => patchSettings({ customEngines })}
          />
        </div>
      </Group>

      <Group id="appearance">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Appearance")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Interface language")}</span>
            <select
              className={styles.select}
              value={settings.uiLanguage}
              onChange={(e) => patchSettings({ uiLanguage: e.target.value })}
            >
              <option value="auto">{t("Same as Windows")}</option>
              {/* Each language named in itself, so it can be found from any other. */}
              <option value="en">English</option>
              <option value="ru">Русский</option>
            </select>
          </label>

          {theme && (
            <>
              <div className={styles.row} style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
                <span className={styles.rowLabel}>{t("Theme")}</span>
                <ThemePicker
                  selection={theme.selection}
                  setSelection={theme.setSelection}
                  customColors={theme.customColors}
                  setCustomColors={theme.setCustomColors}
                  ownColors={theme.ownColors}
                />
              </div>
            </>
          )}

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Show bookmarks bar")}</span>
            <SettingPreview kind="bookmarksBar" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.showBookmarksBar}
              onChange={(e) => patchSettings({ showBookmarksBar: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Compact interface")}
              <Hint>
                {settings.tabLayout === "vertical"
                  ? t("Not available with vertical tabs.")
                  : t("Shorter toolbar and tab strip, leaving more of the window to the page.")}
              </Hint>
            </span>
            <SettingPreview kind="compactUi" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              disabled={settings.tabLayout === "vertical"}
              checked={settings.compactUi && settings.tabLayout !== "vertical"}
              onChange={(e) => patchSettings({ compactUi: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Genie effect")}
              <Hint>
                {t("The window shrinks into its taskbar button when minimised and grows out of it when brought back.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.genieEffect}
              onChange={(e) => patchSettings({ genieEffect: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Show the Home button")}
            </span>
            <SettingPreview kind="homeButton" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.showHomeButton}
              onChange={(e) => patchSettings({ showHomeButton: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Show the Downloads button")}
              <Hint>
                {t("Carries a dot while something is downloading.")}
              </Hint>
            </span>
            <SettingPreview kind="downloadsButton" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.showDownloadsButton}
              onChange={(e) => patchSettings({ showDownloadsButton: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Close button on tabs")}
              <Hint>
                {t("\"On hover\" also keeps it on the active tab, which is the original behaviour.")}
              </Hint>
            </span>
            <SettingPreview kind="tabCloseButton" settings={settings} />
            <select
              className={styles.select}
              value={settings.tabCloseButton}
              onChange={(e) => patchSettings({ tabCloseButton: e.target.value as TabCloseButton })}
            >
              <option value="hover">{t("On hover")}</option>
              <option value="always">{t("Always")}</option>
            </select>
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Tab shape")}
              <Hint>
                {settings.tabLayout === "vertical"
                  ? t("Not available with vertical tabs.")
                  : t("How tabs look in the strip along the top. The vertical list is not affected.")}
              </Hint>
            </span>
            <SettingPreview kind="tabShape" settings={settings} />
            <select
              className={styles.select}
              disabled={settings.tabLayout === "vertical"}
              value={settings.tabShape}
              onChange={(e) => patchSettings({ tabShape: e.target.value as TabShape })}
            >
              <option value="rounded">{t("Rounded")}</option>
              <option value="parallelogram">{t("Parallelogram")}</option>
              <option value="capsule">{t("Capsule")}</option>
              <option value="trapezoid">{t("Trapezoid")}</option>
              <option value="underline">{t("Underline")}</option>
              <option value="tiles">{t("Tiles")}</option>
              <option value="ear">{t("Ear")}</option>
              <option value="chips">{t("Chips")}</option>
              <option value="notched">{t("Cut corner")}</option>
              <option value="glass">{t("Glass")}</option>
              <option value="wave">{t("Wave")}</option>
            </select>
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Narrowest tab")}
              <Hint>
                {settings.tabLayout === "vertical" ? (
                  t("Not available with vertical tabs.")
                ) : (
                  <>
                    {settings.minTabWidth}
                    {t("px – below this the tab strip scrolls instead of squeezing tabs further.")}
                  </>
                )}
              </Hint>
            </span>
            <SettingPreview kind="minTabWidth" settings={settings} />
            <SettingsSlider
              className={styles.slider}
              disabled={settings.tabLayout === "vertical"}
              min={MIN_TAB_WIDTH}
              max={200}
              step={10}
              value={effectiveMinTabWidth(settings.minTabWidth)}
              format={(v) => `${v} px`}
              onCommit={(v) => patchSettings({ minTabWidth: v })}
            />
          </label>
        </div>
      </Group>

      <Group id="tabs">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Tabs")}</span>

          <span className={styles.subTitle}>{t("Layout")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Vertical tabs")}</span>
            <SettingPreview kind="verticalTabs" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.tabLayout === "vertical"}
              onChange={(e) => patchSettings({ tabLayout: e.target.checked ? "vertical" : "horizontal" })}
            />
          </label>

          {settings.tabLayout === "vertical" && (
            <label className={styles.row}>
              <span className={styles.rowLabel}>{t("Sidebar width")}</span>
              <SettingPreview kind="sidebarWidth" settings={settings} />
              <SettingsSlider
                className={styles.slider}
                min={160}
                max={320}
                step={10}
                value={settings.sidebarWidth}
                format={(v) => `${v} px`}
                onCommit={(v) => patchSettings({ sidebarWidth: v })}
              />
            </label>
          )}

          <span className={styles.subTitle}>{t("Behaviour")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Open new tabs next to the current one")}
              <Hint>
                {settings.tabLayout === "vertical"
                  ? t("Not available with vertical tabs.")
                  : t("Instead of at the far end of the strip.")}
              </Hint>
            </span>
            <SettingPreview kind="newTabNextToCurrent" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              disabled={settings.tabLayout === "vertical"}
              checked={settings.openNewTabNextToCurrent}
              onChange={(e) => patchSettings({ openNewTabNextToCurrent: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Switch to a new blank tab")}
              <Hint>
                {t("On means the + button and Ctrl+T take you to the tab they make. Off leaves it waiting in the strip. Tabs opened from a link follow the setting below instead.")}
              </Hint>
            </span>
            <SettingPreview kind="focusNewBlankTab" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.focusNewBlankTab}
              onChange={(e) => patchSettings({ focusNewBlankTab: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Switch to tabs opened from a link")}
              <Hint>
                {t("Off means a link opened in a new tab loads behind what you're reading.")}
              </Hint>
            </span>
            <SettingPreview kind="focusTabFromLink" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.focusTabOpenedFromLink}
              onChange={(e) => patchSettings({ focusTabOpenedFromLink: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Ctrl+Tab cycles recently used tabs")}
              <Hint>
                {t("Returns to the tab you were just on rather than the next one along the strip.")}
              </Hint>
            </span>
            <SettingPreview kind="ctrlTabRecent" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.ctrlTabRecentOrder}
              onChange={(e) => patchSettings({ ctrlTabRecentOrder: e.target.checked })}
            />
          </label>


          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Middle-click closes a tab")}
            </span>
            <SettingPreview kind="middleClickCloses" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.middleClickClosesTab}
              onChange={(e) => patchSettings({ middleClickClosesTab: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Closing the last tab closes the window")}
              <Hint>
                {t("Off opens a New Tab page instead of closing.")}
              </Hint>
            </span>
            <SettingPreview kind="closeWindowOnLastTab" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.closeWindowOnLastTab}
              onChange={(e) => patchSettings({ closeWindowOnLastTab: e.target.checked })}
            />
          </label>
        </div>
      </Group>

      <Group id="tabs">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Tab Previews")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Enable expandable tab previews")}</span>
            <SettingPreview kind="previews" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.previewsEnabled}
              onChange={(e) => patchSettings({ previewsEnabled: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Preview size")}
              <Hint>
                {t("Applies to every tab's preview at once")}
              </Hint>
            </span>
            <SettingPreview kind="previewWidth" settings={settings} />
            <SettingsSlider
              className={styles.slider}
              min={160}
              max={420}
              step={10}
              value={settings.previewWidth}
              format={(v) => `${v} px`}
              onCommit={(v) => patchSettings({ previewWidth: v })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Automatically refresh previews")}</span>
            <SettingPreview kind="autoRefreshPreviews" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.autoRefreshPreviews}
              onChange={(e) => patchSettings({ autoRefreshPreviews: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Show URL inside preview")}</span>
            <SettingPreview kind="previewUrl" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.showUrlInPreview}
              onChange={(e) => patchSettings({ showUrlInPreview: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Show memory & CPU usage")}
              <Hint>
                {t("Adds memory and CPU load to each preview card. Shows \"–\" until there's a reading to report.")}
              </Hint>
            </span>
            <SettingPreview kind="previewMemory" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.showMemoryUsage}
              onChange={(e) => patchSettings({ showMemoryUsage: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Show audio status")}</span>
            <SettingPreview kind="audioStatus" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.showAudioStatus}
              onChange={(e) => patchSettings({ showAudioStatus: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Preview animation speed")}</span>
            <SettingPreview kind="previewSpeed" settings={settings} />
            <SettingsSlider
              className={styles.slider}
              min={100}
              max={400}
              step={20}
              value={settings.previewAnimationSpeedMs}
              format={(v) => `${v} ${t("ms")}`}
              onCommit={(v) => patchSettings({ previewAnimationSpeedMs: v })}
            />
          </label>

        </div>
      </Group>

      <Group id="tabs">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Sleeping Tabs")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Suspend inactive tabs")}</span>
            <SettingPreview kind="suspendTabs" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.suspendInactiveTabs}
              onChange={(e) => patchSettings({ suspendInactiveTabs: e.target.checked })}
            />
          </label>

          {settings.suspendInactiveTabs && (
            <label className={styles.row}>
              <span className={styles.rowLabel}>
                {t("Suspend after")}
                <Hint>
                  {tn(settings.suspendAfterMinutes, "{n} minute", "{n} minutes")}{" "}{t("of inactivity. Never the active tab, pinned tabs, tabs playing media, or tabs with unsaved input.")}
                </Hint>
              </span>
              <SettingPreview kind="suspendAfter" settings={settings} />
              <SettingsSlider
                className={styles.slider}
                min={1}
                max={60}
                step={1}
                value={settings.suspendAfterMinutes}
                format={(v) => tn(v, "{n} minute", "{n} minutes")}
                onCommit={(v) => patchSettings({ suspendAfterMinutes: v })}
              />
            </label>
          )}

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Suspend tabs under memory pressure")}
              <Hint>
                {t("Suspends the oldest background tabs once open tabs together use more than half your RAM. Skips the same tabs as the timer.")}
              </Hint>
            </span>
            <SettingPreview kind="suspendMemoryPressure" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.suspendUnderMemoryPressure}
              onChange={(e) => patchSettings({ suspendUnderMemoryPressure: e.target.checked })}
            />
          </label>
        </div>
      </Group>

      <Group id="tabs">
        <TabBudgetSection settings={settings} patchSettings={patchSettings} />
      </Group>

      <Group id="pages">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Pages")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Force dark mode on web pages")}
              <Hint>
                {t("Darkens pages that have no dark theme of their own. Pictures and video keep their colours.")}
              </Hint>
            </span>
            <SettingPreview kind="forceDark" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.forceDarkWebContent}
              disabled={settings.forceDarkFollowsTheme}
              onChange={(e) => patchSettings({ forceDarkWebContent: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Minimum text size")}
              <Hint>
                {settings.minimumFontSize === 0
                  ? t("Off – pages render text at whatever size they ask for.")
                  : t("No page may render text smaller than {0}px.", { 0: settings.minimumFontSize })}{" "}
                {t("Enforced by the engine while laying text out, so no page can override it. Takes effect after restarting the browser – the engine fixes this when it starts and cannot be told a different value while it is running.")}
              </Hint>
            </span>
            <SettingPreview kind="minimumFontSize" settings={settings} />
            <SettingsSlider
              className={styles.slider}
              min={0}
              max={24}
              step={1}
              value={settings.minimumFontSize}
              format={(v) => (v === 0 ? t("Off") : `${v} px`)}
              onCommit={(v) => patchSettings({ minimumFontSize: v })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Follow the time of day")}
              <Hint>
                {t("Turns the setting above on at night and off during the day, on the same schedule the browser's own theme already uses. Without this the window goes dark in the evening while the pages in it stay white.")}
              </Hint>
            </span>
            <SettingPreview kind="forceDarkSchedule" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.forceDarkFollowsTheme}
              onChange={(e) => patchSettings({ forceDarkFollowsTheme: e.target.checked })}
            />
          </label>

          <span className={styles.subTitle}>{t("Zoom")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Default zoom")}
              <Hint>
                {Math.round(settings.defaultZoom * 100)}{t("% – applied to pages with no remembered level of their own.")}
              </Hint>
            </span>
            <SettingPreview kind="defaultZoom" settings={settings} />
            <SettingsSlider
              className={styles.slider}
              min={25}
              max={300}
              step={5}
              value={Math.round(settings.defaultZoom * 100)}
              format={(v) => `${v}%`}
              onCommit={(v) => patchSettings({ defaultZoom: v / 100 })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Remember zoom per site")}
              <Hint>
                {t("Zooming a page keeps that level for the whole site and reapplies it on your next visit.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.rememberZoomPerSite}
              onChange={(e) => patchSettings({ rememberZoomPerSite: e.target.checked })}
            />
          </label>

          {Object.keys(settings.siteZoom).length > 0 && (
            <div className={styles.row}>
              <span className={styles.rowHint} style={{ margin: 0 }}>
                {tn(Object.keys(settings.siteZoom).length, "{n} site", "{n} sites")}{" "}{t("with a remembered zoom level.")}
              </span>
              <button
                type="button"
                className={styles.smallButton}
                onClick={() => patchSettings({ siteZoom: {} })}
              >
                {t("Forget all")}
              </button>
            </div>
          )}

          <span className={styles.subTitle}>{t("Data saver")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Turbo mode")}
              <Hint>
                {t("Asks every site for a lighter page, and blocks images outright for those that ignore it. Image-heavy pages will look different.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.turboMode}
              onChange={(e) => patchSettings({ turboMode: e.target.checked })}
            />
          </label>
        </div>
      </Group>

      <Group id="privacy">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Privacy & Security")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Search suggestions")}
              <Hint>
                {t("Sends address-bar typing to the search provider. Your own history and bookmarks keep suggesting either way.")}
              </Hint>
            </span>
            <SettingPreview kind="searchSuggestions" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.searchSuggestionsEnabled}
              onChange={(e) => patchSettings({ searchSuggestionsEnabled: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Block third-party cookies")}
              <Hint>
                {t("Stops cookies going to domains other than the page you're on – what makes them useless for tracking you across sites.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.blockThirdPartyCookies}
              onChange={(e) => patchSettings({ blockThirdPartyCookies: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Limit referrer information")}
              <Hint>
                {t("Sends only the site's origin (not the full page URL) as the referrer on cross-site requests.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.referrerProtectionEnabled}
              onChange={(e) => patchSettings({ referrerProtectionEnabled: e.target.checked })}
            />
          </label>

          {settings.referrerProtectionEnabled && (
            <HostListField
              label={t("Send full referrer to these sites")}
              hint={t("One hostname per line – the full page URL is sent as referrer for requests originating from these sites.")}
              value={settings.referrerProtectionAllowlist}
              onChange={(hosts) => patchSettings({ referrerProtectionAllowlist: hosts })}
            />
          )}

          <span className={styles.subTitle}>{t("Security")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Warn about known phishing/malware sites")}
              <Hint>
                {t("Checks against a list downloaded once and kept locally. Nothing about the pages you visit is sent anywhere.")}
              </Hint>
            </span>
            <SettingPreview kind="phishing" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.phishingProtectionEnabled}
              onChange={(e) => patchSettings({ phishingProtectionEnabled: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("HTTPS-only mode")}
              <Hint>
                {t("Redirects plain HTTP to HTTPS. Add any site with no HTTPS version below.")}
              </Hint>
            </span>
            <SettingPreview kind="httpsOnly" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.httpsOnlyMode}
              onChange={(e) => patchSettings({ httpsOnlyMode: e.target.checked })}
            />
          </label>

          {settings.httpsOnlyMode && (
            <HostListField
              label={t("Allow plain HTTP for these sites")}
              hint={t("One hostname per line – exempted from the HTTPS-only redirect.")}
              value={settings.httpsOnlyAllowlist}
              onChange={(hosts) => patchSettings({ httpsOnlyAllowlist: hosts })}
            />
          )}

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Hide this machine's hardware")}
              <Hint>
                {t("Sites identify a machine by exactly how its GPU draws and its audio pipeline rounds – an identifier that survives clearing cookies. This nudges those readings so they no longer match this machine, without changing what you see or hear. Code that compares canvas pixels exactly may notice.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.fingerprintProtection}
              onChange={(e) => patchSettings({ fingerprintProtection: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Hide cookie consent notices")}
              <Hint>
                {t("Adds the cookie-notice filter lists and undoes the scroll lock a removed dialog leaves behind. Nothing is consented to on your behalf – the dialog is removed from view and the site is left at its default. Takes effect on the next page load.")}
              </Hint>
            </span>
            <SettingPreview kind="cookieBanners" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.blockCookieBanners}
              onChange={(e) => patchSettings({ blockCookieBanners: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Block autoplay with sound")}
              <Hint>
                {t("Pages can't start audible video or audio until you've clicked or typed somewhere on them. Muted video is left alone – it's a layout element on plenty of sites and blocking it breaks pages without stopping the noise. Allow a specific site from Site permissions.")}
              </Hint>
            </span>
            <SettingPreview kind="autoplay" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.blockAutoplay}
              onChange={(e) => patchSettings({ blockAutoplay: e.target.checked })}
            />
          </label>

          <PageTextIndexSection settings={settings} patchSettings={patchSettings} />

          <PrivacyProtectionsSection settings={settings} patchSettings={patchSettings} />
          <AppLockSection />

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Hide local IP from WebRTC")}
              <Hint>
                {t("Sites can read your address on the local network through WebRTC without asking for any permission – a VPN does not hide it. This removes it. Video calls keep working; a direct connection to another machine on your own network does not.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.webrtcIpProtection}
              onChange={(e) => patchSettings({ webrtcIpProtection: e.target.checked })}
            />
          </label>

          <span className={styles.subTitle}>{t("Ad blocking")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Block ads and trackers")}
              <Hint>
                {t("Turns blocking off everywhere, including element hiding and the in-page ad-skipping scripts. Useful for checking whether the blocker is what broke a page. Takes effect on the next page load.")}
              </Hint>
            </span>
            <SettingPreview kind="adblock" settings={settings} />
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.adblockEnabled}
              onChange={(e) => patchSettings({ adblockEnabled: e.target.checked })}
            />
          </label>

          <HostListField
            label={t("Sites where ads are allowed")}
            hint={t("One hostname per line – blocking is skipped entirely on these. Also added here by the shield in the address bar.")}
            value={settings.adblockAllowlist}
            onChange={(adblockAllowlist) => patchSettings({ adblockAllowlist })}
          />
        </div>
      </Group>

      <Group id="pages">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Site compatibility")}</span>
          <SiteUserAgentEditor
            agents={settings.siteUserAgents}
            onChange={(siteUserAgents) => patchSettings({ siteUserAgents })}
          />
        </div>
      </Group>

      <Group id="pages">
        <TranslationSection settings={settings} patchSettings={patchSettings} />
      </Group>

      <Group id="sync">
        <SyncSection settings={settings} patchSettings={patchSettings} />
      </Group>

      <Group id="downloads">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Downloads")}</span>

          <div className={styles.row} style={{ alignItems: "flex-start" }}>
            <span className={styles.rowLabel}>
              {t("Save files to")}
              <Hint>
                {settings.downloadDir || t("Your system Downloads folder")}
              </Hint>
            </span>
            <div className={styles.buttonPair}>
              <button
                type="button"
                className={styles.smallButton}
                onClick={() => void pickDownloadDir()}
              >
                <FolderOpen size={13} strokeWidth={2.25} />
                {t("Change")}
              </button>
              {settings.downloadDir && (
                <button
                  type="button"
                  className={styles.smallButton}
                  onClick={() => patchSettings({ downloadDir: "" })}
                >
                  {t("Reset")}
                </button>
              )}
            </div>
          </div>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Ask where to save each file")}
              <Hint>
                {t("Cancelling the dialog cancels the download.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.askWhereToSave}
              onChange={(e) => patchSettings({ askWhereToSave: e.target.checked })}
            />
          </label>

          <label className={styles.row}>
            <span className={styles.rowLabel}>{t("Open files when finished")}</span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.openDownloadWhenDone}
              onChange={(e) => patchSettings({ openDownloadWhenDone: e.target.checked })}
            />
          </label>
        </div>
      </Group>

      <Group id="privacy">
        <div className={styles.section}>
          <span className={styles.sectionTitle}>{t("Clearing Data")}</span>

          <label className={styles.row}>
            <span className={styles.rowLabel}>
              {t("Clear cookies, cache & history on next launch")}
              <Hint>
                {t("Swept when the browser next starts, not on close. Cache clears fully; cookies and history skip the sites below.")}
              </Hint>
            </span>
            <input
              className={styles.checkbox}
              type="checkbox"
              checked={settings.clearDataOnExit}
              onChange={(e) => patchSettings({ clearDataOnExit: e.target.checked })}
            />
          </label>

          {settings.clearDataOnExit && (
            <HostListField
              label={t("Keep data for these sites")}
              hint={t("One hostname per line – cookies and history for these sites survive the sweep.")}
              value={settings.clearDataWhitelist}
              onChange={(hosts) => patchSettings({ clearDataWhitelist: hosts })}
            />
          )}

          <span className={styles.subTitle}>{t("Clear now")}</span>

          <ClearDataBlock />
        </div>
      </Group>

      <Group id="sync">
        <ProfileBackup />
      </Group>
    </>
  );
}
