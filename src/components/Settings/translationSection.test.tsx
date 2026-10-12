/**
 * The three different nothings the page-translation card can be showing.
 *
 * It used to render all of them as "Список языков загружается…" — a message
 * that never went away, because in the case people actually hit nothing was
 * loading at all: offline translation is a compile-time feature, and in a
 * build without it every one of these commands rejects. A card that says
 * "loading" forever is indistinguishable from a hung one.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TranslationSection } from "./TranslationSection";
import { FALLBACK_SETTINGS } from "../../hooks/useSettings";
import { listTranslationModels, translationCacheStats } from "../../lib/tauriApi";

vi.mock("../../lib/tauriApi", () => ({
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
  /** A build with no engine in it: the command is not registered, so the
   * call rejects. Say that, once, instead of pretending to work. */
  it("says the engine is missing rather than loading forever", async () => {
    vi.mocked(listTranslationModels).mockRejectedValue(new Error("command not found"));
    renderCard();

    await waitFor(() =>
      expect(screen.getByText(/isn't built into this copy/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Loading languages/i)).not.toBeInTheDocument();
    // Nothing to operate, so none of the controls are offered either.
    expect(screen.queryByText("Translate into")).not.toBeInTheDocument();
    expect(screen.queryByText("Downloaded languages")).not.toBeInTheDocument();
  });

  /** While the answer is genuinely still coming. */
  it("says it is loading only while it really is", () => {
    vi.mocked(listTranslationModels).mockReturnValue(new Promise(() => {}));
    renderCard();

    expect(screen.getByText(/Loading languages/i)).toBeInTheDocument();
    expect(screen.queryByText(/isn't built into this copy/i)).not.toBeInTheDocument();
  });

  /** An engine that answers, but has nothing to offer, is a third thing
   * again — and must not read as either of the other two. */
  it("distinguishes an empty answer from a missing one", async () => {
    vi.mocked(listTranslationModels).mockResolvedValue([]);
    renderCard();

    await waitFor(() =>
      expect(screen.getByText(/No languages are available/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Loading languages/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/isn't built into this copy/i)).not.toBeInTheDocument();
    // The controls exist here — there is an engine, it just knows nothing yet.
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
    // The undownloaded one is offered as a source to auto-translate from,
    // but is not claimed to be on disk.
    expect(screen.queryByText(/French → English/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "French" })).toBeInTheDocument();
  });
});
