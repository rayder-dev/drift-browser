// @vitest-environment node
import type { ContextMenuParams } from "electron";
import { describe, expect, it } from "vitest";
import { modelOf, rowsOf, type MenuActions, type RowOrSeparator } from "./contextMenu";
import { tr } from "../ui/text";

const noop = () => undefined;
const actions: MenuActions = { copyText: noop, saveImage: noop, copyImage: noop, print: noop, goBack: noop, goForward: noop, reload: noop, replaceMisspelling: noop };
const params = { linkURL: "", selectionText: "", isEditable: false, mediaType: "none" as ContextMenuParams["mediaType"], srcURL: "", misspelledWord: "", dictionarySuggestions: [] as string[] };
const nav = { canGoBack: true, canGoForward: false };
const labels = (rows: RowOrSeparator[]) => rows.map((r) => (r === "separator" ? "-" : r.label));
const build = (p: Partial<typeof params>, russian = false) => rowsOf(modelOf({ ...params, ...p }, nav), russian, { x: 5, y: 6 }, actions);
type Row = Exclude<RowOrSeparator, "separator">;
const find = (rows: RowOrSeparator[], label: string) => rows.find((r): r is Row => r !== "separator" && r.label === label);

describe("context menu", () => {
  it("a bare page: navigation, saving and printing, reading mode and screenshot, inspect", () => {
    expect(labels(build({}))).toEqual([
      "Back", "Forward", "Reload", "-",
      "Save as…", "Print…", "Save as PDF…", "-",
      "Reading mode", "Take screenshot", "-",
      "Inspect",
    ]);
  });
  it("one of the browser's own pages: navigation only, no page tools and no inspector", () => {
    const own = (p: Partial<typeof params>) => labels(rowsOf(modelOf({ ...params, ...p }, nav), false, { x: 5, y: 6 }, actions, true));
    expect(own({})).toEqual(["Back", "Forward", "Reload"]);
    expect(own({ isEditable: true })).toEqual(["Undo", "Redo", "-", "Cut", "Copy", "Paste", "Select all"]);
  });
  it("back and forward are enabled only when they can go", () => {
    const rows = build({});
    expect(find(rows, "Back")?.enabled).toBe(true);
    expect(find(rows, "Forward")?.enabled).toBe(false);
  });
  it("a link offers the three ways to open it and copying its address", () => {
    expect(labels(build({ linkURL: "https://a.test/x" }))).toEqual(["Open link in new tab", "Open link in new window", "Open link in incognito window", "Copy link address", "-", "Inspect"]);
  });
  it("in a private tab a link opens privately, and the private window is not offered twice", () => {
    const rows = rowsOf(modelOf({ ...params, linkURL: "https://a.test/x" }, nav), false, { x: 5, y: 6 }, actions, false, true);
    expect(labels(rows)).toEqual(["Open link in new tab", "Open link in new window", "Copy link address", "-", "Inspect"]);
    expect(find(rows, "Open link in new window")?.action).toMatchObject({ payload: { mode: "incognito", incognito: true } });
    expect(find(rows, "Open link in new tab")?.action).toMatchObject({ payload: { mode: "tab", incognito: true } });
    expect(find(build({ linkURL: "https://a.test/x" }), "Open link in new window")?.action).toMatchObject({ payload: { mode: "window", incognito: false } });
  });
  it("a link that is not a web address is not offered for opening", () => {
    expect(labels(build({ linkURL: "javascript:alert(1)" }))).not.toContain("Open link in new tab");
    expect(labels(build({ linkURL: "file:///c:/x" }))).not.toContain("Open link in new tab");
  });
  it("a selection offers copy and a search for it, trimmed and shortened", () => {
    expect(labels(build({ selectionText: "  rust book  " }))).toEqual(["Copy", "Search the web for «rust book»", "-", "Inspect"]);
    expect(labels(build({ selectionText: "x".repeat(100) })).some((s) => s.endsWith("…»"))).toBe(true);
  });
  it("an editable field offers editing, not search", () => {
    expect(labels(build({ isEditable: true, selectionText: "abc" }))).toEqual(["Undo", "Redo", "-", "Cut", "Copy", "Paste", "Select all", "-", "Inspect"]);
  });
  it("cut and copy are off with nothing selected", () => {
    expect(find(build({ isEditable: true }), "Cut")?.enabled).toBe(false);
  });
  it("an image offers opening, copying and saving it", () => {
    expect(labels(build({ mediaType: "image", srcURL: "https://a.test/i.png" }))).toEqual(["Open image in new tab", "Copy image", "Copy image address", "Save image as…", "-", "Inspect"]);
  });
  it("a misspelled word leads with its suggestions", () => {
    expect(labels(build({ isEditable: true, misspelledWord: "teh", dictionarySuggestions: ["the", "ten"] })).slice(0, 3)).toEqual(["the", "ten", "-"]);
  });
  it("the menu never starts or ends with a separator or doubles one", () => {
    const cases: Partial<typeof params>[] = [{}, { linkURL: "https://a.test" }, { selectionText: "x" }, { isEditable: true }, { mediaType: "image", srcURL: "https://a.test/i.png" }];
    for (const p of cases) {
      const l = labels(build(p));
      expect(l[0]).not.toBe("-");
      expect(l.at(-1)).not.toBe("-");
      for (let i = 1; i < l.length; i++) expect(l[i] === "-" && l[i - 1] === "-").toBe(false);
    }
  });
  it("in Russian the strings the Rust build translated come out in Russian", () => {
    expect(labels(build({ linkURL: "https://a.test" }, true)).slice(0, 3)).toEqual(["Открыть ссылку в новой вкладке", "Открыть ссылку в новом окне", "Открыть ссылку в окне инкогнито"]);
    expect(tr(true, "Inspect")).toBe("Просмотреть код");
    expect(tr(true, "Back")).toBe("Назад");
    expect(tr(true, "a string with no translation")).toBe("a string with no translation");
  });
  it("Inspect carries where the click was", () => {
    const inspect = build({}).at(-1) as Row;
    expect(inspect.action).toEqual({ kind: "event", event: "open-insight", payload: { x: 5, y: 6 } });
  });
});
