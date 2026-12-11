import fs from "node:fs";
import path from "node:path";

export const NEVER_AUTO_OPEN = new Set([
  "exe", "msi", "msp", "msc", "bat", "cmd", "com", "scr", "pif", "cpl", "hta", "js", "jse", "vbs", "vbe", "wsf", "wsh",
  "ps1", "psm1", "ps1xml", "reg", "lnk", "url", "inf", "ins", "isp", "job", "jar", "gadget", "dll", "ocx", "sys", "drv",
  "application", "appref-ms", "msh", "msh1", "msh2", "mshxml", "scf", "shs", "vb", "vbscript", "ws", "msix", "msixbundle",
  "appx", "appxbundle", "appinstaller", "settingcontent-ms", "library-ms", "search-ms", "diagcab", "diagpkg", "psc1", "ps2",
  "ps2xml", "sct", "wsc", "xll", "rdp", "jnlp", "xbap", "vsto", "theme", "themepack", "py", "pyw", "pyz",
  "docm", "dotm", "xlsm", "xltm", "xlam", "pptm", "potm", "ppam", "ppsm", "sldm", "chm", "hlp", "iso", "img", "vhd", "vhdx",
  "iqy", "slk", "ade", "adp", "mde", "mda", "mdb", "accde", "pub", "website", "vbscript", "wcx",
  "cab", "mst", "msu", "mht", "mhtml", "crt", "der", "mmc", "pcd", "xnk", "ops", "prf", "pst", "plg", "sh", "csh", "pl", "swf", "bas",
]);

const DOCUMENT_EXTENSIONS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "rtf", "odt", "ods", "csv", "jpg", "jpeg", "png", "gif", "bmp",
  "webp", "mp3", "mp4", "avi", "mkv", "mov", "zip", "rar", "7z",
]);

const HTML_NAMES = new Set(["html", "htm", "xhtml", "php", "asp", "aspx", "jsp", "shtml"]);

const extOf = (name: string) => path.extname(name).replace(/^\./, "").toLowerCase();

export function isExecutable(fileName: string): boolean {
  return NEVER_AUTO_OPEN.has(extOf(fileName.replace(/[.\s]+$/, "")));
}

export type Risk = "disguised" | "program" | "image" | "insecure";

const DISK_IMAGES = new Set(["iso", "img", "vhd", "vhdx"]);

export function riskOf(fileName: string, url: string): Risk | null {
  if (isExecutable(fileName)) {
    const trimmed = fileName.replace(/[.\s]+$/, "");
    const stem = path.basename(trimmed, path.extname(trimmed));
    if (DOCUMENT_EXTENSIONS.has(extOf(stem))) return "disguised";
    return DISK_IMAGES.has(extOf(trimmed)) ? "image" : "program";
  }
  return url.toLowerCase().startsWith("http://") ? "insecure" : null;
}

export function isHtmlMasquerading(contentType: string, fileName: string): boolean {
  const ct = contentType.split(";")[0].trim().toLowerCase();
  if (ct !== "text/html" && ct !== "application/xhtml+xml") return false;
  return !HTML_NAMES.has(extOf(fileName));
}

export function uniqueDownloadPath(dir: string, filename: string, reserved: ReadonlySet<string> = new Set()): string {
  const taken = (p: string) => fs.existsSync(p) || reserved.has(p);
  const first = path.join(dir, filename);
  if (!taken(first)) return first;
  const ext = path.extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  for (let n = 1; ; n++) {
    const candidate = path.join(dir, `${stem} (${n})${ext}`);
    if (!taken(candidate)) return candidate;
  }
}

export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let base = name.replace(/[‪-‮⁦-⁩‎‏]/g, "").replace(/[\\/]+/g, "_").replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").trim();
  if (base === "" || base === "." || base === "..") return "download";
  if (base.length > 200) {
    const ext = path.extname(base);
    base = (ext.length <= 20 ? base.slice(0, 200 - ext.length) + ext : base.slice(0, 200)).replace(/[. ]+(?=\.|$)/, "");
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(base)) base = `_${base}`;
  return base;
}

export function discardPartialFiles(entries: readonly { state: string; path: string; id?: string }[]): void {
  for (const e of entries) {
    if (e.state !== "paused" && e.state !== "interrupted" && e.state !== "failed") continue;
    for (const p of [e.path, `${e.path}.crdownload`, `${e.path}.part`]) fs.rmSync(p, { force: true });
    if (e.id) fs.rmSync(path.join(path.dirname(e.path), `.drift-${e.id}`), { recursive: true, force: true });
  }
}

export function markAsDownloaded(dest: string, sourceUrl: string): void {
  if (process.platform !== "win32") return;
  let referrer = "";
  try {
    const u = new URL(sourceUrl);
    referrer = `${u.protocol}//${u.host}`;
  } catch {
    void 0;
  }
  let body = "[ZoneTransfer]\r\nZoneId=3\r\n";
  if (referrer) body += `ReferrerUrl=${referrer}\r\nHostUrl=${referrer}\r\n`;
  try {
    fs.writeFileSync(`${dest}:Zone.Identifier`, body);
  } catch (e) {
    console.warn(`could not mark ${dest} as downloaded from the internet:`, e);
  }
}
