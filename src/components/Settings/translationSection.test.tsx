import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TranslationSection } from "./TranslationSection";
import { FALLBACK_SETTINGS } from "../../hooks/useSettings";
import { listTranslationModels, translationCacheStats } from "../../lib/ipcApi";

vi.mock("../../lib/ipcApi", () => ({
  listTranslationModels: vi.fn(),
  translationCacheStats: vi.fn(),
  removeTranslationModel: vi.fn(async () => {}),
  clearTranslationCache: vi.fn(async () => {}),
}));

function renderCard() {
  render(<TranslationSection settings={FALLBACK_SETTINGS} patchSettings={() => {}} />);
}

beforeEach(() => {
  vi.mocked(translationCacheStats).mockRejectedValue(new Error("no engine"));
});

describe("the page translation card", () => {
  it("says the engine is missing rather than loading forever", async () => {
    vi.mocked(listTranslationModels).mockRejectedValue(new Error("command not found"));
    renderCard();

    await waitFor(() =>
      expect(screen.getByText(/list of languages could not be read/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Loading languages/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Translate into")).not.toBeInTheDocument();
    expect(screen.queryByText("Downloaded languages")).not.toBeInTheDocument();
  });

  it("says it is loading only while it really is", () => {
    vi.mocked(listTranslationModels).mockReturnValue(new Promise(() => {}));
    renderCard();

    expect(screen.getByText(/Loading languages/i)).toBeInTheDocument();
    expect(screen.queryByText(/list of languages could not be read/i)).not.toBeInTheDocument();
  });

  it("distinguishes an empty answer from a missing one", async () => {
    vi.mocked(listTranslationModels).mockResolvedValue([]);
    renderCard();

    await waitFor(() =>
      expect(screen.getByText(/No languages are available/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Loading languages/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/list of languages could not be read/i)).not.toBeInTheDocument();
    expect(screen.getByText("Downloaded languages")).toBeInTheDocument();
  });

  it("lists what is downloaded, in English", async () => {
    vi.mocked(listTranslationModels).mockResolvedValue([
      { from: "de", to: "en", downloaded: true, sizeBytes: 21_000_000 },
      { from: "fr", to: "en", downloaded: false, sizeBytes: 19_000_000 },
    ]);
    renderCard();

    await waitFor(() => expect(screen.getByText(/German → English/)).toBeInTheDocument());
    expect(screen.getByText("21 MB")).toBeInTheDocument();
    expect(screen.queryByText(/French → English/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "French" })).toBeInTheDocument();
  });
});
