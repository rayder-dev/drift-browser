import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Components subscribe to backend events on mount (`listen("history-changed",
// …)` and friends). Outside a Tauri webview the real implementation reaches
// for an injected global and rejects, which surfaces as an unhandled
// rejection from whichever test happened to be running — noise that has
// nothing to do with the test and cannot be fixed inside it. Mocked here
// rather than in each test file so a component gaining a listener never
// breaks an unrelated suite. A test that wants to *drive* an event can still
// mock the module itself.
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
  emitTo: vi.fn(async () => {}),
}));

// jsdom implements neither of these, and both are used by layout code
// (Tooltip edge-collision, TabPreview clamping) that tests exercise.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
