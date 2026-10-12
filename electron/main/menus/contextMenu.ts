import { Menu, clipboard, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { isWebContent } from "../lib/urlPolicy";
import type { SettingsStore } from "../settings/settings";
import { tr } from "../ui/text";

/** What the menu offers for a right-click, from what was under the pointer. Pure, so it can be tested. */
export interface MenuModel {
  link: string;
  selection: string;
  editable: boolean;
  imageUrl: string;
  misspelled: { word: string; suggestions: string[] } | null;
  canGoBack: boolean;
  canGoForward: boolean;
}

export function modelOf(
  params: Pick<ContextMenuParams, "linkURL" | "selectionText" | "isEditable" | "mediaType" | "srcURL" | "misspelledWord" | "dictionarySuggestions">,
  nav: { canGoBack: boolean; canGoForward: boolean },
): MenuModel {
  const web = (u: string) => (isWebContent(u) ? u : "");
  return {
    link: web(params.linkURL),
    selection: params.selectionText.trim().slice(0, 1000),
    editable: params.isEditable,
    imageUrl: params.mediaType === "image" ? web(params.srcURL) : "",
    misspelled: params.misspelledWord ? { word: params.misspelledWord, suggestions: params.dictionarySuggestions ?? [] } : null,
    ...nav,
  };
}

type Action =
  | { kind: "event"; event: string; payload: unknown }
  | { kind: "role"; role: NonNullable<MenuItemConstructorOptions["role"]> }
  | { kind: "do"; run: () => void };

interface Row {
  label: string;
  action?: Action;
  enabled?: boolean;
}
export type RowOrSeparator = Row | "separator";

export interface MenuActions {
  copyText: (t: string) => void;
  saveImage: () => void;
  copyImage: () => void;
  print: () => void;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  replaceMisspelling: (w: string) => void;
}

/** The rows of the menu, in order. Text is in the interface language. */
export function rowsOf(m: MenuModel, russian: boolean, inspectAt: { x: number; y: number }, actions: MenuActions): RowOrSeparator[] {
  const t = (s: string) => tr(russian, s);
  const rows: RowOrSeparator[] = [];
  const sep = () => {
    if (rows.length > 0 && rows.at(-1) !== "separator") rows.push("separator");
  };
  if (m.misspelled) {
    if (m.misspelled.suggestions.length === 0) rows.push({ label: t("No suggestions"), enabled: false });
    for (const s of m.misspelled.suggestions.slice(0, 5)) rows.push({ label: s, action: { kind: "do", run: () => actions.replaceMisspelling(s) } });
    sep();
  }
  if (m.link) {
    rows.push({ label: t("Open link in new tab"), action: { kind: "event", event: "context-open-link", payload: { url: m.link, mode: "tab" } } });
    rows.push({ label: t("Open link in new window"), action: { kind: "event", event: "context-open-link", payload: { url: m.link, mode: "window" } } });
    rows.push({ label: t("Open link in incognito window"), action: { kind: "event", event: "context-open-link", payload: { url: m.link, mode: "incognito" } } });
    rows.push({ label: t("Copy link address"), action: { kind: "do", run: () => actions.copyText(m.link) } });
    sep();
  }
  if (m.imageUrl) {
    rows.push({ label: t("Open image in new tab"), action: { kind: "event", event: "context-open-link", payload: { url: m.imageUrl, mode: "tab" } } });
    rows.push({ label: t("Copy image"), action: { kind: "do", run: actions.copyImage } });
    rows.push({ label: t("Copy image address"), action: { kind: "do", run: () => actions.copyText(m.imageUrl) } });
    rows.push({ label: t("Save image as…"), action: { kind: "do", run: actions.saveImage } });
    sep();
  }
  if (m.editable) {
    rows.push({ label: t("Undo"), action: { kind: "role", role: "undo" } });
    rows.push({ label: t("Redo"), action: { kind: "role", role: "redo" } });
    sep();
    rows.push({ label: t("Cut"), action: { kind: "role", role: "cut" }, enabled: m.selection !== "" });
    rows.push({ label: t("Copy"), action: { kind: "role", role: "copy" }, enabled: m.selection !== "" });
    rows.push({ label: t("Paste"), action: { kind: "role", role: "paste" } });
    rows.push({ label: t("Select all"), action: { kind: "role", role: "selectAll" } });
    sep();
  } else if (m.selection) {
    rows.push({ label: t("Copy"), action: { kind: "role", role: "copy" } });
    const shown = m.selection.replace(/\n/g, " ");
    rows.push({ label: `${t("Search the web for")} «${shown.length > 40 ? `${shown.slice(0, 40)}…` : shown}»`, action: { kind: "event", event: "context-search", payload: { text: m.selection } } });
    sep();
  }
  if (!m.link && !m.imageUrl && !m.editable && !m.selection) {
    rows.push({ label: t("Back"), action: { kind: "do", run: actions.goBack }, enabled: m.canGoBack });
    rows.push({ label: t("Forward"), action: { kind: "do", run: actions.goForward }, enabled: m.canGoForward });
    rows.push({ label: t("Reload"), action: { kind: "do", run: actions.reload } });
    sep();
    rows.push({ label: t("Print…"), action: { kind: "do", run: actions.print } });
    sep();
  }
  sep();
  rows.push({ label: t("Inspect"), action: { kind: "event", event: "open-insight", payload: inspectAt } });
  return rows;
}

/** Replaces the engine's right-click menu on web pages with the browser's own. */
export function installContextMenu(engine: BrowserEngine, settings: SettingsStore): void {
  engine.tabs.onView((wc: WebContents) => {
    wc.on("context-menu", (_e, params) => {
      const win = engine.windowOf(wc);
      if (!win) return;
      const nav = { canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward() };
      const model = modelOf(params, nav);
      const russian = settings.resolvedUiLanguage() === "ru";
      const rows = rowsOf(model, russian, { x: params.x, y: params.y }, {
        copyText: (text) => void clipboard.writeText(text),
        saveImage: () => wc.downloadURL(params.srcURL),
        copyImage: () => wc.copyImageAt(params.x, params.y),
        print: () => wc.print(),
        goBack: () => wc.navigationHistory.goBack(),
        goForward: () => wc.navigationHistory.goForward(),
        reload: () => wc.reload(),
        replaceMisspelling: (w) => wc.replaceMisspelling(w),
      });
      const template: MenuItemConstructorOptions[] = rows.map((r) => {
        if (r === "separator") return { type: "separator" };
        const a = r.action;
        const item: MenuItemConstructorOptions = { label: r.label, enabled: r.enabled !== false };
        if (a?.kind === "role") item.role = a.role;
        if (a?.kind === "do") item.click = a.run;
        if (a?.kind === "event") item.click = () => win.send(a.event, a.payload);
        return item;
      });
      const bounds = win.pageBounds();
      Menu.buildFromTemplate(template).popup({ window: win.base, x: Math.round(bounds.x + params.x), y: Math.round(bounds.y + params.y) });
    });
  });
}
