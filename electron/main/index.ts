import { Menu, app } from "electron";
import os from "node:os";
import path from "node:path";
import { declareAppScheme } from "./app-protocol";
import { registerTabCommands } from "./commands/tabs";
import fs from "node:fs";
import { FoldersStore } from "./bookmarks/folders";
import { HiddenLock } from "./bookmarks/lock";
import { BookmarksStore } from "./bookmarks/storage";
import { registerBookmarkCommands } from "./commands/bookmarks";
import { INJECTED } from "./injected";
import { installAdblock } from "./adblock";
import { registerAppearanceCommands } from "./commands/appearance";
import { ThemesStore } from "./themes/themes";
import { registerBackupCommands } from "./commands/backup";
import { registerSyncCommands } from "./commands/sync";
import { SyncState, startSyncInterval, type SyncDeps } from "./sync";
import { InsightDocks, registerInsightCommands } from "./commands/insight";
import { parseLaunch } from "./launch/launch";
import { registerSiteAppCommands } from "./commands/siteApp";
import { SiteApps } from "./siteApp";
import { registerMediaCommands } from "./commands/media";
import { registerSystemCommands } from "./commands/system";
import { registerPageIndexCommands } from "./commands/pageIndex";
import { READING_PANEL_WIDTH, registerReadingCommands } from "./commands/reading";
import { SavedArticlesStore } from "./reading/articles";
import { PageIndexStore } from "./pageIndex/storage";
import { registerSuspensionCommands } from "./commands/suspension";
import { registerThrottleCommands } from "./commands/throttle";
import { installPageProtections } from "./privacy/pageProtections";
import { brandsScript, drivenUserAgent, installRequestPrivacy } from "./privacy/requestPrivacy";
import { discardPartialFiles } from "./downloads/safety";
import { registerImportExportCommands } from "./commands/importExport";
import { registerPageOutputCommands } from "./commands/pageOutput";
import { registerBookmarkletCommands } from "./commands/bookmarklets";
import { registerSiteDataCommands } from "./commands/siteData";
import { PageDialogs } from "./dialogs/pageDialogs";
import { registerPageDialogCommands } from "./commands/pageDialogs";
import { installContextMenu } from "./menus/contextMenu";
import { registerPermissionCommands } from "./commands/permissions";
import { PermissionManager } from "./permissions/manager";
import { PermissionsStore } from "./permissions/storage";
import { TabFlags, registerTabFeatureCommands } from "./commands/tabFeatures";
import { registerOverlayCommands } from "./commands/overlay";
import { registerSuggestionCommands } from "./commands/suggestions";
import { registerNewTabCommands } from "./commands/newtab";
import { registerNotPortedCommands } from "./commands/notPorted";
import { registerSessionCommands } from "./commands/session";
import { registerWindowCommands } from "./commands/window";
import { NewTabShortcutsStore } from "./newtab/storage";
import { SessionStore } from "./workspaces/session";
import { registerDownloadCommands } from "./commands/downloads";
import { recordVisits, registerHistoryCommands, startHistoryRetention } from "./commands/history";
import { DownloadManager } from "./downloads/manager";
import { DownloadsStore } from "./downloads/storage";
import { registerProfileCommands } from "./commands/profiles";
import { HistoryStore } from "./history/storage";
import { registerSettingsCommands } from "./commands/settings";
import { ProfilesStore } from "./profiles/profiles";
import { BrowserEngine } from "./engine/BrowserEngine";
import { layoutMetrics } from "./settings/layout";
import { SettingsStore } from "./settings/settings";
import { flushAll } from "./storage/atomicFile";

// The bundle lands in dist-electron/ and the UI built with `vite build --mode electron` in dist-electron/ui.

// The smoke test gets a throwaway data folder so it never touches real settings.
if (process.env.DRIFT_SMOKE === "1") {
  app.setPath("userData", path.join(os.tmpdir(), `drift-smoke-${process.pid}`));
}

// Each profile has its own data folder, and Chromium's storage (cookies, local storage) goes
// with it. The folder has to be chosen before the app is ready, so the profile list is read now.
const profiles = new ProfilesStore(app.getPath("userData"));
profiles.sweepRemoved();
const profileDir = profiles.dirOf(profiles.activeId());
fs.mkdirSync(profileDir, { recursive: true });
app.setPath("userData", profileDir);
app.setPath("sessionData", profileDir);

// One identity for the taskbar: the windows group under "Drift" and wear its icon, not the engine's.
app.setAppUserModelId("com.rayder.drift");

declareAppScheme();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void app.whenReady().then(async () => {
    // The UI has its own menus and shortcuts; Electron's default File/Edit/View/Window bar is not wanted.
    Menu.setApplicationMenu(null);
    const engine = new BrowserEngine({
      distDir: path.join(__dirname, "ui"),
      uiPreload: path.join(__dirname, "preload.cjs"),
    });
    const settings = new SettingsStore();
    // Windows whose reading panel is open: the page makes room for it on the right.
    const readingPanelWindows = new Set<string>();
    // The developer tools panel, docked to one edge of a window.
    const insightDocks = new InsightDocks();
    engine.insets = (win) => {
      const { chromeHeight, sidebarInset } = layoutMetrics(settings.get());
      return {
        top: chromeHeight,
        left: sidebarInset + insightDocks.on(win.id, "left"),
        right: (readingPanelWindows.has(win.id) ? READING_PANEL_WIDTH : 0) + insightDocks.on(win.id, "right"),
        bottom: insightDocks.on(win.id, "bottom"),
      };
    };
    registerTabCommands(engine, () => settings.get());
    registerSettingsCommands(engine, settings);
    registerProfileCommands(engine, profiles);
    registerAppearanceCommands(engine, new ThemesStore(profileDir), profiles);
    const downloadsStore = new DownloadsStore(profileDir);
    const downloads = new DownloadManager(downloadsStore, () => settings.get(), (event, payload) => engine.broadcast(event, payload));
    engine.sessions.onSessionCreated((ses, key) => downloads.attach(ses, key.kind === "private"));
    registerDownloadCommands(engine, downloadsStore, downloads, settings);
    const history = new HistoryStore(profileDir);
    const pageIndex = new PageIndexStore(profileDir);
    registerHistoryCommands(engine, history, pageIndex);
    registerPageIndexCommands(engine, pageIndex, () => settings.get());
    recordVisits(engine, history);
    startHistoryRetention(engine, history, () => settings.get().historyRetentionDays, (remaining) => pageIndex.retainUrls(remaining));
    const bookmarks = new BookmarksStore(profileDir);
    const bookmarkLock = new HiddenLock(profileDir);
    const bookmarkFolders = new FoldersStore(profileDir);
    registerBookmarkCommands(engine, { bookmarks, folders: bookmarkFolders, lock: bookmarkLock });
    // Sync between devices: a merge of bookmarks and history through a shared folder.
    const syncState = new SyncState(profileDir);
    const syncDeps: SyncDeps = {
      bookmarks,
      folders: bookmarkFolders,
      history,
      settings: () => settings.get(),
      hiddenLockIsSet: () => bookmarkLock.isSet(),
      changed: {
        // The pages hear only what the lock lets them see.
        bookmarks: () => engine.broadcast("bookmarks-changed", bookmarkLock.isOpen() ? bookmarks.list() : bookmarks.list().filter((b) => !b.hidden)),
        folders: () => engine.broadcast("bookmark-folders-changed", bookmarkLock.isOpen() ? bookmarkFolders.list() : bookmarkFolders.list().filter((f) => !f.hidden)),
        history: () => engine.broadcast("history-changed", null),
        finished: (report) => engine.broadcast("sync-finished", report),
      },
    };
    registerSyncCommands(engine, syncState, syncDeps, settings);
    startSyncInterval(syncState, syncDeps);
    registerSuggestionCommands(engine, settings, history, bookmarks, bookmarkLock);
    // This browser's identity on the wire, and the privacy rules applied to every request.
    engine.sessions.onSessionCreated((ses) => ses.setUserAgent(drivenUserAgent(ses.getUserAgent())));
    installRequestPrivacy(engine.requests, () => settings.get());
    engine.scripts.provide("brands", () => brandsScript(app.getVersion()));
    // The smoke test serves everything from this computer, which no real list blocks: it adds its own rules.
    const smokeRules = process.env.DRIFT_SMOKE === "1" ? "/seen/adpic.gif$third-party\n127.0.0.1##.smoke-ad\n127.0.0.1###smoke-ad-id" : "";
    installAdblock(engine, () => settings.get(), path.join(__dirname, "assets", "adblock"), smokeRules);
    // Scripts every web page gets before it loads (more are added as their features are ported).
    engine.scripts.provide("find", () => INJECTED.find);
    engine.scripts.provide("suspension", () => INJECTED.suspension);
    const tabFlags = new TabFlags();
    registerTabFeatureCommands(engine, settings, tabFlags);
    registerSuspensionCommands(engine, () => settings.get(), tabFlags);
    registerThrottleCommands(engine, () => settings.get(), tabFlags);
    registerMediaCommands(engine);
    registerInsightCommands(engine, insightDocks);
    // The live checks restore a backup too; they must not restart the browser they run in.
    registerBackupCommands(engine, profiles, profileDir, process.env.DRIFT_SMOKE === "1" ? () => undefined : undefined);
    registerSystemCommands(engine, new HiddenLock(profileDir, "app_lock.json"));
    registerReadingCommands(engine, new SavedArticlesStore(profileDir), readingPanelWindows);
    const permissionStore = new PermissionsStore(profileDir);
    installPageProtections(engine, settings, permissionStore);
    const permissions = new PermissionManager(
      permissionStore,
      (wc) => {
        const t = engine.tabs.tabOf(wc);
        const info = t && engine.tabs.get(t.id);
        return info ? { id: info.id, incognito: info.incognito } : undefined;
      },
      (tabId, request) => {
        const windowId = engine.tabs.windowIdOf(tabId);
        if (windowId) engine.windows.get(windowId)?.send("permission-requested", request);
      },
    );
    engine.sessions.onSessionCreated((ses, key) => permissions.attach(ses, key.kind === "private"));
    engine.tabs.on("closed", (id) => permissions.releaseForTab(id));
    app.on("before-quit", () => permissions.releaseAll());
    registerPermissionCommands(engine, permissionStore, permissions);
    registerPageOutputCommands(engine);
    registerImportExportCommands(engine, bookmarks, bookmarkLock, history);
    registerBookmarkletCommands(engine, bookmarks, bookmarkLock);
    registerSiteDataCommands(engine, history, downloadsStore, { clearIndex: (since) => (since === null ? pageIndex.clear() : pageIndex.clearSince(since)) }, discardPartialFiles);
    installContextMenu(engine, settings);
    const pageDialogs = new PageDialogs(engine);
    pageDialogs.install();
    registerPageDialogCommands(engine, pageDialogs);
    registerWindowCommands(engine);
    registerOverlayCommands(engine);
    registerSessionCommands(engine, new SessionStore(profileDir));
    registerNewTabCommands(engine, new NewTabShortcutsStore(profileDir), history);
    // Last: it only fills in names nothing above has handled yet.
    const notPorted = registerNotPortedCommands(engine);
    console.info(`not ported yet (answering with "nothing"): ${notPorted.join(", ")}`);
    // A link handed to the browser: a tab in the window that is open, or a window of its own when none is.
    const openInBrowser = async (url: string): Promise<void> => {
      const target = engine.windows.all()[0];
      if (!target) {
        await engine.createWindow({ startUrl: url });
        return;
      }
      if (target.base.isMinimized()) target.base.restore();
      target.base.focus();
      target.send("open-new-tab", { url });
    };
    // A site in a window of its own (a desktop shortcut made by "Open site as an app").
    const siteApps = new SiteApps(engine, profileDir, (url) => void openInBrowser(url));
    registerSiteAppCommands(engine, siteApps);
    // Every launch after the first reaches the running browser through here: the second process exits.
    app.on("second-instance", (_event, argv) => {
      const target = parseLaunch(argv);
      if (target?.kind === "app") siteApps.open(new URL(target.url));
      else if (target?.kind === "page") void openInBrowser(target.url);
      else {
        const front = engine.windows.all()[0];
        if (front?.base.isMinimized()) front.base.restore();
        front?.base.focus();
      }
    });

    const launch = parseLaunch(process.argv);
    if (launch?.kind === "app" && process.env.DRIFT_SMOKE !== "1" && !process.env.DRIFT_SHOT) {
      // The site is all that is shown; the browser around it opens only if a link is handed back to it.
      siteApps.open(new URL(launch.url));
      return;
    }
    // The first window opens where and how large it was last time.
    const g = settings.get().restoreWindowGeometry ? settings.get().windowGeometry : null;
    const win = await engine.createWindow({ bounds: g ? { x: g.x, y: g.y, width: g.width, height: g.height } : undefined });
    if (g?.maximized) win.base.maximize();
    if (process.env.DRIFT_SHOT) {
      const { runShot } = await import("./smoke");
      await runShot(engine, win, process.env.DRIFT_SHOT);
    }
    if (process.env.DRIFT_CLICKS) {
      const { runClicks } = await import("./smoke");
      await runClicks(engine, win, process.env.DRIFT_CLICKS);
    }
    if (process.env.DRIFT_TOUR) {
      const { runTour } = await import("./smoke");
      await runTour(engine, win, process.env.DRIFT_TOUR);
    }
    if (process.env.DRIFT_SMOKE === "1") {
      const { runSmoke } = await import("./smoke");
      await runSmoke(engine, win);
    }
  });
}

// Settings and other stores save in coalesced bursts; write whatever is still queued.
app.on("before-quit", flushAll);
app.on("window-all-closed", () => app.quit());
