import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TabSettings } from "./TabSettings";
import { SettingsCategoryContext } from "./SettingsCategoryContext";
import { SETTINGS_CATEGORIES } from "./categories";
import { FALLBACK_SETTINGS } from "../../hooks/useSettings";

vi.mock("../../lib/ipcApi", () => ({
  NEW_TAB_URL: "browser://newtab",
  clearBrowsingData: vi.fn(async () => {}),
  clearPageTextIndex: vi.fn(async () => 0),
  getSyncStatus: vi.fn(async () => null),
  makeDefaultBrowser: vi.fn(async () => true),
  getDefaultBrowser: vi.fn(async () => false),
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

function headingsOn(category: string): string[] {
  const view = render(
    <SettingsCategoryContext.Provider value={category}>
      <TabSettings settings={FALLBACK_SETTINGS} patchSettings={() => {}} />
    </SettingsCategoryContext.Provider>,
  );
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
