import { defineConfig } from "vitest/config";

// Tests of the Electron main process modules that do not need Electron itself
// (stores, validators, policies). Plain Node, no jsdom and no UI setup file.
export default defineConfig({
  test: {
    environment: "node",
    include: ["electron/**/*.test.ts"],
  },
});
