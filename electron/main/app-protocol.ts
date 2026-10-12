import { net, protocol, type Session } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { APP_SCHEME } from "../shared/ipc";

// Mirrors the CSP in src-tauri/tauri.conf.json, minus Tauri's own ipc: entries.
const UI_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https: http:",
  "font-src 'self' data:",
  "media-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-src drift-plugin:",
  "frame-ancestors 'none'",
  "worker-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

/** Must run before `app` is ready. */
export function declareAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/**
 * Serves the built UI (`dist/`) under drift-app://app/, with the CSP as a header.
 * Handlers belong to a session, and browser pages open as tabs in the tab
 * session, so this runs once per session (see SessionManager.onSessionCreated).
 */
export function registerAppProtocol(ses: Session, distDir: string): void {
  const root = path.resolve(distDir);
  ses.protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
    const file = path.resolve(root, rel);
    // Path traversal guard: the resolved file must stay inside the dist folder.
    if (file !== root && !file.startsWith(root + path.sep)) {
      return new Response("forbidden", { status: 403 });
    }
    const res = await net.fetch(pathToFileURL(file).href);
    const headers = new Headers(res.headers);
    headers.set("Content-Security-Policy", UI_CSP);
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(res.body, { status: res.status, headers });
  });
}
