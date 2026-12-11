import fs from "node:fs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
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
