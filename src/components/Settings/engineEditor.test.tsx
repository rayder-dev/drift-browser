import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { TabSettings } from "./TabSettings";
import { SettingsCategoryContext } from "./SettingsCategoryContext";
import { FALLBACK_SETTINGS } from "../../hooks/useSettings";
import type { SettingsPatch } from "../../lib/ipcApi";

vi.mock("../../lib/ipcApi", () => ({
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
}));

function renderSearchPage(patch: (p: SettingsPatch) => void = () => {}) {
  render(
    <SettingsCategoryContext.Provider value="search">
      <TabSettings settings={FALLBACK_SETTINGS} patchSettings={patch} />
    </SettingsCategoryContext.Provider>,
  );
  const keyword = screen.getByPlaceholderText("w");
  const label = screen.getByPlaceholderText("Wikipedia");
  const template = screen.getByPlaceholderText("https://en.wikipedia.org/w/index.php?search=%s");
  const add = screen.getByRole("button", { name: /^Add$/ });
  return { keyword, label, template, add };
}

describe("adding a keyword engine", () => {
  it("says nothing at all about a form nobody has touched", () => {
    const { add } = renderSearchPage();
    expect(add).toBeDisabled();
    expect(screen.queryByText(/Give it a keyword/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Paste the search address/i)).not.toBeInTheDocument();
  });

  it("asks for the address when only the keyword was filled in", async () => {
    const { keyword, label, add } = renderSearchPage();
    await userEvent.type(keyword, "w");
    await userEvent.type(label, "Wikipedia");

    expect(add).toBeDisabled();
    expect(screen.getByText(/Paste the search address/i)).toBeInTheDocument();
  });

  it("explains what is missing from an address with no %s", async () => {
    const { keyword, template, add } = renderSearchPage();
    await userEvent.type(keyword, "w");
    await userEvent.type(template, "https://ru.wikipedia.org/wiki/Tahoe");

    expect(add).toBeDisabled();
    expect(screen.getByText(/needs %s where the query goes/i)).toBeInTheDocument();
  });

  it("refuses a keyword with a space in it, and says so", async () => {
    const { keyword, template, add } = renderSearchPage();
    await userEvent.type(keyword, "my wiki");
    await userEvent.type(template, "https://example.com/?q=%s");

    expect(add).toBeDisabled();
    expect(screen.getByText(/one word/i)).toBeInTheDocument();
  });

  it("enables Add once the keyword and the %s are both there", async () => {
    const { keyword, template, add } = renderSearchPage();
    await userEvent.type(keyword, "w");
    await userEvent.type(template, "https://en.wikipedia.org/w/index.php?search=%s");

    expect(add).toBeEnabled();
    expect(screen.queryByText(/needs %s/i)).not.toBeInTheDocument();
  });

  it("saves the engine, lowercasing the keyword", async () => {
    const patch = vi.fn();
    const { keyword, label, template, add } = renderSearchPage(patch);
    await userEvent.type(keyword, "W");
    await userEvent.type(label, "Wikipedia");
    await userEvent.type(template, "https://en.wikipedia.org/w/index.php?search=%s");
    await userEvent.click(add);

    expect(patch).toHaveBeenCalledWith({
      customEngines: [
        {
          keyword: "w",
          label: "Wikipedia",
          urlTemplate: "https://en.wikipedia.org/w/index.php?search=%s",
        },
      ],
    });
  });

  it("offers to put %s where the pasted query was", async () => {
    const { keyword, template, add } = renderSearchPage();
    await userEvent.type(keyword, "w");
    await userEvent.type(template, "https://ru.wikipedia.org/w/index.php?search=tahoe");

    const fix = screen.getByRole("button", { name: /Use %s for/ });
    await userEvent.click(fix);

    expect(template).toHaveValue("https://ru.wikipedia.org/w/index.php?search=%s");
    expect(add).toBeEnabled();
  });

  it("offers nothing when there is no query in the address", async () => {
    const { keyword, template } = renderSearchPage();
    await userEvent.type(keyword, "w");
    await userEvent.type(template, "https://ru.wikipedia.org/wiki/Tahoe");

    expect(screen.queryByRole("button", { name: /Use %s for/ })).not.toBeInTheDocument();
  });
});
