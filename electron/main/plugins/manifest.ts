import { isPlainFileName } from "../lib/safeName";

export const PERMISSIONS = [
  "tabs",
  "active_tab",
  "storage",
  "network",
  "tabs_snapshot",
  "tabs_open",
  "tabs_close",
  "ui",
  "legacy_stashes",
  "bookmarks_read",
  "bookmarks_write",
  "history_read",
  "history_write",
  "downloads_read",
  "downloads_control",
  "notifications",
  "context_menu",
] as const;
export type PluginPermission = (typeof PERMISSIONS)[number];

export type RunAt = "document_start" | "document_end";
export type ButtonPlacement = "toolbar" | "tabsStart";
export type ButtonAction = "command" | "popup" | "view";
export type MenuContext = "page" | "link" | "selection" | "unknown";

export interface ContentScriptEntry {
  matches: string[];
  js: string[];
  runAt: RunAt;
}

export interface ToolbarButton {
  icon?: string | null;
  title: string;
  titles: Record<string, string>;
}

export interface ExtraButton {
  command: string;
  placement: ButtonPlacement;
  action: ButtonAction;
  icon?: string | null;
  title: string;
  titles: Record<string, string>;
}

export interface UiCommand {
  id: string;
  title: string;
  takesText: boolean;
  titles: Record<string, string>;
}

export interface ContextMenuItem {
  command: string;
  title: string;
  titles: Record<string, string>;
  contexts: MenuContext[];
}

export interface UiEntry {
  page?: string | null;
  toolbarButton?: ToolbarButton | null;
  extraButtons: ExtraButton[];
  commands: UiCommand[];
  contextMenu: ContextMenuItem[];
}

export interface PluginManifest {
  id: string;
  name: string;
  names: Record<string, string>;
  version: string;
  description: string;
  descriptions: Record<string, string>;
  author: string;
  minBrowserVersion?: string | null;
  permissions: PluginPermission[];
  background?: { script: string } | null;
  contentScripts: ContentScriptEntry[];
  icon?: string | null;
  ui?: UiEntry | null;
}

const MAX_UI_COMMANDS = 8;
const MAX_EXTRA_BUTTONS = 3;
const MAX_CONTEXT_MENU_ITEMS = 4;
const MAX_UI_TEXT = 80;
const MAX_TITLE_LANGUAGES = 4;
const MAX_DESCRIPTION = 300;

export function isValidId(id: string): boolean {
  return id.length > 0 && id.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(id);
}

export function isSafeRelativeFile(file: string): boolean {
  return isPlainFileName(file);
}

function isCommandId(id: string): boolean {
  return id.length > 0 && id.length <= 32 && /^[a-z0-9-]+$/.test(id);
}

function checkTexts(texts: Record<string, string>, what: string, max: number): void {
  const entries = Object.entries(texts);
  if (entries.length > MAX_TITLE_LANGUAGES) throw new Error(`${what} holds at most ${MAX_TITLE_LANGUAGES} languages`);
  for (const [language, text] of entries) {
    if (!/^[a-z-]{2,5}$/.test(language)) throw new Error(`"${language}" is not a language code`);
    if (text.trim() === "" || [...text].length > max) throw new Error(`${what} must be 1-${max} characters`);
  }
}

export function semverParts(v: string): [number, number, number] | null {
  const parts = v.trim().split(".");
  if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p))) return null;
  return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

export function isOlderVersion(candidate: string, installed: string): boolean {
  const c = semverParts(candidate);
  const i = semverParts(installed);
  return !!c && !!i && compare(c, i) < 0;
}

export function requiresNewerBrowser(raw: string, appVersion: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  const min = (value as { minBrowserVersion?: unknown } | null)?.minBrowserVersion;
  if (typeof min !== "string") return null;
  const m = semverParts(min);
  const a = semverParts(appVersion);
  return m && a && compare(a, m) >= 0 ? null : min;
}

export function isCompatibleWith(manifest: PluginManifest, appVersion: string): boolean {
  if (!manifest.minBrowserVersion) return true;
  const m = semverParts(manifest.minBrowserVersion);
  const a = semverParts(appVersion);
  return !!m && !!a && compare(a, m) >= 0;
}

function splitPattern(pattern: string): [string, string, string] | null {
  const at = pattern.indexOf("://");
  if (at < 0) return null;
  const scheme = pattern.slice(0, at);
  const rest = pattern.slice(at + 3);
  if (scheme === "" || rest === "") return null;
  const slash = rest.indexOf("/");
  return slash < 0 ? [scheme, rest, "/*"] : [scheme, rest.slice(0, slash), rest.slice(slash)];
}

export function isValidMatchPattern(pattern: string): boolean {
  const parts = splitPattern(pattern);
  if (!parts) return false;
  const [scheme, host] = parts;
  if (scheme !== "*" && scheme !== "http" && scheme !== "https") return false;
  if (host === "*") return true;
  const bare = host.startsWith("*.") ? host.slice(2) : host;
  return bare !== "" && !bare.includes("*") && !bare.includes("/");
}

function globMatches(text: string, pattern: string): boolean {
  const parts = pattern.split("*");
  const first = parts[0];
  if (!text.startsWith(first)) return false;
  let pos = first.length;
  const rest = parts.slice(1);
  if (rest.length === 0) return pos === text.length;
  for (let i = 0; i < rest.length; i++) {
    const seg = rest[i];
    if (i === rest.length - 1) return seg === "" || (text.length >= pos + seg.length && text.endsWith(seg));
    if (seg === "") continue;
    const at = text.indexOf(seg, pos);
    if (at < 0) return false;
    pos = at + seg.length;
  }
  return true;
}

export function urlMatchesPattern(url: string, pattern: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const parts = splitPattern(pattern);
  if (!parts) return false;
  const [schemePat, hostPatRaw, pathPat] = parts;
  const scheme = parsed.protocol.replace(/:$/, "");
  const schemeOk = schemePat === "*" ? scheme === "http" || scheme === "https" : schemePat.toLowerCase() === scheme.toLowerCase();
  if (!schemeOk || parsed.hostname === "") return false;
  const host = parsed.hostname.toLowerCase();
  const hostPat = hostPatRaw.toLowerCase();
  const hostOk = hostPat === "*" ? true : hostPat.startsWith("*.") ? host === hostPat.slice(2) || host.endsWith(`.${hostPat.slice(2)}`) : host === hostPat;
  if (!hostOk) return false;
  return globMatches(parsed.pathname + parsed.search, pathPat);
}

function stringMap(v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new Error("expected a table of texts");
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val !== "string") throw new Error("expected text");
    out[k] = val;
  }
  return out;
}

function text(v: unknown, field: string, required: boolean): string {
  if (v === undefined || v === null) {
    if (required) throw new Error(`invalid plugin.json: missing ${field}`);
    return "";
  }
  if (typeof v !== "string") throw new Error(`invalid plugin.json: ${field} must be text`);
  return v;
}

function optText(v: unknown, field: string): string | null {
  return v === undefined || v === null ? null : text(v, field, true);
}

function list(v: unknown, field: string): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error(`invalid plugin.json: ${field} must be a list`);
  return v;
}

function obj(v: unknown, field: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`invalid plugin.json: ${field} must be an object`);
  return v as Record<string, unknown>;
}

function parseUi(raw: unknown): UiEntry {
  const ui = obj(raw, "ui");
  const button = ui.toolbarButton == null ? null : obj(ui.toolbarButton, "ui.toolbarButton");
  return {
    page: optText(ui.page, "ui.page"),
    toolbarButton: button && { icon: optText(button.icon, "icon"), title: text(button.title, "ui.toolbarButton.title", true), titles: stringMap(button.titles) },
    extraButtons: list(ui.extraButtons, "ui.extraButtons").map((b) => {
      const o = obj(b, "ui.extraButtons[]");
      const placement = o.placement === "tabsStart" ? "tabsStart" : "toolbar";
      const action = o.action === "popup" || o.action === "view" ? o.action : "command";
      return { command: text(o.command, "command", true), placement, action, icon: optText(o.icon, "icon"), title: text(o.title, "title", true), titles: stringMap(o.titles) };
    }),
    commands: list(ui.commands, "ui.commands").map((c) => {
      const o = obj(c, "ui.commands[]");
      return { id: text(o.id, "id", true), title: text(o.title, "title", true), takesText: o.takesText === true, titles: stringMap(o.titles) };
    }),
    contextMenu: list(ui.contextMenu, "ui.contextMenu").map((c) => {
      const o = obj(c, "ui.contextMenu[]");
      const contexts = list(o.contexts, "contexts").map((x): MenuContext => (x === "page" || x === "link" || x === "selection" ? x : "unknown"));
      return { command: text(o.command, "command", true), title: text(o.title, "title", true), titles: stringMap(o.titles), contexts };
    }),
  };
}

export function parseManifest(raw: string): PluginManifest {
  let value: unknown;
  try {
    value = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new Error(`invalid plugin.json: ${(e as Error).message}`);
  }
  const m = obj(value, "plugin.json");
  const permissions = list(m.permissions, "permissions").map((p) => {
    if (typeof p !== "string" || !(PERMISSIONS as readonly string[]).includes(p)) throw new Error(`invalid plugin.json: unknown permission ${JSON.stringify(p)}`);
    return p as PluginPermission;
  });
  const background = m.background == null ? null : { script: text(obj(m.background, "background").script, "background.script", true) };
  return {
    id: text(m.id, "id", true),
    name: text(m.name, "name", true),
    names: stringMap(m.names),
    version: text(m.version, "version", true),
    description: text(m.description, "description", false),
    descriptions: stringMap(m.descriptions),
    author: text(m.author, "author", false),
    minBrowserVersion: optText(m.minBrowserVersion, "minBrowserVersion"),
    permissions,
    background,
    contentScripts: list(m.contentScripts, "contentScripts").map((c) => {
      const o = obj(c, "contentScripts[]");
      return {
        matches: list(o.matches, "matches").map((x) => text(x, "matches[]", true)),
        js: list(o.js, "js").map((x) => text(x, "js[]", true)),
        runAt: o.runAt === "document_start" ? "document_start" : "document_end",
      };
    }),
    icon: optText(m.icon, "icon"),
    ui: m.ui == null ? null : parseUi(m.ui),
  };
}

function validateUi(m: PluginManifest, ui: UiEntry): void {
  if (!m.permissions.includes("ui")) throw new Error('"ui" needs the "ui" permission');
  const file = (name: string | null | undefined, what: string) => {
    if (name != null && !isSafeRelativeFile(name)) throw new Error(`${what} "${name}" must be a plain file name inside the plugin directory`);
  };
  if (ui.page != null && (!isSafeRelativeFile(ui.page) || !ui.page.endsWith(".html"))) {
    throw new Error(`ui.page "${ui.page}" must be a plain .html file name inside the plugin directory`);
  }
  const title = (t: string, what: string) => {
    if (t.trim() === "" || [...t].length > MAX_UI_TEXT) throw new Error(`${what} must be 1-80 characters`);
  };
  if (ui.toolbarButton) {
    title(ui.toolbarButton.title, "ui.toolbarButton.title");
    checkTexts(ui.toolbarButton.titles, "titles", MAX_UI_TEXT);
    file(ui.toolbarButton.icon, "ui.toolbarButton.icon");
  }
  if (ui.extraButtons.length > MAX_EXTRA_BUTTONS) throw new Error(`ui.extraButtons holds at most ${MAX_EXTRA_BUTTONS} entries`);
  for (const b of ui.extraButtons) {
    if (!ui.commands.some((c) => c.id === b.command)) throw new Error(`ui.extraButtons command "${b.command}" is not one of ui.commands`);
    if (b.action !== "command" && !ui.page) throw new Error("an extraButtons popup or view needs ui.page");
    title(b.title, "ui.extraButtons titles");
    checkTexts(b.titles, "titles", MAX_UI_TEXT);
    file(b.icon, "ui.extraButtons icon");
  }
  if (ui.commands.length > MAX_UI_COMMANDS) throw new Error(`ui.commands holds at most ${MAX_UI_COMMANDS} entries`);
  const seen = new Set<string>();
  for (const c of ui.commands) {
    if (!isCommandId(c.id)) throw new Error(`ui command id "${c.id}" must be 1-32 characters of [a-z0-9-]`);
    if (seen.has(c.id)) throw new Error(`ui command id "${c.id}" is used twice`);
    seen.add(c.id);
    title(c.title, "ui command titles");
    checkTexts(c.titles, "titles", MAX_UI_TEXT);
  }
  if (ui.contextMenu.length > 0 && !m.permissions.includes("context_menu")) throw new Error('"ui.contextMenu" needs the "context_menu" permission');
  if (ui.contextMenu.length > MAX_CONTEXT_MENU_ITEMS) throw new Error(`ui.contextMenu holds at most ${MAX_CONTEXT_MENU_ITEMS} entries`);
  for (const item of ui.contextMenu) {
    if (!ui.commands.some((c) => c.id === item.command)) throw new Error(`ui.contextMenu command "${item.command}" is not one of ui.commands`);
    title(item.title, "ui.contextMenu titles");
    checkTexts(item.titles, "titles", MAX_UI_TEXT);
    const known = item.contexts.filter((c) => c !== "unknown");
    if (item.contexts.length === 0 || new Set(known).size !== known.length) {
      throw new Error("ui.contextMenu contexts must list each of page, link, selection at most once, and at least one");
    }
  }
}

export function validateManifest(m: PluginManifest): void {
  if (!isValidId(m.id)) throw new Error("plugin id must be 1-64 characters of [a-zA-Z0-9-_]");
  if (m.name.trim() === "") throw new Error("plugin name must not be empty");
  checkTexts(m.names, "names", MAX_UI_TEXT);
  checkTexts(m.descriptions, "descriptions", MAX_DESCRIPTION);
  if (!semverParts(m.version)) throw new Error(`plugin version "${m.version}" is not valid semver`);
  if (!m.background && m.contentScripts.length === 0) throw new Error("plugin must declare a background script or at least one content script");
  if (m.background && !isSafeRelativeFile(m.background.script)) {
    throw new Error(`background.script "${m.background.script}" must be a plain file name inside the plugin directory`);
  }
  if (m.icon != null && !isSafeRelativeFile(m.icon)) throw new Error(`icon "${m.icon}" must be a plain file name inside the plugin directory`);
  if (m.ui) validateUi(m, m.ui);
  for (const cs of m.contentScripts) {
    if (cs.matches.length === 0) throw new Error("each contentScripts entry needs at least one match pattern");
    for (const p of cs.matches) {
      if (!isValidMatchPattern(p)) {
        throw new Error(`match pattern "${p}" must look like "*://*.example.com/*" (scheme *|http|https, host * or *.suffix or a literal name)`);
      }
    }
    if (cs.js.length === 0) throw new Error("each contentScripts entry needs at least one js file");
    for (const js of cs.js) {
      if (!isSafeRelativeFile(js)) throw new Error(`contentScripts js entry "${js}" must be a plain file name inside the plugin directory`);
    }
  }
}
