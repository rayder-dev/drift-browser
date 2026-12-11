import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { uBlockResources } = require("adblock-rs");
const target = path.join(import.meta.dirname, "..", "electron", "assets", "adblock", "adblock-resources.json");
const headers = { "User-Agent": "drift-adblock-resources" };
const RAW = "https://raw.githubusercontent.com/gorhill/uBlock/master/src";

const bytes = async (url) => {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ubo-resources-"));
try {
  const war = path.join(dir, "web_accessible_resources");
  fs.mkdirSync(war);
  const listing = JSON.parse((await bytes("https://api.github.com/repos/gorhill/uBlock/contents/src/web_accessible_resources")).toString());
  for (const entry of listing) {
    if (entry.type !== "file" || !/^[\w.-]+$/.test(entry.name)) continue;
    fs.writeFileSync(path.join(war, entry.name), await bytes(`${RAW}/web_accessible_resources/${entry.name}`));
  }
  const redirects = path.join(dir, "redirect-resources.js");
  fs.writeFileSync(redirects, await bytes(`${RAW}/js/redirect-resources.js`));

  const fresh = uBlockResources(war, redirects);
  if (!Array.isArray(fresh) || fresh.length < 30) throw new Error(`only ${fresh?.length} resources came out; the layout of the repository may have changed`);

  const current = JSON.parse(fs.readFileSync(target, "utf8"));
  const byName = new Map(fresh.map((r) => [r.name, r]));
  const merged = current.map((r) => byName.get(r.name) ?? r);
  const known = new Set(current.map((r) => r.name));
  const added = fresh.filter((r) => !known.has(r.name));
  merged.push(...added);
  const changed = current.filter((r) => byName.has(r.name) && JSON.stringify(byName.get(r.name)) !== JSON.stringify(r)).map((r) => r.name);

  fs.writeFileSync(target, JSON.stringify(merged));
  console.log(`${fresh.length} redirect resources read; ${changed.length} changed (${changed.join(", ") || "-"}), ${added.length} added (${added.map((r) => r.name).join(", ") || "-"}); ${merged.length} in the file.`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
