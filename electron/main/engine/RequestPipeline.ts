import type { OnBeforeRequestListenerDetails, OnBeforeSendHeadersListenerDetails, Session, WebContents } from "electron";

/** What a handler is told about a request: the request itself and where it comes from. */
export interface RequestContext {
  url: string;
  method: string;
  /** "mainFrame", "subFrame", "script", "image", "xhr", "media"… as the engine names them. */
  resourceType: string;
  /** The page the request belongs to: the address of the tab's top document ("" for a worker with none). */
  documentUrl: string;
  isMainFrame: boolean;
  isSubFrame: boolean;
  /** The tab's page, when the request comes from one. */
  webContents: WebContents | null;
}

export type BeforeRequestVerdict = { cancel: true } | { redirectURL: string } | undefined;
export type BeforeRequestHandler = (req: RequestContext) => BeforeRequestVerdict;
/** Changes the request headers in place. */
export type HeadersHandler = (req: RequestContext, headers: Record<string, string>) => void;

/**
 * The one place that listens to a session's requests. Electron allows a single listener per event,
 * so every feature that blocks, redirects or rewrites requests (ad blocking, HTTPS-only, privacy
 * headers) adds a handler here and they run in the order they were added.
 */
export class RequestPipeline {
  private readonly before: BeforeRequestHandler[] = [];
  private readonly headers: HeadersHandler[] = [];

  /** Runs before a request is sent; the first handler that cancels or redirects decides. */
  onBeforeRequest(handler: BeforeRequestHandler): void {
    this.before.push(handler);
  }

  /** Runs on the headers of a request about to be sent. */
  onBeforeSendHeaders(handler: HeadersHandler): void {
    this.headers.push(handler);
  }

  attach(ses: Session): void {
    ses.webRequest.onBeforeRequest((details, callback) => {
      const ctx = contextOf(details);
      for (const h of this.before) {
        let verdict: BeforeRequestVerdict;
        try {
          verdict = h(ctx);
        } catch (e) {
          console.error("request handler failed:", e);
          continue;
        }
        if (verdict) return callback(verdict);
      }
      callback({});
    });
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const ctx = contextOf(details);
      const requestHeaders: Record<string, string> = { ...details.requestHeaders };
      for (const h of this.headers) {
        try {
          h(ctx, requestHeaders);
        } catch (e) {
          console.error("header handler failed:", e);
        }
      }
      callback({ requestHeaders });
    });
  }
}

function contextOf(details: OnBeforeRequestListenerDetails | OnBeforeSendHeadersListenerDetails): RequestContext {
  const wc = details.webContents ?? null;
  const frame = details.frame ?? null;
  let documentUrl = "";
  try {
    documentUrl = frame?.top?.url || wc?.getURL() || "";
  } catch {
    documentUrl = wc && !wc.isDestroyed() ? wc.getURL() : "";
  }
  return {
    url: details.url,
    method: details.method,
    resourceType: details.resourceType,
    documentUrl,
    isMainFrame: details.resourceType === "mainFrame",
    isSubFrame: details.resourceType === "subFrame",
    webContents: wc,
  };
}

/** Header lookup that ignores case (the engine keeps the case a request was built with). */
export function headerKey(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  return Object.keys(headers).find((k) => k.toLowerCase() === lower);
}

export function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const k = headerKey(headers, name);
  if (k) delete headers[k];
  headers[name] = value;
}

export function removeHeader(headers: Record<string, string>, name: string): void {
  const k = headerKey(headers, name);
  if (k) delete headers[k];
}
