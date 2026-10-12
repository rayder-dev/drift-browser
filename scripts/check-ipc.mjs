// Checks that the IPC permissions in src-tauri/ match what each page can
// actually invoke.
//
// Every app command a page calls has to be granted twice: by the Tauri
// capability for the webview the page runs in (src-tauri/capabilities/), and,
// for pages shown inside a tab, by that page's entry in
// src-tauri/ipc-scope.json (enforced by src-tauri/src/ipc_scope.rs). A call
// missing from either is refused at runtime, so a new feature fails silently
// in the running browser. This bundles each page with tree-shaking — the
// same code the page ships — and reads off the `invoke("...")` names left in.
//
//   npm run check:ipc             report drift, exit 1 if any
//   npm run check:ipc -- --write  rewrite the lists to match the bundles

import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";

const TAURI = "src-tauri";
const write = process.argv.includes("--write");

// Asset path a tab shows -> the entry script its HTML loads.
const TAB_PAGES = {
  "/newtab.html": "src/newtab/main.tsx",
  "/history.html": "src/history/main.tsx",
  "/bookmarks.html": "src/bookmarks/main.tsx",
  "/downloads.html": "src/downloads/main.tsx",
  "/plugins.html": "src/plugins/main.tsx",
  "/plugin-page.html": "src/plugin-page/main.tsx",
  "/adblock-stats.html": "src/adblock-stats/main.tsx",
  "/screenshot.html": "src/screenshot/main.tsx",
  "/permissions.html": "src/site-permissions/main.tsx",
  "/saved-articles.html": "src/saved-articles/main.tsx",
  "/settings.html": "src/settings/main.tsx",
  "/hidden.html": "src/hidden/main.tsx",
};

async function commandsOf(entry) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    outdir: "ipc-check", // required by CSS modules; nothing is written
    format: "esm",
    treeShaking: true,
    logLevel: "error",
    loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl" },
    define: { "import.meta.env.DEV": "false" },
  });
  const code = result.outputFiles.find((f) => f.path.endsWith(".js")).text;
  const names = [...code.matchAll(/invoke(?:<[^>]*>)?\(\s*["'`]([a-z_0-9]+)["'`]/g)].map(
    (m) => m[1],
  );
  return [...new Set(names)].sort();
}

// The plugin background webview runs no page bundle of its own; its calls
// come from the wrapper Rust injects around each plugin's script.
function backgroundBridgeCommands() {
  const source = readFileSync(`${TAURI}/src/plugins/background_bridge.rs`, "utf8");
  return [...new Set([...source.matchAll(/invoke\("([a-z_0-9]+)"/g)].map((m) => m[1]))].sort();
}

const toPermission = (command) => `allow-${command.replaceAll("_", "-")}`;
const isAppPermission = (p) => p.startsWith("allow-");

let drift = false;

function report(label, expected, actual) {
  const missing = expected.filter((c) => !actual.includes(c));
  const extra = actual.filter((c) => !expected.includes(c));
  if (missing.length === 0 && extra.length === 0) return;
  drift = true;
  console.log(`${label}:`);
  if (missing.length) console.log(`  missing (page calls it, not granted): ${missing.join(", ")}`);
  if (extra.length) console.log(`  extra (granted, page never calls it): ${extra.join(", ")}`);
}

// Compares/rewrites only the app-command part of a capability; core:* and
// plugin permissions are hand-maintained.
function syncCapability(file, commands) {
  const path = `${TAURI}/capabilities/${file}`;
  const capability = JSON.parse(readFileSync(path, "utf8"));
  const expected = commands.map(toPermission);
  const actual = capability.permissions.filter(isAppPermission);
  report(`capabilities/${file}`, expected, actual);
  if (write) {
    capability.permissions = [
      ...capability.permissions.filter((p) => !isAppPermission(p)),
      ...expected,
    ];
    writeFileSync(path, JSON.stringify(capability, null, 2) + "\n");
  }
}

const scope = {};
for (const [page, entry] of Object.entries(TAB_PAGES)) {
  scope[page] = await commandsOf(entry);
}
const scopePath = `${TAURI}/ipc-scope.json`;
const currentScope = JSON.parse(readFileSync(scopePath, "utf8"));
for (const page of new Set([...Object.keys(scope), ...Object.keys(currentScope)])) {
  report(`ipc-scope.json ${page}`, scope[page] ?? [], currentScope[page] ?? []);
}
if (write) writeFileSync(scopePath, JSON.stringify(scope, null, 2) + "\n");

const tabUnion = [...new Set(Object.values(scope).flat())].sort();
syncCapability("internal-pages.json", tabUnion);
syncCapability("default.json", await commandsOf("src/main.tsx"));
syncCapability("overlay.json", await commandsOf("src/overlay/main.tsx"));
syncCapability("plugin-host.json", backgroundBridgeCommands());

if (write) {
  console.log(drift ? "IPC permissions rewritten to match the bundles." : "IPC permissions already match.");
} else if (drift) {
  console.log("\nRun `npm run check:ipc -- --write` to update, and review the diff.");
  process.exitCode = 1;
} else {
  console.log("IPC permissions match every page bundle.");
}
