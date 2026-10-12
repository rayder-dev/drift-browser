/**
 * The settings sidebar's split: which cards belong to which page.
 *
 * Settings is one 2000-line file of cards, each wrapped in a `Group` naming
 * the page it belongs to. Nothing about that arrangement is checked by the
 * compiler — a card wrapped in the wrong id, or in none at all, renders
 * perfectly well and simply cannot be found by anyone looking for it. So
 * what is asserted here is the property the sidebar depends on: every page
 * shows something, every card is on exactly one page, and no card is
 * reachable from a page it does not belong to.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TabSettings } from "./TabSettings";
import { SettingsCategoryContext } from "./SettingsCategoryContext";
import { SETTINGS_CATEGORIES } from "./categories";
import { FALLBACK_SETTINGS } from "../../hooks/useSettings";

// Every card that talks to Rust is on some page, so the whole module is
// stood in for rather than the handful of calls one page happens to make.
vi.mock("../../lib/tauriApi", () => ({
  NEW_TAB_URL: "browser://newtab",
  clearBrowsingData: vi.fn(async () => {}),
  clearPageTextIndex: vi.fn(async () => 0),
  getSyncStatus: vi.fn(async () => null),
  makeDefaultBrowser: vi.fn(async () => true),
  pickDownloadDir: vi.fn(async () => null),
  pickSyncFolder: vi.fn(async () => null),
  syncNow: vi.fn(async () => null),
  translationCacheStats: vi.fn(async () => null),
  clearTranslationCache: vi.fn(async () => {}),
  listTranslationModels: vi.fn(async () => []),
  removeTranslationModel: vi.fn(async () => {}),
  exportProfileBackup: vi.fn(async () => null),
  inspectProfileBackup: vi.fn(async () => null),
  profileBackupSummary: vi.fn(async () => null),
  restoreProfileBackup: vi.fn(async () => null),
  getAppLockStatus: vi.fn(async () => ({ enabled: false, unlocked: true })),
  setAppLockPassword: vi.fn(async () => {}),
}));

/** The section headings visible on one page of the sidebar. */
function headingsOn(category: string): string[] {
  const view = render(
    <SettingsCategoryContext.Provider value={category}>
      <TabSettings settings={FALLBACK_SETTINGS} patchSettings={() => {}} />
    </SettingsCategoryContext.Provider>,
  );
  // The cards' own headings, which are what the eye lands on — every card
  // has exactly one.
  const headings = Array.from(
    view.container.querySelectorAll("[class*='sectionTitle']"),
    (node) => node.textContent?.trim() ?? "",
  );
  view.unmount();
  return headings;
}

describe("the settings sidebar", () => {
  it("gives every page in the sidebar something to show", () => {
    for (const category of SETTINGS_CATEGORIES) {
      expect(headingsOn(category.id), `nothing on the ${category.id} page`).not.toHaveLength(0);
    }
  });

  it("files every card on exactly one page", () => {
    const seen = new Map<string, string>();
    for (const category of SETTINGS_CATEGORIES) {
      for (const heading of headingsOn(category.id)) {
        const alreadyOn = seen.get(heading);
        expect(alreadyOn, `"${heading}" is on both ${alreadyOn} and ${category.id}`).toBeUndefined();
        seen.set(heading, category.id);
      }
    }
    // A card that lost its wrapper would be on no page at all, and the two
    // assertions above would both still pass — this is what catches it.
    expect(seen.size).toBeGreaterThanOrEqual(14);
  });

  it("puts the tab cards together, away from the startup ones", () => {
    const tabs = headingsOn("tabs");
    expect(tabs).toContain("Tabs");
    expect(tabs).toContain("Tab Previews");
    expect(tabs).toContain("Sleeping Tabs");
    expect(tabs).toContain("Tab budgets");
    expect(tabs).not.toContain("Startup & Homepage");
  });

  /** The point of splitting the wall up: a page renders its own cards and
   * nothing else, rather than hiding the rest with CSS. */
  it("does not render the cards of other pages at all", () => {
    render(
      <SettingsCategoryContext.Provider value="downloads">
        <TabSettings settings={FALLBACK_SETTINGS} patchSettings={() => {}} />
      </SettingsCategoryContext.Provider>,
    );
    expect(screen.queryByText("Block third-party cookies")).not.toBeInTheDocument();
    expect(screen.getByText("Downloads")).toBeInTheDocument();
  });
});
