import type { Session } from "electron";
import fs from "node:fs";
import { isSafeRelativeFile, isValidId } from "./manifest";
import CLIENT_JS from "./pageClient.inject.js";
import type { PluginsStore } from "./store";
import { pageKindOf, requestFromWebPage } from "../security";

export const PLUGIN_SCHEME = "drift-plugin";
const CLIENT_FILE = "drift-page.js";

const CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'";

export const PLUGIN_SCHEME_PRIVILEGES = { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } } as const;

export function parsePath(path: string): { id: string; file: string } | null {
  if (!path.startsWith("/")) return null;
  const rest = path.slice(1);
  const slash = rest.indexOf("/");
  if (slash < 0) return null;
  const id = rest.slice(0, slash);
  const file = rest.slice(slash + 1);
  if (!isValidId(id) || !isSafeRelativeFile(file) || file.includes("%")) return null;
  return { id, file };
}

export function contentType(file: string): string | null {
  const dot = file.lastIndexOf(".");
  if (dot < 0) return null;
  switch (file.slice(dot + 1).toLowerCase()) {
    case "html": return "text/html; charset=utf-8";
    case "js": return "text/javascript; charset=utf-8";
    case "css": return "text/css; charset=utf-8";
    case "svg": return "image/svg+xml";
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "gif": return "image/gif";
    case "webp": return "image/webp";
    case "ico": return "image/x-icon";
    case "woff2": return "font/woff2";
    default: return null;
  }
}

function isDeclaredIcon(store: PluginsStore, id: string, file: string): boolean {
  const manifest = store.get(id)?.manifest;
  if (!manifest) return false;
  return (
    manifest.icon === file ||
    manifest.ui?.toolbarButton?.icon === file ||
    (manifest.ui?.extraButtons.some((b) => b.icon === file) ?? false)
  );
}

export function readPluginFile(store: PluginsStore, id: string, file: string): { type: string; body: Buffer } | null {
  const type = contentType(file);
  if (!type) return null;
  const icon = type.startsWith("image/") && isDeclaredIcon(store, id, file);
  if (!icon && !store.hasPermission(id, "ui")) return null;
  if (file === CLIENT_FILE) return { type, body: Buffer.from(CLIENT_JS) };
  const path = store.resolveFile(id, file);
  if (!path) return null;
  try {
    return { type, body: fs.readFileSync(path) };
  } catch {
    return null;
  }
}

export function registerPluginProtocol(ses: Session, store: PluginsStore): void {
  if (ses.protocol.isProtocolHandled(PLUGIN_SCHEME)) return;
  ses.protocol.handle(PLUGIN_SCHEME, (request) => {
    if (requestFromWebPage(request)) return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
    const url = new URL(request.url);
    const parsed = parsePath(url.pathname);
    const found = parsed && readPluginFile(store, parsed.id, parsed.file);
    if (!found) return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
    const headers: Record<string, string> = {
      "Content-Type": found.type,
      "Content-Security-Policy": CSP,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    };
    const asker = request.headers.get("origin");
    if (found.type.startsWith("image/") && asker !== null && pageKindOf(asker) !== null) headers["Access-Control-Allow-Origin"] = asker;
    return new Response(new Uint8Array(found.body), { status: 200, headers });
  });
}
