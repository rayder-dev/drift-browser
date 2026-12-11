import { net, protocol, type Session } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { APP_SCHEME } from "../shared/ipc";
import { requestFromWebPage } from "./security";
import { PLUGIN_SCHEME_PRIVILEGES } from "./plugins/pageProtocol";

const UI_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https: http: drift-plugin:",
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

const dynamicPages = new Map<string, (url: URL) => Response | Promise<Response>>();

export function registerDynamicPage(file: string, handler: (url: URL) => Response | Promise<Response>): void {
  dynamicPages.set(file, handler);
}

export function declareAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    PLUGIN_SCHEME_PRIVILEGES,
  ]);
}

export function registerAppProtocol(ses: Session, distDir: string): void {
  const root = path.resolve(distDir);
  ses.protocol.handle(APP_SCHEME, async (request) => {
    if (requestFromWebPage(request)) return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
    const url = new URL(request.url);
    let decoded: string;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      return new Response("bad request", { status: 400 });
    }
    const rel = decoded.replace(/^\/+/, "") || "index.html";
    const dynamic = dynamicPages.get(rel);
    if (dynamic) return dynamic(url);
    const file = path.resolve(root, rel);
    if (file !== root && !file.startsWith(root + path.sep)) {
      return new Response("forbidden", { status: 403 });
    }
    const res = await net.fetch(pathToFileURL(file).href);
    const headers = new Headers(res.headers);
    headers.set("Content-Security-Policy", UI_CSP);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return new Response(res.body, { status: res.status, headers });
  });
}
