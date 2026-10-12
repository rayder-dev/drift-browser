import fs from "node:fs";
import path from "node:path";

// Port of the file-name and risk rules in src-tauri/src/downloads/manager.rs and failure.rs.

/** Files that run when opened. They are never opened automatically, and a document-looking name on one is flagged. */
export const NEVER_AUTO_OPEN = new Set([
  "exe", "msi", "msp", "msc", "bat", "cmd", "com", "scr", "pif", "cpl", "hta", "js", "jse", "vbs", "vbe", "wsf", "wsh",
  "ps1", "psm1", "ps1xml", "reg", "lnk", "url", "inf", "ins", "isp", "job", "jar", "gadget", "dll", "ocx", "sys", "drv",
  "application", "appref-ms", "msh", "msh1", "msh2", "mshxml", "scf", "shs", "vb", "vbscript", "ws", "msix", "msixbundle",
  "appx", "appxbundle", "appinstaller", "settingcontent-ms", "library-ms", "search-ms", "diagcab", "diagpkg", "psc1", "ps2",
  "ps2xml", "sct", "wsc", "xll", "rdp", "jnlp", "xbap", "vsto", "theme", "themepack", "py", "pyw", "pyz",
]);

const DOCUMENT_EXTENSIONS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "rtf", "odt", "ods", "csv", "jpg", "jpeg", "png", "gif", "bmp",
  "webp", "mp3", "mp4", "avi", "mkv", "mov", "zip", "rar", "7z",
]);

const HTML_NAMES = new Set(["html", "htm", "xhtml", "php", "asp", "aspx", "jsp", "shtml"]);

const extOf = (name: string) => path.extname(name).replace(/^\./, "").toLowerCase();

/** Windows ignores trailing dots and spaces: `setup.exe.` is `setup.exe` to it. */
export function isExecutable(fileName: string): boolean {
  return NEVER_AUTO_OPEN.has(extOf(fileName.replace(/[.\s]+$/, "")));
}

export type Risk = "disguised" | "program" | "insecure";

/** Why a download deserves a warning: a program in a document's clothes, a program, or a file fetched over plain http. */
export function riskOf(fileName: string, url: string): Risk | null {
  if (isExecutable(fileName)) {
    const stem = path.basename(fileName, path.extname(fileName));
    return DOCUMENT_EXTENSIONS.has(extOf(stem)) ? "disguised" : "program";
  }
  return url.toLowerCase().startsWith("http://") ? "insecure" : null;
}

/** A web page that answered a request for some other kind of file (an error or login page in disguise). */
export function isHtmlMasquerading(contentType: string, fileName: string): boolean {
  const ct = contentType.split(";")[0].trim().toLowerCase();
  if (ct !== "text/html" && ct !== "application/xhtml+xml") return false;
  return !HTML_NAMES.has(extOf(fileName));
}

/**
 * `name`, or `name (1)`, `name (2)`... in front of the extension: the first one that is not on
 * disk and not reserved by a download still running.
 */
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

/** A file name safe to create: no path parts, no characters Windows refuses, never empty. */
export function safeFileName(name: string): string {
  const base = name.replace(/[\\/]+/g, "_").replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").trim();
  return base === "" || base === "." || base === ".." ? "download" : base.slice(0, 200);
}

/** What a stopped download leaves behind that nobody can resume once its record is gone. */
export function discardPartialFiles(entries: readonly { state: string; path: string }[]): void {
  for (const e of entries) {
    if (e.state !== "paused" && e.state !== "interrupted" && e.state !== "failed") continue;
    for (const p of [e.path, `${e.path}.crdownload`]) fs.rmSync(p, { force: true });
  }
}

/** Marks a file as coming from the internet (Windows "Mark of the Web"), so SmartScreen checks it. */
export function markAsDownloaded(dest: string, sourceUrl: string): void {
  if (process.platform !== "win32") return;
  let referrer = "";
  try {
    const u = new URL(sourceUrl);
    referrer = `${u.protocol}//${u.host}`;
  } catch {
    /* no referrer to record */
  }
  let body = "[ZoneTransfer]\r\nZoneId=3\r\n";
  if (referrer) body += `ReferrerUrl=${referrer}\r\nHostUrl=${referrer}\r\n`;
  try {
    fs.writeFileSync(`${dest}:Zone.Identifier`, body);
  } catch (e) {
    console.warn(`could not mark ${dest} as downloaded from the internet:`, e);
  }
}
