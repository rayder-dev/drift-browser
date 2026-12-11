import { WebContentsView, ipcMain, session, type WebContents } from "electron";
import fs from "node:fs";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { isNavigable, isWebContent } from "../lib/urlPolicy";
import { ContentScriptNonces, PendingRequests, REPLY_TIMEOUT_MS } from "./bridge";
import { urlMatchesPattern, type PluginPermission } from "./manifest";
import type { PluginsStore } from "./store";
import { CHROME_OWNER, PluginUiState, type PaletteItem } from "./ui";
import { backgroundScriptWrapper, contentScriptWrapper } from "./wrappers";

export const SOURCE_CHANNEL = "drift:plugin-source";
export const INVOKE_CHANNEL = "drift:plugin-invoke";

const RESTART_STABLE_MS = 60_000;
const IDLE_SLEEP_MS = 3 * 60_000;
const IDLE_SWEEP_MS = 30_000;
const READY_WAIT_MS = 5000;
const MAX_OPEN_TABS = 200;
const MAX_SNAPSHOT_TABS = 500;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_COMMAND_TEXT = 200;
const MAX_TAB_TITLE = 300;
const MAX_TITLE = 300;
const MAX_URL = 2048;
const MAX_QUERY = 200;
const DEFAULT_HISTORY_RESULTS = 100;
const MAX_HISTORY_RESULTS = 1000;
const MAX_NOTICE_TITLE = 80;
const MAX_NOTICE_BODY = 300;

interface Group {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
}
interface OpenTab {
  url: string;
  title: string;
  pinned: boolean;
  groupId: string | null;
}
export interface SnapshotTab extends OpenTab {
  id: string;
}

export interface PluginServices {
  bookmarks(): { id: string; url: string; title: string; createdAt: number; folderId: string | null }[];
  bookmarkFolders(): { id: string; name: string; createdAt: number }[];
  bookmarkAdd(url: string, title: string): void;
  bookmarkRemove(url: string): boolean;
  bookmarkRename(url: string, title: string): boolean;
  historySearch(query: string | undefined, limit: number): unknown[];
  historyRemove(url: string): boolean;
  downloads(): { id: string; url: string; filename: string; state: string; startedAt: number; receivedBytes: number; totalBytes: number | null }[];
  downloadExists(id: string): boolean;
  downloadControl(id: string, action: "pause" | "resume" | "cancel" | "remove"): void;
  legacyStashes(): { stashes: unknown[]; showButtons: boolean };
}

export function backgroundMayLoad(url: string): boolean {
  try {
    const p = new URL(url).protocol;
    return p === "data:" || p === "blob:" || p === "about:" || p === "devtools:";
  } catch {
    return false;
  }
}

const str = (v: unknown, max = 100_000): string => {
  if (typeof v !== "string" || v.length > max) throw new Error("expected text");
  return v;
};
const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function webUrl(raw: string): string {
  const url = raw.trim();
  if (url === "" || url.length > MAX_URL) throw new Error("the address is empty or too long");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("not a valid address");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("only http and https addresses can be bookmarked");
  return url;
}

const clipTitle = (t: string): string => [...t.trim()].slice(0, MAX_TITLE).join("");

export function sanitizeSnapshot(raw: unknown, isKnown: (id: string) => boolean): { tabs: SnapshotTab[]; groups: Group[] } {
  const r = rec(raw);
  const tabs = (Array.isArray(r.tabs) ? r.tabs : [])
    .map((t) => rec(t))
    .filter((t) => typeof t.id === "string" && typeof t.url === "string" && isKnown(t.id) && isNavigable(t.url))
    .slice(0, MAX_SNAPSHOT_TABS)
    .map((t) => ({
      id: t.id as string,
      url: t.url as string,
      title: typeof t.title === "string" ? t.title : "",
      pinned: t.pinned === true,
      groupId: typeof t.groupId === "string" ? t.groupId : null,
    }));
  const used = new Set(tabs.map((t) => t.groupId).filter((g): g is string => g !== null));
  const groups = (Array.isArray(r.groups) ? r.groups : [])
    .map((g) => rec(g))
    .filter((g) => typeof g.id === "string" && used.has(g.id))
    .map((g) => ({ id: g.id as string, name: String(g.name ?? ""), color: String(g.color ?? ""), collapsed: g.collapsed === true }));
  return { tabs, groups };
}

export function sanitizeOpen(rawTabs: unknown, rawGroups: unknown): { tabs: OpenTab[]; groups: Group[] } {
  const tabs = (Array.isArray(rawTabs) ? rawTabs : [])
    .map((t) => rec(t))
    .filter((t) => typeof t.url === "string" && isNavigable(t.url))
    .slice(0, MAX_OPEN_TABS)
    .map((t) => {
      const url = t.url as string;
      const title = typeof t.title === "string" ? t.title : "";
      return {
        url,
        title: title.trim() === "" ? url : [...title].slice(0, MAX_TAB_TITLE).join(""),
        pinned: t.pinned === true,
        groupId: typeof t.groupId === "string" ? t.groupId : null,
      };
    });
  const used = new Set(tabs.map((t) => t.groupId).filter((g): g is string => g !== null));
  const groups = (Array.isArray(rawGroups) ? rawGroups : [])
    .map((g) => rec(g))
    .filter((g) => typeof g.id === "string" && used.has(g.id))
    .map((g) => ({ id: g.id as string, name: String(g.name ?? ""), color: String(g.color ?? ""), collapsed: g.collapsed === true }));
  return { tabs, groups };
}

export class PluginHost {
  readonly pending = new PendingRequests();
  readonly nonces = new ContentScriptNonces();
  private readonly views = new Map<string, WebContentsView>();
  private readonly pluginOf = new Map<number, string>();

  constructor(
    readonly engine: BrowserEngine,
    readonly store: PluginsStore,
    readonly ui: PluginUiState,
    private readonly services: PluginServices,
    private readonly backgroundPreload: string,
  ) {
    ipcMain.on(SOURCE_CHANNEL, (e) => {
      const id = this.pluginOf.get(e.sender.id);
      e.returnValue = id ? this.sourceFor(id) : "";
    });
    ipcMain.handle(INVOKE_CHANNEL, (e, req: unknown) => {
      const id = this.pluginOf.get(e.sender.id);
      if (!id || e.senderFrame !== e.sender.mainFrame) throw new Error("not called from a plugin background page");
      const r = rec(req);
      return this.invoke(id, str(r.cmd, 128), rec(r.args));
    });
    const fresh = new Set<string>();
    this.engine.tabs.on("navigated", (tab, _w, { inPage }) => {
      if (!inPage) fresh.add(tab.id);
    });
    this.engine.tabs.on("loading", (tabId, _w, loading) => {
      if (!loading && fresh.delete(tabId)) this.injectContentScripts(tabId);
    });
    this.engine.tabs.on("closed", (tabId) => {
      fresh.delete(tabId);
      this.ui.forgetTab(tabId);
      this.nonces.clear(tabId);
    });
    this.engine.scripts.handle("plugin_bridge_send", (ctx, args, caller) => this.fromContentScript(ctx.tabId, args, caller.isTop));
    setInterval(() => this.sleepIdle(), IDLE_SWEEP_MS).unref();
  }

  private sleepIdle(): void {
    const now = Date.now();
    for (const id of [...this.views.keys()]) {
      if (now - (this.lastActive.get(id) ?? 0) < IDLE_SLEEP_MS || this.pending.hasFor(id)) continue;
      this.close(id);
    }
  }

  start(): void {
    for (const p of this.store.enabledPlugins()) {
      try {
        this.spawn(p.manifest.id);
      } catch (e) {
        console.error(`plugin ${p.manifest.id} did not start:`, (e as Error).message);
      }
    }
  }

  isRunning(pluginId: string): boolean {
    return this.views.has(pluginId);
  }

  private sourceFor(pluginId: string): string {
    const plugin = this.store.get(pluginId);
    const script = plugin?.manifest.background?.script;
    const file = script ? this.store.resolveFile(pluginId, script) : null;
    let body = "";
    if (file) {
      try {
        body = fs.readFileSync(file, "utf8");
      } catch {
        void 0;
      }
    }
    return backgroundScriptWrapper(pluginId, body);
  }

  private readonly restarts = new Map<string, number>();
  private readonly lastCrash = new Map<string, number>();
  private readonly lastActive = new Map<string, number>();
  private readonly ready = new Map<string, Promise<void>>();

  spawn(pluginId: string): void {
    if (this.views.has(pluginId)) return;
    const ses = session.fromPartition(`drift-plugin-bg-${pluginId}`);
    ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !backgroundMayLoad(details.url) }));
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    void ses.setProxy({ mode: "fixed_servers", proxyRules: "http://127.0.0.1:9" }).catch(() => undefined);
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: this.backgroundPreload,
        backgroundThrottling: false,
      },
    });
    const wc = view.webContents;
    this.views.set(pluginId, view);
    this.pluginOf.set(wc.id, pluginId);
    this.lastActive.set(pluginId, Date.now());
    this.ready.set(
      pluginId,
      new Promise<void>((resolve) => {
        wc.once("did-finish-load", () => resolve());
        wc.once("did-fail-load", () => resolve());
        setTimeout(resolve, READY_WAIT_MS).unref();
      }),
    );
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    wc.on("render-process-gone", () => {
      if (this.views.get(pluginId) !== view) return;
      this.close(pluginId);
      const now = Date.now();
      const tries = now - (this.lastCrash.get(pluginId) ?? 0) > RESTART_STABLE_MS ? 1 : (this.restarts.get(pluginId) ?? 0) + 1;
      this.lastCrash.set(pluginId, now);
      this.restarts.set(pluginId, tries);
      if (tries <= 3 && this.store.get(pluginId)?.enabled) {
        try {
          this.spawn(pluginId);
        } catch (e) {
          console.error(`could not restart plugin ${pluginId}:`, e);
        }
      }
    });
    wc.once("destroyed", () => {
      if (this.views.get(pluginId) === view) this.views.delete(pluginId);
      this.pluginOf.delete(wc.id);
    });
    void wc.loadURL("data:text/html;charset=utf-8,%3C!doctype%20html%3E%3Ctitle%3Eplugin%3C%2Ftitle%3E");
  }

  close(pluginId: string): void {
    const view = this.views.get(pluginId);
    this.views.delete(pluginId);
    this.ready.delete(pluginId);
    this.lastActive.delete(pluginId);
    this.pending.cancelFor(pluginId);
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  }

  async deliver(pluginId: string, event: string, payload: unknown): Promise<void> {
    if (!this.views.has(pluginId)) {
      if (!this.store.get(pluginId)?.enabled) throw new Error("the extension's background page is not running");
      this.spawn(pluginId);
    }
    this.lastActive.set(pluginId, Date.now());
    await this.ready.get(pluginId);
    const view = this.views.get(pluginId);
    if (!view || view.webContents.isDestroyed()) throw new Error("the extension's background page is not running");
    const code = `window.__driftDeliver && window.__driftDeliver(${JSON.stringify(event)}, ${JSON.stringify(payload ?? null)});`;
    void view.webContents.executeJavaScript(code).catch(() => undefined);
  }

  private async ask(pluginId: string, event: string, payload: Record<string, unknown>): Promise<unknown> {
    const requestId = this.pending.newId();
    const answer = this.pending.wait(requestId, pluginId);
    answer.catch(() => undefined);
    try {
      await this.deliver(pluginId, event, { requestId, ...payload });
    } catch (e) {
      this.pending.cancel(requestId);
      throw e;
    }
    return answer;
  }

  sendFromPage(pluginId: string, message: unknown): Promise<unknown> {
    if (JSON.stringify(message ?? null).length > MAX_MESSAGE_BYTES) throw new Error("message is too large");
    return this.ask(pluginId, "plugin-page-message", { message });
  }

  runCommand(pluginId: string, windowLabel: string, commandId: string, text: string, context?: unknown): Promise<void> {
    return this.deliver(pluginId, "plugin-command", { id: commandId, windowLabel, text: [...text].slice(0, MAX_COMMAND_TEXT).join(""), ...(context ? { context } : {}) });
  }

  private async fromContentScript(tabId: string, args: Record<string, unknown>, isTop: boolean): Promise<unknown> {
    if (!isTop) throw new Error("plugin messaging is only available to a content script");
    const pluginId = str(args.pluginId, 64);
    if (!this.nonces.verify(tabId, pluginId, typeof args.nonce === "string" ? args.nonce : "")) {
      throw new Error("plugin messaging is only available to a content script");
    }
    const plugin = this.store.get(pluginId);
    if (!plugin?.enabled) throw new Error("plugin not installed or not enabled");
    const tab = this.engine.tabs.get(tabId);
    const url = tab?.url;
    if (!tab || !url) throw new Error("tab not found");
    if (tab.incognito) throw new Error("not available in a private tab");
    if (!isWebContent(url)) throw new Error("plugin messaging is only available to web content");
    if (!plugin.manifest.contentScripts.some((cs) => cs.matches.some((p) => urlMatchesPattern(url, p)))) {
      throw new Error("plugin has no content script registered for this tab");
    }
    if (JSON.stringify(args.message ?? null).length > MAX_MESSAGE_BYTES) throw new Error("message is too large");
    return this.ask(pluginId, "plugin-message", { tabId, message: args.message ?? null });
  }

  private injectContentScripts(tabId: string): void {
    const tab = this.engine.tabs.get(tabId);
    const url = tab?.url;
    const wc = this.engine.tabs.webContentsOf(tabId);
    if (!url || !wc || wc.isDestroyed()) return;
    if (tab.incognito) return;
    this.nonces.clear(tabId);
    if (!isWebContent(url)) return;
    for (const plugin of this.store.enabledPlugins()) {
      let nonce: string | null = null;
      for (const cs of plugin.manifest.contentScripts) {
        if (!cs.matches.some((p) => urlMatchesPattern(url, p))) continue;
        nonce ??= this.nonces.issue(tabId, plugin.manifest.id);
        for (const js of cs.js) {
          const file = this.store.resolveFile(plugin.manifest.id, js);
          if (!file) continue;
          let body: string;
          try {
            body = fs.readFileSync(file, "utf8");
          } catch {
            continue;
          }
          void wc.executeJavaScript(contentScriptWrapper(plugin.manifest.id, body, nonce)).catch(() => undefined);
        }
      }
    }
  }

  private authorize(pluginId: string, permission: PluginPermission): void {
    if (!this.store.hasPermission(pluginId, permission)) throw new Error(`permission not granted: ${permission}`);
  }

  private ordinaryWindow(label: string): { id: string; label: string } {
    const win = this.engine.windows.byLabel(label);
    if (!win) throw new Error(`no browser window ${label}`);
    if (win.incognito) throw new Error("not available in a private window");
    return { id: win.id, label: win.label };
  }

  private askChrome(windowLabel: string, event: string, payload: Record<string, unknown>): Promise<unknown> {
    const requestId = this.pending.newId();
    const answer = this.pending.wait(requestId, CHROME_OWNER, REPLY_TIMEOUT_MS, "the window did not answer in time");
    answer.catch(() => undefined);
    this.engine.emitTo(windowLabel, event, { ...payload, requestId });
    return answer;
  }

  private focusedWindowLabel(): string {
    const all = this.engine.windows.all();
    return (all.find((w) => w.base.isFocused()) ?? all[0])?.label ?? "main";
  }

  private async invoke(pluginId: string, cmd: string, a: Record<string, unknown>): Promise<unknown> {
    this.lastActive.set(pluginId, Date.now());
    switch (cmd) {
      case "plugin_get_tabs":
        this.authorize(pluginId, "tabs");
        return this.engine.tabs.all().filter((t) => !t.incognito);
      case "plugin_storage_get":
        this.authorize(pluginId, "storage");
        return this.store.storageGet(pluginId, str(a.key, 1000));
      case "plugin_storage_set": {
        this.authorize(pluginId, "storage");
        const key = str(a.key, 1000);
        this.store.storageSet(pluginId, key, a.value);
        this.engine.broadcast("plugin-storage-changed", { pluginId, key });
        return null;
      }
      case "plugin_bridge_reply":
        if (!this.pending.resolve(pluginId, str(a.requestId, 64), a.response ?? null)) console.debug(`plugin ${pluginId} replied to an unknown or unowned request`);
        return null;
      case "plugin_tabs_snapshot": {
        this.authorize(pluginId, "tabs_snapshot");
        const win = this.ordinaryWindow(str(a.windowLabel, 64));
        const scope = a.scope;
        if (scope !== "all" && scope !== "active") throw new Error('scope must be "all" or "active"');
        const reply = await this.askChrome(win.label, "plugin-tabs-snapshot", { scope });
        const live = new Set(this.engine.tabs.all().filter((t) => !t.incognito && this.engine.tabs.windowIdOf(t.id) === win.id).map((t) => t.id));
        const snapshot = sanitizeSnapshot(reply, (id) => live.has(id));
        this.ui.rememberSnapshot(pluginId, snapshot.tabs.map((t) => t.id));
        return snapshot;
      }
      case "plugin_tabs_close": {
        this.authorize(pluginId, "tabs_close");
        const win = this.ordinaryWindow(str(a.windowLabel, 64));
        const ids = (Array.isArray(a.ids) ? a.ids : []).filter((x): x is string => typeof x === "string" && this.engine.tabs.windowIdOf(x) === win.id);
        const accepted = this.ui.takeSnapshotIds(pluginId, ids);
        if (accepted.length === 0) return 0;
        this.engine.emitTo(win.label, "plugin-close-tabs", { ids: accepted });
        return accepted.length;
      }
      case "plugin_tabs_open": {
        this.authorize(pluginId, "tabs_open");
        const win = this.ordinaryWindow(str(a.windowLabel, 64));
        const { tabs, groups } = sanitizeOpen(a.tabs, a.groups);
        if (tabs.length === 0) throw new Error("no tab with an address that can be opened");
        this.engine.emitTo(win.label, "restore-stash", { tabs, groups });
        return tabs.length;
      }
      case "plugin_open_page": {
        this.authorize(pluginId, "ui");
        const win = this.ordinaryWindow(str(a.windowLabel, 64));
        if (!this.store.get(pluginId)?.manifest.ui?.page) throw new Error("this plugin declares no ui.page");
        this.engine.emitTo(win.label, "open-new-tab", { url: `browser://plugin/${pluginId}` });
        return null;
      }
      case "plugin_set_button": {
        this.authorize(pluginId, "ui");
        if (!this.store.get(pluginId)?.manifest.ui?.toolbarButton) throw new Error("this plugin declares no ui.toolbarButton");
        const opt = <T>(v: unknown, ok: (x: unknown) => x is T): T | null => (ok(v) ? v : null);
        this.ui.setButton(
          pluginId,
          opt(a.title, (x): x is string => typeof x === "string"),
          opt(a.disabled, (x): x is boolean => typeof x === "boolean"),
          opt(a.visible, (x): x is boolean => typeof x === "boolean"),
        );
        this.engine.broadcast("plugin-ui-changed", null);
        return null;
      }
      case "plugin_set_palette_items": {
        this.authorize(pluginId, "ui");
        const items = (Array.isArray(a.items) ? a.items : []).map((i) => rec(i)).map((i): PaletteItem => ({ id: String(i.id ?? ""), label: String(i.label ?? ""), sublabel: String(i.sublabel ?? "") }));
        this.ui.setPalette(pluginId, items);
        this.engine.broadcast("plugin-ui-changed", null);
        return null;
      }
      case "plugin_legacy_stashes":
        this.authorize(pluginId, "legacy_stashes");
        return this.services.legacyStashes();
      case "plugin_bookmarks_get":
        this.authorize(pluginId, "bookmarks_read");
        return this.services.bookmarks();
      case "plugin_bookmark_folders_get":
        this.authorize(pluginId, "bookmarks_read");
        return this.services.bookmarkFolders();
      case "plugin_bookmarks_add": {
        this.authorize(pluginId, "bookmarks_write");
        const url = webUrl(str(a.url, 10_000));
        const title = clipTitle(str(a.title, 10_000));
        this.services.bookmarkAdd(url, title === "" ? url : title);
        return null;
      }
      case "plugin_bookmarks_remove":
        this.authorize(pluginId, "bookmarks_write");
        return this.services.bookmarkRemove(str(a.url, 10_000));
      case "plugin_bookmarks_rename": {
        this.authorize(pluginId, "bookmarks_write");
        const title = clipTitle(str(a.title, 10_000));
        return title !== "" && this.services.bookmarkRename(str(a.url, 10_000), title);
      }
      case "plugin_history_search": {
        this.authorize(pluginId, "history_read");
        const limit = Math.min(MAX_HISTORY_RESULTS, Math.max(1, typeof a.limit === "number" ? Math.floor(a.limit) : DEFAULT_HISTORY_RESULTS));
        const query = typeof a.query === "string" ? [...a.query.trim()].slice(0, MAX_QUERY).join("") : "";
        return this.services.historySearch(query === "" ? undefined : query, limit);
      }
      case "plugin_history_remove":
        this.authorize(pluginId, "history_write");
        return this.services.historyRemove(str(a.url, 10_000));
      case "plugin_downloads_list":
        this.authorize(pluginId, "downloads_read");
        return this.services.downloads();
      case "plugin_downloads_control": {
        this.authorize(pluginId, "downloads_control");
        const action = a.action;
        if (action !== "pause" && action !== "resume" && action !== "cancel" && action !== "remove") throw new Error(`unknown download action "${String(action)}"`);
        const id = str(a.id, 64);
        if (!this.services.downloadExists(id)) return false;
        this.services.downloadControl(id, action);
        return true;
      }
      case "plugin_notify": {
        this.authorize(pluginId, "notifications");
        const body = [...str(a.body, 10_000).trim()].slice(0, MAX_NOTICE_BODY).join("");
        const title = [...str(a.title, 10_000).trim()].slice(0, MAX_NOTICE_TITLE).join("");
        if (title === "" && body === "") throw new Error("a notification needs a title or a message");
        if (!this.ui.allowNotice(pluginId, Date.now())) return false;
        const name = this.store.get(pluginId)?.manifest.name ?? pluginId;
        this.engine.emitTo(this.focusedWindowLabel(), "plugin-notify", { plugin: name, title, body });
        return true;
      }
      default:
        throw new Error(`unknown plugin command ${cmd}`);
    }
  }

  menuItems(info: { link: string; selection: string; page: string }, russian: boolean): { label: string; run: () => void }[] {
    const web = (u: string) => (u.startsWith("http://") || u.startsWith("https://") ? u : "");
    const link = web(info.link);
    const page = web(info.page);
    const selection = [...info.selection].slice(0, 1000).join("");
    const out: { label: string; run: () => void }[] = [];
    for (const plugin of this.store.enabledPlugins()) {
      if (!plugin.grantedPermissions.includes("ui") || !plugin.grantedPermissions.includes("context_menu")) continue;
      for (const item of plugin.manifest.ui?.contextMenu ?? []) {
        const applies = item.contexts.some((c) => c === "page" || (c === "link" && link !== "") || (c === "selection" && selection !== ""));
        if (!applies) continue;
        const title = (russian && item.titles.ru) || item.title;
        out.push({
          label: `${title} (${plugin.manifest.name})`,
          run: () => {
            this.runCommand(plugin.manifest.id, this.focusedWindowLabel(), item.command, selection === "" ? link : selection, { link, selection, pageUrl: page }).catch((e: unknown) => {
              console.warn(`plugin ${plugin.manifest.id} did not get its menu command:`, (e as Error).message);
            });
          },
        });
      }
    }
    return out;
  }

  isBackground(wc: WebContents): boolean {
    return this.pluginOf.has(wc.id);
  }
}
