/**
 * Deleting a row of the history page.
 *
 * The point of the test is the distinction the store makes: the page lists
 * one line per *visit*, so deleting a line must take that line and leave the
 * other visits to the same page alone. The address bar's "remove suggestion"
 * is the other operation — it takes every visit — and confusing the two is
 * the mistake worth guarding against, because both are reachable from a
 * function called "remove history…".
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryPage } from "./HistoryPage";
import { getHistory, removeHistoryVisit } from "../lib/tauriApi";

const NOW = Date.now();

/** Two visits to one page, plus another page, all today. */
const ENTRIES = [
  { url: "https://example.com/a", title: "First visit", visitedAt: NOW - 60_000 },
  { url: "https://example.com/a", title: "Second visit", visitedAt: NOW - 30_000 },
  { url: "https://other.example/", title: "Somewhere else", visitedAt: NOW - 10_000 },
];

vi.mock("../hooks/useTheme", () => ({ useTheme: () => ({}) }));

vi.mock("../lib/tauriApi", () => ({
  getHistory: vi.fn(async () => ENTRIES),
  clearHistory: vi.fn(async () => {}),
  exportHistory: vi.fn(async () => {}),
  importHistory: vi.fn(async () => 0),
  removeHistoryVisit: vi.fn(async () => true),
}));

/** The delete buttons, in the order the rows are listed. */
function removeButtons() {
  return screen.getAllByRole("button", { name: /^Remove / });
}

beforeEach(() => {
  vi.mocked(removeHistoryVisit).mockClear();
});

describe("the history page", () => {
  it("offers a delete on every row", async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(removeButtons()).toHaveLength(3));
  });

  it("deletes the visit that was clicked, not the page", async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(removeButtons()).toHaveLength(3));

    // The second row: the same page as the first, at a different time.
    await userEvent.click(removeButtons()[1]);

    expect(removeHistoryVisit).toHaveBeenCalledTimes(1);
    expect(removeHistoryVisit).toHaveBeenCalledWith(ENTRIES[1].url, ENTRIES[1].visitedAt);
  });

  /** The row goes at once rather than after a round trip — otherwise the
   * first click looks like it failed and invites a second one, on a row that
   * is already on its way out. */
  it("takes the row off the list without waiting for the answer", async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(removeButtons()).toHaveLength(3));

    await userEvent.click(removeButtons()[1]);

    await waitFor(() => expect(removeButtons()).toHaveLength(2));
    // The other visit to the same page is still listed.
    expect(screen.getByText("First visit")).toBeInTheDocument();
    expect(screen.getByText("Somewhere else")).toBeInTheDocument();
    expect(screen.queryByText("Second visit")).not.toBeInTheDocument();
  });

  /** History has no length limit, so the page reads it a page at a time: more
   * is asked for as the end of the list comes into view, from where the last
   * answer stopped, and no more once an answer comes back short. */
  it("reads the next page when the end of the list is near, until there is no more", { timeout: 30_000 }, async () => {
    const visit = (n: number) => ({ url: `https://e.example/${n}`, title: `Visit ${n}`, visitedAt: NOW - n * 1000 });
    const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => visit(from + i));
    vi.mocked(getHistory).mockClear();
    vi.mocked(getHistory).mockImplementation(async (_query, _limit, offset = 0) =>
      offset === 0 ? range(0, 500) : offset === 500 ? range(500, 20) : [],
    );
    // An observer that says the end of the list is always in view.
    class EndInView {
      constructor(private callback: (seen: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.callback([{ isIntersecting: true }]);
      }
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", EndInView);
    try {
      render(<HistoryPage />);
      // Counted straight off the page: `getAllByRole` works out an accessible
      // name for every one of five hundred buttons on each poll, which is the
      // slow part here and not the page.
      const rows = () => document.querySelectorAll('button[aria-label^="Remove "]').length;
      await waitFor(() => expect(rows()).toBe(520), { timeout: 20_000 });
      expect(getHistory).toHaveBeenCalledWith(undefined, 500, 0);
      expect(getHistory).toHaveBeenCalledWith(undefined, 500, 500);
      // The second answer was short, so nothing more is asked for.
      expect(getHistory).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.mocked(getHistory).mockImplementation(async () => ENTRIES);
    }
  });

  /** A row names the page and the time in its label, because "Remove" three
   * times over tells a screen reader nothing about which line is which. */
  it("says which visit each delete is for", async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(removeButtons()).toHaveLength(3));

    const labels = removeButtons().map((button) => button.getAttribute("aria-label"));
    expect(new Set(labels).size).toBe(3);
    expect(labels[0]).toMatch(/First visit/);
    expect(labels[0]).toMatch(/visited /);
  });
});
