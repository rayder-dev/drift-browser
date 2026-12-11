import type { OnBeforeRequestListenerDetails, OnBeforeSendHeadersListenerDetails, OnHeadersReceivedListenerDetails, Session, WebContents } from "electron";

export interface RequestContext {
  url: string;
  method: string;
  resourceType: string;
  documentUrl: string;
  isMainFrame: boolean;
  isSubFrame: boolean;
  webContents: WebContents | null;
}

export type BeforeRequestVerdict = { cancel: true } | { redirectURL: string } | undefined;
export type BeforeRequestHandler = (req: RequestContext) => BeforeRequestVerdict;
export type HeadersHandler = (req: RequestContext, headers: Record<string, string>) => void;

export interface ResponseContext extends RequestContext {
  statusCode: number;
  responseHeaders: Record<string, string[]>;
  sent: { referer: string | null; origin: string | null };
}
export type ResponseHandler = (res: ResponseContext) => void;

function hostOf(url: string): string {
  try {
    return new URL(url).host || "(no host)";
  } catch {
    return "(unparsable address)";
  }
}

const MAX_REMEMBERED_REQUESTS = 400;

export class RequestPipeline {
  private readonly before: BeforeRequestHandler[] = [];
  private readonly headers: HeadersHandler[] = [];
  private readonly responses: ResponseHandler[] = [];
  private readonly sentHeaders = new Map<number, { referer: string | null; origin: string | null }>();

  onHeadersReceived(handler: ResponseHandler): void {
    this.responses.push(handler);
  }

  onBeforeRequest(handler: BeforeRequestHandler): void {
    this.before.push(handler);
  }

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
          console.error(`request handler failed for ${hostOf(ctx.url)}:`, e);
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
      if (this.responses.length > 0 && details.webContents) {
        this.sentHeaders.set(details.id, {
          referer: requestHeaders[headerKey(requestHeaders, "Referer") ?? ""] ?? null,
          origin: requestHeaders[headerKey(requestHeaders, "Origin") ?? ""] ?? null,
        });
        if (this.sentHeaders.size > MAX_REMEMBERED_REQUESTS) this.sentHeaders.delete(this.sentHeaders.keys().next().value as number);
      }
      callback({ requestHeaders });
    });
    ses.webRequest.onHeadersReceived((details, callback) => {
      if (this.responses.length > 0) {
        const responseHeaders: Record<string, string[]> = {};
        for (const [name, values] of Object.entries(details.responseHeaders ?? {})) responseHeaders[name.toLowerCase()] = values;
        const sent = this.sentHeaders.get(details.id) ?? { referer: null, origin: null };
        this.sentHeaders.delete(details.id);
        const ctx: ResponseContext = { ...contextOf(details), statusCode: details.statusCode, responseHeaders, sent };
        for (const h of this.responses) {
          try {
            h(ctx);
          } catch (e) {
            console.error("response handler failed:", e);
          }
        }
      }
      callback({});
    });
  }
}

function contextOf(details: OnBeforeRequestListenerDetails | OnBeforeSendHeadersListenerDetails | OnHeadersReceivedListenerDetails): RequestContext {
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
