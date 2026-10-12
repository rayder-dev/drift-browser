import fs from "node:fs";
import { defineConfig } from "vitest/config";

// Tests of the Electron main process modules that do not need Electron itself
// (stores, validators, policies). Plain Node, no jsdom and no UI setup file.
export default defineConfig({
  plugins: [
    {
      // The scripts that run inside pages are plain text to the main process (esbuild's "text" loader does the same).
      name: "inject-js-as-text",
      enforce: "pre",
      load(id) {
        const file = id.split("?")[0];
        if (file.endsWith(".inject.js")) return `export default ${JSON.stringify(fs.readFileSync(file, "utf8"))};`;
        return undefined;
      },
    },
  ],
  test: {
    environment: "node",
    include: ["electron/**/*.test.ts"],
  },
});
