import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryPage } from "./HistoryPage";
import { getHistory, removeHistoryVisit } from "../lib/ipcApi";

const NOW = Date.now();

const ENTRIES = [
  { url: "https://example.com/a", title: "First visit", visitedAt: NOW - 60_000 },
  { url: "https://example.com/a", title: "Second visit", visitedAt: NOW - 30_000 },
  { url: "https://other.example/", title: "Somewhere else", visitedAt: NOW - 10_000 },
];

vi.mock("../hooks/useTheme", () => ({ useTheme: () => ({}) }));

vi.mock("../lib/ipcApi", () => ({
  getHistory: vi.fn(async () => ENTRIES),
  clearHistory: vi.fn(async () => {}),
  exportHistory: vi.fn(async () => {}),
  importHistory: vi.fn(async () => 0),
  removeHistoryVisit: vi.fn(async () => true),
}));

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

    await userEvent.click(removeButtons()[1]);

    expect(removeHistoryVisit).toHaveBeenCalledTimes(1);
    expect(removeHistoryVisit).toHaveBeenCalledWith(ENTRIES[1].url, ENTRIES[1].visitedAt);
  });

  it("takes the row off the list without waiting for the answer", async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(removeButtons()).toHaveLength(3));

    await userEvent.click(removeButtons()[1]);

    await waitFor(() => expect(removeButtons()).toHaveLength(2));
    expect(screen.getByText("First visit")).toBeInTheDocument();
    expect(screen.getByText("Somewhere else")).toBeInTheDocument();
    expect(screen.queryByText("Second visit")).not.toBeInTheDocument();
  });

  it("reads the next page when the end of the list is near, until there is no more", { timeout: 30_000 }, async () => {
    const visit = (n: number) => ({ url: `https://e.example/${n}`, title: `Visit ${n}`, visitedAt: NOW - n * 1000 });
    const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => visit(from + i));
    vi.mocked(getHistory).mockClear();
    vi.mocked(getHistory).mockImplementation(async (_query, _limit, offset = 0) =>
      offset === 0 ? range(0, 500) : offset === 500 ? range(500, 20) : [],
    );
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
      const rows = () => document.querySelectorAll('button[aria-label^="Remove "]').length;
      await waitFor(() => expect(rows()).toBe(520), { timeout: 20_000 });
      expect(getHistory).toHaveBeenCalledWith(undefined, 500, 0);
      expect(getHistory).toHaveBeenCalledWith(undefined, 500, 500);
      expect(getHistory).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.mocked(getHistory).mockImplementation(async () => ENTRIES);
    }
  });

  it("says which visit each delete is for", async () => {
    render(<HistoryPage />);
    await waitFor(() => expect(removeButtons()).toHaveLength(3));

    const labels = removeButtons().map((button) => button.getAttribute("aria-label"));
    expect(new Set(labels).size).toBe(3);
    expect(labels[0]).toMatch(/First visit/);
    expect(labels[0]).toMatch(/visited /);
  });
});
