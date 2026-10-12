import { describe, expect, it } from "vitest";
import { adoptCreatedTab, isPendingTabId, makePendingTab, settlePendingTab } from "./pendingTabs";
import { NEW_TAB_URL, TabInfo } from "./tauriApi";

const tab = (id: string, extra: Partial<TabInfo> = {}): TabInfo => ({
  id,
  url: "https://example.com/",
  title: "Example",
  incognito: false,
  ...extra,
});

describe("makePendingTab", () => {
  it("is recognisably pending and looks like a New Tab", () => {
    const p = makePendingTab(undefined, false);
    expect(isPendingTabId(p.id)).toBe(true);
    expect(p.url).toBe(NEW_TAB_URL);
    expect(p.title).toBe("New Tab");
    expect(isPendingTabId("12")).toBe(false);
  });

  it("gives every placeholder its own id", () => {
    expect(makePendingTab(undefined, false).id).not.toBe(makePendingTab(undefined, false).id);
  });
});

describe("settlePendingTab", () => {
  it("puts the real tab where the placeholder was and keeps its render key", () => {
    const p = makePendingTab(undefined, false);
    const out = settlePendingTab([tab("1"), p, tab("2")], p.id, tab("7"));
    expect(out.map((t) => t.id)).toEqual(["1", "7", "2"]);
    expect(out[1].renderKey).toBe(p.id);
  });

  /** create_tab broadcasts `tab-created` before it returns, so the real tab
   * may already be in the strip by the time the call resolves. */
  it("just drops the placeholder when the real tab already arrived", () => {
    const p = makePendingTab(undefined, false);
    const out = settlePendingTab([tab("1"), p, tab("7")], p.id, tab("7"));
    expect(out.map((t) => t.id)).toEqual(["1", "7"]);
  });

  it("appends the real tab if its placeholder is already gone", () => {
    const out = settlePendingTab([tab("1")], "pending-x", tab("7"));
    expect(out.map((t) => t.id)).toEqual(["1", "7"]);
  });
});

describe("adoptCreatedTab", () => {
  it("replaces the waiting placeholder rather than adding a second tab", () => {
    const p = makePendingTab(undefined, false);
    const out = adoptCreatedTab([tab("1"), p], tab("7"));
    expect(out.map((t) => t.id)).toEqual(["1", "7"]);
    expect(out[1].renderKey).toBe(p.id);
  });

  it("appends a tab nobody was waiting for", () => {
    expect(adoptCreatedTab([tab("1")], tab("7")).map((t) => t.id)).toEqual(["1", "7"]);
  });

  it("ignores a tab that is already in the strip", () => {
    const prev = [tab("1"), tab("7")];
    expect(adoptCreatedTab(prev, tab("7"))).toBe(prev);
  });

  /** An incognito placeholder must not be claimed by a regular tab created
   * at the same moment (or the reverse) — the strip would show the wrong
   * icon until the other call resolved. */
  it("only adopts a placeholder of the same kind", () => {
    const p = makePendingTab(undefined, true);
    const out = adoptCreatedTab([p], tab("7"));
    expect(out.map((t) => t.id)).toEqual([p.id, "7"]);
  });
});
