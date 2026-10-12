/**
 * The "Keyword engines" row on the Search page.
 *
 * Its Add button is disabled until the form describes an engine that can
 * actually be reached — a one-word keyword and an address with `%s` in it,
 * the same rules `normalize_engines` in src-tauri/src/settings/storage.rs
 * enforces on the way in. That part was right; what was missing is that a
 * refusing button said nothing about why, so a form filled in wrongly and a
 * broken button looked identical from the outside.
 *
 * These cases are the two ways it was actually hit: an address left empty
 * (the placeholder reads like a filled-in field), and a whole page address
 * pasted out of the address bar with no `%s` anywhere in it.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { TabSettings } from "./TabSettings";
import { SettingsCategoryContext } from "./SettingsCategoryContext";
import { FALLBACK_SETTINGS } from "../../hooks/useSettings";
import type { SettingsPatch } from "../../lib/tauriApi";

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
}));

/** The Search page, with the engines the settings already hold. */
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
    // The section's own label says "Keyword engines"; what must be absent
    // is a complaint about the empty fields.
    expect(screen.queryByText(/Give it a keyword/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Paste the search address/i)).not.toBeInTheDocument();
  });

  /** The first screenshot: keyword and name filled in, address still empty —
   * which looks filled in, because the placeholder is a whole URL. */
  it("asks for the address when only the keyword was filled in", async () => {
    const { keyword, label, add } = renderSearchPage();
    await userEvent.type(keyword, "w");
    await userEvent.type(label, "Wikipedia");

    expect(add).toBeDisabled();
    expect(screen.getByText(/Paste the search address/i)).toBeInTheDocument();
  });

  /** The second screenshot: a whole article address pasted in. */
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

  /** The address copied off a results page still has the query in it, so the
   * edit that makes it a template is one substitution — offered rather than
   * described. */
  it("offers to put %s where the pasted query was", async () => {
    const { keyword, template, add } = renderSearchPage();
    await userEvent.type(keyword, "w");
    await userEvent.type(template, "https://ru.wikipedia.org/w/index.php?search=tahoe");

    const fix = screen.getByRole("button", { name: /Use %s for/ });
    await userEvent.click(fix);

    expect(template).toHaveValue("https://ru.wikipedia.org/w/index.php?search=%s");
    expect(add).toBeEnabled();
  });

  /** An address with nothing that looks like a query — the article URL from
   * the screenshot — has no substitution to offer, so none is invented. */
  it("offers nothing when there is no query in the address", async () => {
    const { keyword, template } = renderSearchPage();
    await userEvent.type(keyword, "w");
    await userEvent.type(template, "https://ru.wikipedia.org/wiki/Tahoe");

    expect(screen.queryByRole("button", { name: /Use %s for/ })).not.toBeInTheDocument();
  });
});
