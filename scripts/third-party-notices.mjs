import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const outDir = path.join(root, "electron", "assets", "licenses");
const out = path.join(outDir, "THIRD-PARTY-NOTICES.txt");
const RULE = "=".repeat(100);
const THIN = "-".repeat(100);

const electronVersion = JSON.parse(fs.readFileSync(path.join(root, "node_modules", "electron", "package.json"), "utf8")).version;

const BUNDLED = `
Electron ${electronVersion} and Chromium
  Licence: MIT (Electron), BSD-3-Clause and others (Chromium and the libraries inside it, FFmpeg under LGPL-2.1 among them)
  Source:  https://github.com/electron/electron, https://chromium.googlesource.com/chromium/src
  The full texts are the files LICENSE.electron.txt and LICENSES.chromium.html in the folder Drift is installed in.

bergamot-translator (page translation engine, WebAssembly build)
  Files:   assets/translation/bergamot-translator-worker.js, bergamot-translator-worker.wasm, translator-worker.cjs
  Licence: Mozilla Public License 2.0 (text below)
  Source:  https://github.com/browsermt/bergamot-translator (npm package @browsermt/bergamot-translator 0.4.9)
  translator-worker.cjs has two lines changed; they are marked in its header, and the file ships in source form.

adblock-rs (ad-blocking engine, by Brave Software)
  Licence: Mozilla Public License 2.0 (text below)
  Source:  https://github.com/brave/adblock-rust (unmodified)

uBlock Origin resources: scriptlets and the stand-ins a blocked request is answered with
  File:    assets/adblock/adblock-resources.json
  Licence: GNU General Public License, version 3 or later (text below)
  Authors: Copyright (C) Raymond Hill and the uBlock Origin contributors
  Source:  https://github.com/gorhill/uBlock (src/web_accessible_resources, src/js/redirect-resources.js, scriptlets)
  This file is a separate work that is shipped next to Drift and is not part of Drift's own program: the scripts in it
  run inside web pages, not inside the browser. The file holds the complete source of every script (JavaScript, stored
  as base64 text). The helper scriptlets Drift adds to that file (the names beginning "drift") are licensed under the
  same GNU General Public License, version 3 or later.

EasyList and EasyPrivacy (filter lists)
  File:    assets/adblock/filters-baseline.txt (unmodified)
  Licence: dual: GNU General Public License version 3, or Creative Commons Attribution-ShareAlike 3.0 Unported
           (https://creativecommons.org/licenses/by-sa/3.0/). Drift ships them under CC BY-SA 3.0.
  Authors: The EasyList authors, https://easylist.to/
  Licence page: https://easylist.to/pages/licence.html

Lucide icons
  Licence: ISC (text with the lucide-react package below). Parts derived from Feather icons, MIT, Copyright (c) Cole Bain.

Downloaded while the browser runs, not shipped with it
  Filter lists: EasyList, EasyPrivacy, RU AdList (https://easylist.to/, GPL-3.0 or CC BY-SA 3.0),
                AdGuard Base filter (https://github.com/AdguardTeam/AdguardFilters, GPL-3.0)
  uBlock Origin redirect resources (https://github.com/gorhill/uBlock, GPL-3.0-or-later)
  Translation models from Mozilla (https://github.com/mozilla/translations, Mozilla Public License 2.0)
  yt-dlp (https://github.com/yt-dlp/yt-dlp, The Unlicense) and the FFmpeg builds of the yt-dlp project
  (https://github.com/yt-dlp/FFmpeg-Builds, GPL-3.0-or-later). Both are separate programs that Drift starts only when
  a video download is asked for.
`.trim();

const read = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

function licenceTexts(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^(licen[sc]e|copying|notice|unlicense)/i.test(n));
  } catch {
    return [];
  }
  return names.sort().map((n) => read(path.join(dir, n))).filter((t) => t !== null && t.trim() !== "").map((t) => t.trim());
}

function npmPackages() {
  const listing = execSync("npm ls --omit=dev --all --parseable", { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const seen = new Map();
  for (const dir of listing.split(/\r?\n/).filter(Boolean).slice(1)) {
    const text = read(path.join(dir, "package.json"));
    if (!text) continue;
    const pkg = JSON.parse(text);
    const id = `${pkg.name}@${pkg.version}`;
    if (seen.has(id)) continue;
    let licence = pkg.license ?? (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type).join(" OR ") : null);
    if (licence && typeof licence === "object") licence = licence.type;
    const repo = typeof pkg.repository === "string" ? pkg.repository : (pkg.repository?.url ?? pkg.homepage ?? "");
    seen.set(id, { id, licence: licence ?? "UNKNOWN", repo, texts: licenceTexts(dir) });
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function rustCrates() {
  const lock = read(path.join(root, "node_modules", "adblock-rs", "Cargo.lock"));
  if (!lock) return [];
  const registries = [];
  try {
    const src = path.join(process.env.CARGO_HOME ?? path.join(os.homedir(), ".cargo"), "registry", "src");
    for (const name of fs.readdirSync(src)) registries.push(path.join(src, name));
  } catch {
  }
  const crates = [];
  for (const block of lock.split("[[package]]").slice(1)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"/m.exec(block)?.[1];
    if (!name || !version || !/^source = "registry/m.test(block)) continue;
    let licence = "see the crate";
    let texts = [];
    let fetched = false;
    for (const registry of registries) {
      const dir = path.join(registry, `${name}-${version}`);
      const manifest = read(path.join(dir, "Cargo.toml"));
      if (!manifest) continue;
      licence = /^license = "([^"]+)"/m.exec(manifest)?.[1] ?? licence;
      texts = licenceTexts(dir);
      fetched = true;
      break;
    }
    if (registries.length > 0 && !fetched) continue;
    crates.push({ id: `${name} ${version}`, licence, repo: `https://crates.io/crates/${name}/${version}`, texts });
  }
  return crates.sort((a, b) => a.id.localeCompare(b.id));
}

function section(items) {
  const firstWith = new Map();
  let body = "";
  for (const item of items) {
    body += `${THIN}\n${item.id}\n  Licence: ${item.licence}\n${item.repo ? `  Source:  ${item.repo}\n` : ""}`;
    if (item.texts.length === 0) {
      body += "  (the package carries no licence file of its own; the licence named above applies)\n";
      continue;
    }
    for (const text of item.texts) {
      const earlier = firstWith.get(text);
      if (earlier) body += `\n  The same text as for ${earlier}.\n`;
      else {
        firstWith.set(text, item.id);
        body += `\n${text}\n`;
      }
    }
  }
  return body;
}

const npm = npmPackages();
const crates = rustCrates();
const fullText = (name) => read(path.join(outDir, name)) ?? `(missing: ${name})`;

const document = [
  "Drift: third-party notices",
  "",
  "Drift is built from the work of other people. This file names each part that ships with the browser, who made it and",
  "the licence it is given under. Generated by scripts/third-party-notices.mjs.",
  "",
  RULE,
  "1. Parts shipped with Drift that are not npm packages",
  RULE,
  "",
  BUNDLED,
  "",
  RULE,
  `2. npm packages in the running browser (${npm.length})`,
  RULE,
  section(npm),
  RULE,
  `3. Rust crates compiled into the ad-blocking engine (${crates.length})`,
  RULE,
  section(crates),
  RULE,
  "4. Mozilla Public License 2.0",
  RULE,
  "",
  fullText("MPL-2.0.txt").trim(),
  "",
  RULE,
  "5. GNU General Public License, version 3",
  RULE,
  "",
  fullText("GPL-3.0.txt").trim(),
  "",
].join("\n");

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(out, document);
const unknown = [...npm, ...crates].filter((i) => i.licence === "UNKNOWN" || i.licence === "see the crate");
const bare = [...npm, ...crates].filter((i) => i.texts.length === 0);
console.log(`third-party notices: ${npm.length} npm packages, ${crates.length} crates, ${Math.round(document.length / 1024)} KB`);
if (unknown.length > 0) console.warn(`  licence not found for: ${unknown.map((i) => i.id).join(", ")}`);
if (bare.length > 0) console.warn(`  no licence file of its own (named by licence only): ${bare.map((i) => i.id).join(", ")}`);
