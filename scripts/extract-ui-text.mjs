// One-time helper: copies the English -> Russian table of the backend's own strings (context menu,
// error pages, warnings) from src-tauri/src/ui_text.rs into electron/main/ui/ru.json.
//   node scripts/extract-ui-text.mjs
import fs from "node:fs";

const src = fs.readFileSync("src-tauri/src/ui_text.rs", "utf8");
const start = src.indexOf("const RU: &[(&str, &str)] = &[");
if (start < 0) throw new Error("RU table not found");
const body = src.slice(start);
const end = body.indexOf("\n];");
const table = body.slice(0, end);

// Rust string literals in order: "...", with \" \\ \n \t and \u{...} escapes.
const literals = [];
const re = /"((?:[^"\\]|\\.)*)"/gs;
let m;
// Skip the declaration line itself, which has no string literals but keep the scan simple.
while ((m = re.exec(table.slice(table.indexOf("&[") + 2)))) {
  literals.push(
    m[1].replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(["\\nt])/g, (_, c) => ({ n: "\n", t: "\t", '"': '"', "\\": "\\" })[c]),
  );
}
if (literals.length % 2 !== 0) throw new Error(`odd number of literals: ${literals.length}`);
const map = {};
for (let i = 0; i < literals.length; i += 2) map[literals[i]] = literals[i + 1];
fs.mkdirSync("electron/main/ui", { recursive: true });
fs.writeFileSync("electron/main/ui/ru.json", JSON.stringify(map, null, 1));
console.log(`${Object.keys(map).length} strings`);
