import { Menu, app, dialog, net, screen } from "electron";
import { mark } from "./startupTiming";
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
import { sweepOldRollbacks } from "./backup";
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
import { installExitCleanup, sweepBrowsingData, type SweepTargets } from "./privacy/exitCleanup";
import { installTouchpadGestures } from "./gestures";
import { installPageProtections } from "./privacy/pageProtections";
import { brandsScript, drivenUserAgent, installRequestPrivacy, siteUserAgentScript } from "./privacy/requestPrivacy";
import { discardPartialFiles } from "./downloads/safety";
import { registerImportExportCommands } from "./commands/importExport";
import { registerPageOutputCommands } from "./commands/pageOutput";
import { registerBookmarkletCommands } from "./commands/bookmarklets";
import { registerSiteDataCommands } from "./commands/siteData";
import { PageDialogs } from "./dialogs/pageDialogs";
import { registerPageDialogCommands } from "./commands/pageDialogs";
import { installContextMenu } from "./menus/contextMenu";
import { registerPermissionCommands } from "./commands/permissions";
import { registerMediaDownloadCommands, toolsDirIn } from "./commands/mediaDownload";
import { registerPluginCommands } from "./commands/plugins";
import { modelsRoot, registerTranslationCommands } from "./commands/translation";
import { PermissionManager } from "./permissions/manager";
import { PermissionsStore } from "./permissions/storage";
import { TabFlags, registerTabFeatureCommands } from "./commands/tabFeatures";
import { registerOverlayCommands } from "./commands/overlay";
import { registerSuggestionCommands } from "./commands/suggestions";
import { registerNewTabCommands } from "./commands/newtab";
import { registerNotPortedCommands } from "./commands/notPorted";
import { registerTabGroupCommands } from "./commands/tabGroups";
import { registerSessionCommands } from "./commands/session";
import { registerWindowCommands } from "./commands/window";
import { NewTabShortcutsStore } from "./newtab/storage";
import { SessionStore } from "./workspaces/session";
import { registerDownloadCommands } from "./commands/downloads";
import { recordVisits, registerHistoryCommands, startHistoryRetention } from "./commands/history";
import { DownloadManager } from "./downloads/manager";
import { DownloadsStore } from "./downloads/storage";
import { installCrashLog } from "./diagnostics/crashLog";
import { registerProfileCommands } from "./commands/profiles";
import { HistoryStore } from "./history/storage";
import { registerSettingsCommands } from "./commands/settings";
import { ProfilesStore } from "./profiles/profiles";
import { BrowserEngine } from "./engine/BrowserEngine";
import { setGenieWanted } from "./engine/Genie";
import { startUpdater } from "./updater/updater";
import { registerAboutCommands } from "./commands/about";
import { installErrorPages } from "./errorPages";
import { noArgs } from "./ipc/validate";
import { thisSystemRefusesUserNamespaces } from "./linuxSandbox";
import { layoutMetrics } from "./settings/layout";
import { offerExternal } from "./lib/externalLinks";

const PAGE_RADIUS = 10;
import { SettingsStore } from "./settings/settings";
import { flushAll } from "./storage/atomicFile";

mark("modules loaded");

if (process.env.DRIFT_SMOKE === "1") {
  app.setPath("userData", path.join(os.tmpdir(), `drift-smoke-${process.pid}`));
}

const dataRoot = app.getPath("userData");
if (process.env.DRIFT_SMOKE !== "1") installCrashLog(path.join(dataRoot, "logs"));
const profiles = new ProfilesStore(dataRoot);
profiles.sweepRemoved();
const profileDir = profiles.dirOf(profiles.activeId());
fs.mkdirSync(profileDir, { recursive: true });
app.setPath("userData", profileDir);
app.setPath("sessionData", profileDir);

app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion,SpareRendererForSitePerProcess");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-zero-copy");

if (thisSystemRefusesUserNamespaces()) {
  console.warn("this system refuses user namespaces: starting without Chromium's sandbox");
  app.commandLine.appendSwitch("no-sandbox");
}

app.setAppUserModelId("app.drift.browser");

app.userAgentFallback = drivenUserAgent(app.userAgentFallback);

declareAppScheme();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let onSecondInstance: ((argv: string[]) => void) | null = null;
  const earlyLaunches: string[][] = [];
  app.on("second-instance", (_event, argv) => {
    if (onSecondInstance) onSecondInstance(argv);
    else earlyLaunches.push(argv);
  });
  void app.whenReady().then(async () => {
    mark("app ready");
    Menu.setApplicationMenu(null);
    const engine = new BrowserEngine({
      distDir: path.join(__dirname, "ui"),
      uiPreload: path.join(__dirname, "preload.cjs"),
    });
    const settings = new SettingsStore();
    setGenieWanted(() => settings.get().genieEffect);
    installErrorPages(engine, settings);
    const readingPanelWindows = new Set<string>();
    const insightDocks = new InsightDocks();
    const privateInFront = (win: { id: string; incognito: boolean }): boolean => {
      const id = engine.tabs.activeOf(win.id);
      const tab = id ? engine.tabs.get(id) : undefined;
      return tab ? tab.incognito === true : win.incognito;
    };
    engine.commands.register("get_private_mode", {
      allow: ["chrome", "overlay"],
      validate: noArgs,
      handler: (_a, ctx) => {
        const win = engine.windowOf(ctx.sender);
        return win ? privateInFront(win) : false;
      },
    });
    engine.tabs.on("activated", (_id, windowId) => {
      const win = engine.windows.get(windowId);
      if (!win) return;
      win.setInsets(engine.insets(win));
      win.sendToBoth("private-mode", privateInFront(win));
    });
    engine.insets = (win) => {
      const { chromeHeight, sidebarInset } = layoutMetrics({ ...settings.get(), showBookmarksBar: settings.get().showBookmarksBar && !privateInFront(win) });
      return {
        radius: settings.get().tabLayout === "vertical" && chromeHeight > 0 ? PAGE_RADIUS : 0,
        pushRadius: settings.get().tabLayout === "vertical" ? PAGE_RADIUS : 0,
        layout: settings.get().tabLayout === "vertical" ? (settings.get().sidebarCollapsed ? "folded" : "vertical") : "horizontal",
        top: chromeHeight,
        left: sidebarInset + insightDocks.on(win.id, "left"),
        right: (readingPanelWindows.has(win.id) ? READING_PANEL_WIDTH : 0) + insightDocks.on(win.id, "right"),
        bottom: insightDocks.on(win.id, "bottom"),
      };
    };
    mark("engine and settings");
    registerTabCommands(engine, () => settings.get());
    registerSettingsCommands(engine, settings);
    const profileCommands = registerProfileCommands(engine, profiles);
    registerAppearanceCommands(engine, new ThemesStore(profileDir), profiles);
    const downloadsStore = new DownloadsStore(profileDir);
    const downloads = new DownloadManager(downloadsStore, () => settings.get(), (event, payload) => engine.broadcast(event, payload));
    engine.sessions.onSessionCreated((ses, key) => downloads.attach(ses, key.kind === "private"));
    downloads.onFromPage((wc) => engine.tabs.closeIfOnlyForDownload(wc));
    registerDownloadCommands(engine, downloadsStore, downloads, settings);
    registerMediaDownloadCommands(engine, { store: downloadsStore, manager: downloads, settings, toolsDir: toolsDirIn(dataRoot) });
    const history = new HistoryStore(profileDir);
    const pageIndex = new PageIndexStore(profileDir);
    registerHistoryCommands(engine, history, pageIndex);
    registerPageIndexCommands(engine, pageIndex, () => settings.get());
    recordVisits(engine, history);
    startHistoryRetention(engine, history, () => settings.get().historyRetentionDays, (remaining) => pageIndex.retainUrls(remaining));
    const sweepTargets: SweepTargets = { session: () => engine.sessions.get({ kind: "regular" }), history, pageIndex, settings: () => settings.get() };
    const exitSweepOwed = installExitCleanup(sweepTargets, profileDir, (listener) => app.on("before-quit", listener), () => app.quit());
    profileCommands.setBeforeRestart(async () => {
      if (!settings.get().clearDataOnExit) return;
      await Promise.race([sweepBrowsingData(sweepTargets), new Promise<void>((resolve) => setTimeout(resolve, 5000).unref())]);
    });
    const bookmarks = new BookmarksStore(profileDir);
    const bookmarkLock = new HiddenLock(profileDir);
    const bookmarkFolders = new FoldersStore(profileDir);
    registerBookmarkCommands(engine, { bookmarks, folders: bookmarkFolders, lock: bookmarkLock });
    const syncState = new SyncState(profileDir);
    const syncDeps: SyncDeps = {
      bookmarks,
      folders: bookmarkFolders,
      history,
      settings: () => ({ ...settings.get(), syncPassphraseUnreadable: settings.hasUnreadablePassphrase() }),
      hiddenLockIsSet: () => bookmarkLock.isSet(),
      changed: {
        bookmarks: () => engine.broadcast("bookmarks-changed", bookmarkLock.isOpen() ? bookmarks.list() : bookmarks.list().filter((b) => !b.hidden)),
        folders: () => engine.broadcast("bookmark-folders-changed", bookmarkLock.isOpen() ? bookmarkFolders.list() : bookmarkFolders.list().filter((f) => !f.hidden)),
        history: () => engine.broadcast("history-changed", null),
        finished: (report) => engine.broadcast("sync-finished", report),
      },
    };
    registerSyncCommands(engine, syncState, syncDeps, settings);
    startSyncInterval(syncState, syncDeps);
    registerSuggestionCommands(engine, settings, history, bookmarks, bookmarkLock);
    engine.sessions.onSessionCreated((ses) => ses.setUserAgent(drivenUserAgent(ses.getUserAgent()), app.getPreferredSystemLanguages().join(",")));
    installRequestPrivacy(engine.requests, () => settings.get());
    engine.scripts.provide("brands", () => brandsScript(app.getVersion()));
    engine.scripts.provide("site-user-agent", () => siteUserAgentScript(settings.get().siteUserAgents));
    const smokeRules = process.env.DRIFT_SMOKE === "1" ? "/seen/adpic.gif$third-party\n127.0.0.1##.smoke-ad\n127.0.0.1###smoke-ad-id" : "";
    mark("stores and commands (before adblock)");
    installAdblock(engine, () => settings.get(), path.join(__dirname, "assets", "adblock"), smokeRules, process.env.DRIFT_SMOKE === "1" ? undefined : path.join(dataRoot, "adblock-engine.bin"), process.env.DRIFT_SMOKE === "1" ? undefined : {
      dir: path.join(dataRoot, "adblock-lists"),
      fetchBytes: async (url) => {
        const response = await net.fetch(url, { signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
        return Buffer.from(await response.arrayBuffer());
      },
    });
    mark("adblock installed");
    engine.tabs.setShortcutOverrides(settings.get().customShortcuts);
    engine.tabs.focusLinkTabs = () => settings.get().focusTabOpenedFromLink;
    engine.tabs.openExternal = (url, windowId, page) => void offerExternal(url, page, engine.windows.get(windowId)?.base, settings.resolvedUiLanguage() === "ru");
    settings.onChange((now) => engine.tabs.setShortcutOverrides(now.customShortcuts));
    settings.onChange((now, before) => {
      const privacyChanged =
        now.sendGpc !== before.sendGpc ||
        now.sendDnt !== before.sendDnt ||
        now.approximateLocation !== before.approximateLocation ||
        now.warnInsecureForms !== before.warnInsecureForms;
      const agentsChanged = JSON.stringify(now.siteUserAgents) !== JSON.stringify(before.siteUserAgents);
      if (privacyChanged || agentsChanged || now.adblockEnabled !== before.adblockEnabled || now.adblockAllowlist.join("\n") !== before.adblockAllowlist.join("\n")) engine.scripts.refresh();
    });
    engine.scripts.provide("load-gate", () => INJECTED.loadGate);
    engine.scripts.handle("window_shown", (ctx) => engine.windows.get(ctx.windowId)?.revealed ?? true);
    engine.scripts.provide("find", () => INJECTED.find);
    engine.scripts.provide("link-status", () => INJECTED.linkStatus);
    engine.scripts.provide("suspension", () => INJECTED.suspension);
    engine.scripts.provide("typingFocus", () => INJECTED.typingFocus);
    const tabFlags = new TabFlags();
    registerTabFeatureCommands(engine, settings, tabFlags);
    registerSuspensionCommands(engine, () => settings.get(), tabFlags);
    registerThrottleCommands(engine, () => settings.get(), tabFlags);
    registerMediaCommands(engine);
    registerInsightCommands(engine, insightDocks);
    sweepOldRollbacks(profileDir);
    registerBackupCommands(engine, profiles, profileDir, process.env.DRIFT_SMOKE === "1" ? () => undefined : undefined);
    const appLock = new HiddenLock(profileDir, "app_lock.json");
    const waitingSiteApps: URL[] = [];
    let openWaitingSiteApps = (): void => {};
    registerSystemCommands(engine, appLock, () => openWaitingSiteApps(), () => settings.resolvedUiLanguage() === "ru");
    registerReadingCommands(engine, new SavedArticlesStore(profileDir), readingPanelWindows);
    const permissionStore = new PermissionsStore(profileDir);
    installPageProtections(engine, settings, permissionStore);
    installTouchpadGestures(engine, settings);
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
      (_tabId, requestIds) => engine.broadcast("permission-released", { requestIds }),
    );
    engine.sessions.onSessionCreated((ses, key) => permissions.attach(ses, key.kind === "private"));
    engine.tabs.on("closed", (id) => permissions.releaseForTab(id));
    engine.tabs.on("suspended", (id) => permissions.releaseForTab(id));
    engine.tabs.on("navigated", (info, _w, { inPage }) => {
      if (!inPage) permissions.releaseForTab(info.id);
    });
    app.on("before-quit", () => permissions.releaseAll());
    registerPermissionCommands(engine, permissionStore, permissions);
    registerTranslationCommands(engine, settings, modelsRoot(dataRoot), path.join(__dirname, "assets", "translation", "translator-worker.cjs"));
    registerPageOutputCommands(engine);
    registerImportExportCommands(engine, bookmarks, bookmarkLock, history);
    registerBookmarkletCommands(engine, bookmarks, bookmarkLock);
    registerSiteDataCommands(engine, history, downloadsStore, { clearIndex: (since) => (since === null ? pageIndex.clear() : pageIndex.clearSince(since)) }, (entries) => {
      for (const e of entries) downloads.forget(e.id);
      discardPartialFiles(entries);
    });
    const plugins = registerPluginCommands(engine, {
      profileDir,
      backgroundPreload: path.join(__dirname, "pluginBg.cjs"),
      settings,
      bookmarks,
      folders: bookmarkFolders,
      lock: bookmarkLock,
      history,
      pageIndex,
      downloads: downloadsStore,
      downloadManager: downloads,
    });
    mark("before plugins");
    plugins.start();
    mark("plugins started");
    installContextMenu(engine, settings, (info, russian) => plugins.menuItems(info, russian));
    const pageDialogs = new PageDialogs(engine);
    pageDialogs.install();
    registerPageDialogCommands(engine, pageDialogs);
    const launchLinks = registerWindowCommands(engine);
    registerOverlayCommands(engine);
    registerSessionCommands(engine, new SessionStore(profileDir));
    registerTabGroupCommands(engine, profileDir);
    registerNewTabCommands(engine, new NewTabShortcutsStore(profileDir), history);
    const notPorted = registerNotPortedCommands(engine);
    if (notPorted.length > 0) console.info(`not ported yet (answering with "nothing"): ${notPorted.join(", ")}`);
    const openInBrowser = async (url: string): Promise<void> => {
      const target = engine.windows.all().find((w) => !w.incognito);
      if (!target) {
        await engine.createWindow({ startUrl: url });
        return;
      }
      if (target.base.isMinimized()) target.base.restore();
      target.base.focus();
      if (!appLock.isOpen() || !launchLinks.ready()) return launchLinks.wait(url);
      target.send("open-new-tab", { url });
    };
    const siteApps = new SiteApps(engine, profileDir, (url) => void openInBrowser(url), (url, page, parent) => void offerExternal(url, page, parent, settings.resolvedUiLanguage() === "ru"));
    pageDialogs.nativeParent = (tabId) => siteApps.windowFor(tabId);
    pageDialogs.russian = () => settings.resolvedUiLanguage() === "ru";
    registerSiteAppCommands(engine, siteApps, () => settings.resolvedUiLanguage() === "ru");
    registerAboutCommands(engine);
    const openSiteApp = (url: URL): void => {
      if (appLock.isOpen()) {
        siteApps.open(url);
        return;
      }
      waitingSiteApps.push(url);
      const front = engine.windows.all()[0];
      if (front?.base.isMinimized()) front.base.restore();
      front?.base.focus();
    };
    openWaitingSiteApps = () => {
      for (const url of waitingSiteApps.splice(0)) siteApps.open(url);
    };
    const handleLaunch = (argv: string[]): void => {
      const target = parseLaunch(argv);
      if (target?.kind === "app") openSiteApp(new URL(target.url));
      else if (target?.kind === "page") void openInBrowser(target.url);
      else {
        const front = engine.windows.all()[0];
        if (!front) void engine.createWindow({});
        if (front?.base.isMinimized()) front.base.restore();
        front?.base.focus();
      }
    };

    await exitSweepOwed;
    const launch = parseLaunch(process.argv);
    if (launch?.kind === "app" && !appLock.isOpen()) {
      waitingSiteApps.push(new URL(launch.url));
    } else if (launch?.kind === "app" && process.env.DRIFT_SMOKE !== "1" && !process.env.DRIFT_SHOT) {
      siteApps.open(new URL(launch.url));
      onSecondInstance = handleLaunch;
      for (const argv of earlyLaunches.splice(0)) handleLaunch(argv);
      return;
    }
    const g = settings.get().restoreWindowGeometry ? settings.get().windowGeometry : null;
    const visible = (r: { x: number; y: number; width: number; height: number }) =>
      screen.getAllDisplays().some((d) => {
        const w = d.workArea;
        return Math.min(r.x + r.width, w.x + w.width) - Math.max(r.x, w.x) >= 100 && Math.min(r.y + r.height, w.y + w.height) - Math.max(r.y, w.y) >= 50;
      });
    const bounds = g ? (visible(g) ? { x: g.x, y: g.y, width: g.width, height: g.height } : { width: g.width, height: g.height }) : undefined;
    mark("all commands registered, creating the window");
    const win = await engine.createWindow({ bounds });
    mark("window created, chrome loaded");
    onSecondInstance = handleLaunch;
    for (const argv of earlyLaunches.splice(0)) handleLaunch(argv);
    startUpdater({ enabled: () => settings.get().checkForUpdates, language: () => settings.resolvedUiLanguage(), window: () => engine.windows.all()[0]?.base });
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
  }).catch((error: unknown) => {
    console.error("could not start:", error);
    dialog.showErrorBox("Drift could not start", error instanceof Error ? error.message : String(error));
    app.exit(1);
  });
}

process.on("unhandledRejection", (reason) => console.error("unhandled rejection:", reason));

app.on("before-quit", flushAll);
app.on("will-quit", flushAll);
app.on("window-all-closed", () => app.quit());
