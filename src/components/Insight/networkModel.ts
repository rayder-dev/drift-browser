import { N_ } from "../../i18n";
import { BLOCKED_REQUEST_EVENT, Cdp, Signal } from "./cdp";
import type { Payload } from "./protocol";

export interface WsFrame {
  sent: boolean;
  opcode: number;
  data: string;
  time: number;
}

export interface NetRequest {
  /** Unique per row: a redirect keeps the protocol's `requestId` for the
   * new hop, so the hop it replaced is filed under a suffixed key. */
  key: string;
  requestId: string;
  url: string;
  method: string;
  resourceType: string;
  frameId?: string;
  initiator?: Payload;
  requestHeaders: Record<string, string>;
  postData?: string;
  hasPostData?: boolean;
  /** Protocol timestamp (seconds, monotonic) of the request's start. */
  startTime: number;
  /** Wall clock (seconds since the epoch) of the start. */
  wallTime: number;
  priority?: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  protocol?: string;
  remoteAddress?: string;
  responseHeaders?: Record<string, string>;
  responseHeadersText?: string;
  timing?: Payload;
  responseTime?: number;
  endTime?: number;
  /** Bytes over the wire. */
  transferSize: number;
  /** Bytes after decoding. */
  resourceSize: number;
  fromCache?: "disk" | "memory" | "service worker" | "prefetch";
  finished: boolean;
  failed?: boolean;
  canceled?: boolean;
  errorText?: string;
  blockedReason?: string;
  /** Stopped by the browser's own ad blocker. */
  blockedByDrift?: boolean;
  requestCookies?: { cookie: Payload; blockedReasons: string[] }[];
  responseCookies?: { cookie?: Payload; cookieLine?: string; blockedReasons: string[] }[];
  wsFrames?: WsFrame[];
  redirectedTo?: string;
}

/** Filter chips, as in Chrome's Network panel. */
export const TYPE_GROUPS: { id: string; label: string; types: string[] }[] = [
  { id: "fetch", label: N_("Fetch/XHR"), types: ["XHR", "Fetch", "Preflight"] },
  { id: "doc", label: N_("Doc"), types: ["Document"] },
  { id: "css", label: N_("CSS"), types: ["Stylesheet"] },
  { id: "js", label: N_("JS"), types: ["Script"] },
  { id: "font", label: N_("Font"), types: ["Font"] },
  { id: "img", label: N_("Img"), types: ["Image"] },
  { id: "media", label: N_("Media"), types: ["Media", "TextTrack"] },
  { id: "manifest", label: N_("Manifest"), types: ["Manifest"] },
  { id: "ws", label: N_("WS"), types: ["WebSocket", "EventSource"] },
  { id: "wasm", label: N_("Wasm"), types: ["Wasm"] },
  { id: "other", label: N_("Other"), types: [] },
];

export function typeGroupOf(request: NetRequest): string {
  if (request.mimeType === "application/wasm") return "wasm";
  for (const group of TYPE_GROUPS) {
    if (group.types.includes(request.resourceType)) return group.id;
  }
  return "other";
}

/** Throttling presets: Chrome's own numbers, in bytes per second. */
export const THROTTLING = [
  { id: "none", label: N_("No throttling"), offline: false, latency: 0, down: -1, up: -1 },
  { id: "fast4g", label: N_("Fast 4G"), offline: false, latency: 165, down: 1012500, up: 168750 },
  { id: "slow4g", label: N_("Slow 4G"), offline: false, latency: 562.5, down: 180000, up: 84375 },
  { id: "3g", label: N_("3G"), offline: false, latency: 2000, down: 50000, up: 50000 },
  { id: "offline", label: N_("Offline"), offline: true, latency: 0, down: 0, up: 0 },
];

const MAX_REQUESTS = 5000;

export class NetworkModel {
  readonly changed = new Signal();
  requests: NetRequest[] = [];
  byId = new Map<string, NetRequest>();
  recording = true;
  preserveLog = false;
  /** Page lifecycle marks, on the same clock as `startTime`. */
  domContentLoaded?: number;
  load?: number;
  mainFrameId?: string;
  private pendingExtra = new Map<string, Payload[]>();
  private recentBlocks: { url: string; at: number }[] = [];
  private redirectCount = 0;

  constructor(private cdp: Cdp) {
    const on = (method: string, handler: (p: Payload) => void) =>
      cdp.on(method, (p) => {
        if (!this.recording) return;
        handler(p);
        this.changed.notifySoon();
      });
    on("Network.requestWillBeSent", (p) => this.onRequest(p));
    on("Network.requestWillBeSentExtraInfo", (p) => this.onExtra(p.requestId, p));
    on("Network.responseReceived", (p) => this.onResponse(p));
    on("Network.responseReceivedExtraInfo", (p) => this.onExtra(p.requestId, p));
    on("Network.dataReceived", (p) => {
      const r = this.byId.get(p.requestId);
      if (r) r.resourceSize += p.dataLength;
    });
    on("Network.loadingFinished", (p) => {
      const r = this.byId.get(p.requestId);
      if (!r) return;
      r.finished = true;
      r.endTime = p.timestamp;
      if (r.fromCache !== "memory") r.transferSize = p.encodedDataLength;
      if (r.resourceSize === 0 && !r.fromCache) r.resourceSize = p.encodedDataLength;
    });
    on("Network.loadingFailed", (p) => {
      const r = this.byId.get(p.requestId);
      if (!r) return;
      r.finished = true;
      r.failed = true;
      r.endTime = p.timestamp;
      r.errorText = p.errorText;
      r.canceled = p.canceled;
      r.blockedReason = p.blockedReason ?? (p.corsErrorStatus ? "cors" : undefined);
    });
    on("Network.requestServedFromCache", (p) => {
      const r = this.byId.get(p.requestId);
      if (r) r.fromCache = "memory";
    });
    on("Network.webSocketCreated", (p) => {
      this.add({
        key: p.requestId,
        requestId: p.requestId,
        url: p.url,
        method: "GET",
        resourceType: "WebSocket",
        initiator: p.initiator,
        requestHeaders: {},
        startTime: 0,
        wallTime: Date.now() / 1000,
        transferSize: 0,
        resourceSize: 0,
        finished: false,
        wsFrames: [],
      });
    });
    on("Network.webSocketWillSendHandshakeRequest", (p) => {
      const r = this.byId.get(p.requestId);
      if (!r) return;
      r.startTime = p.timestamp;
      r.wallTime = p.wallTime;
      r.requestHeaders = p.request?.headers ?? {};
    });
    on("Network.webSocketHandshakeResponseReceived", (p) => {
      const r = this.byId.get(p.requestId);
      if (!r) return;
      r.status = p.response.status;
      r.statusText = p.response.statusText;
      r.responseHeaders = p.response.headers;
      r.responseTime = p.timestamp;
    });
    const frame = (sent: boolean) => (p: Payload) => {
      const r = this.byId.get(p.requestId);
      if (!r) return;
      if (!r.wsFrames) r.wsFrames = [];
      r.wsFrames.push({ sent, opcode: p.response.opcode, data: p.response.payloadData, time: p.timestamp });
      if (r.wsFrames.length > 2000) r.wsFrames.shift();
    };
    on("Network.webSocketFrameSent", frame(true));
    on("Network.webSocketFrameReceived", frame(false));
    on("Network.webSocketClosed", (p) => {
      const r = this.byId.get(p.requestId);
      if (!r) return;
      r.finished = true;
      r.endTime = p.timestamp;
    });
    on("Network.eventSourceMessageReceived", (p) => {
      const r = this.byId.get(p.requestId);
      if (!r) return;
      if (!r.wsFrames) r.wsFrames = [];
      const name = p.eventName && p.eventName !== "message" ? p.eventName + ": " : "";
      r.wsFrames.push({ sent: false, opcode: 1, data: name + p.data, time: p.timestamp });
    });
    on("Page.domContentEventFired", (p) => {
      this.domContentLoaded = p.timestamp;
    });
    on("Page.loadEventFired", (p) => {
      this.load = p.timestamp;
    });
    on(BLOCKED_REQUEST_EVENT, (p) => this.onBlocked(p.url));
  }

  private add(request: NetRequest) {
    this.requests.push(request);
    this.byId.set(request.requestId, request);
    if (this.requests.length > MAX_REQUESTS) {
      const dropped = this.requests.splice(0, this.requests.length - MAX_REQUESTS);
      dropped.forEach((d) => {
        if (this.byId.get(d.requestId) === d) this.byId.delete(d.requestId);
      });
    }
  }

  private onRequest(p: Payload) {
    const isMainDocument =
      p.type === "Document" &&
      p.requestId === p.loaderId &&
      (!this.mainFrameId || p.frameId === this.mainFrameId);
    const existing = this.byId.get(p.requestId);
    if (existing && p.redirectResponse) {
      this.applyResponse(existing, p.redirectResponse, p.timestamp);
      existing.finished = true;
      existing.endTime = p.timestamp;
      existing.redirectedTo = p.request.url;
      existing.key = `${p.requestId}:redirect:${++this.redirectCount}`;
      this.byId.delete(p.requestId);
    } else if (isMainDocument && !this.preserveLog) {
      this.clear();
    }
    const request: NetRequest = {
      key: p.requestId,
      requestId: p.requestId,
      url: p.request.url + (p.request.urlFragment ?? ""),
      method: p.request.method,
      resourceType: p.type ?? "Other",
      frameId: p.frameId,
      initiator: p.initiator,
      requestHeaders: p.request.headers ?? {},
      postData: p.request.postData,
      hasPostData: p.request.hasPostData,
      startTime: p.timestamp,
      wallTime: p.wallTime,
      priority: p.request.initialPriority,
      transferSize: 0,
      resourceSize: 0,
      finished: false,
    };
    this.add(request);
    this.pendingExtra.get(p.requestId)?.forEach((extra) => this.applyExtra(request, extra));
    this.pendingExtra.delete(p.requestId);
    const blockAt = this.recentBlocks.findIndex((b) => b.url === request.url);
    if (blockAt >= 0) {
      request.blockedByDrift = true;
      this.recentBlocks.splice(blockAt, 1);
    }
  }

  private applyResponse(r: NetRequest, response: Payload, timestamp: number) {
    r.status = response.status;
    r.statusText = response.statusText;
    r.mimeType = response.mimeType;
    r.protocol = response.protocol;
    if (response.remoteIPAddress) {
      const ip: string = response.remoteIPAddress;
      r.remoteAddress = `${ip.includes(":") ? `[${ip}]` : ip}:${response.remotePort}`;
    }
    if (!r.responseHeaders) r.responseHeaders = response.headers;
    r.timing = response.timing;
    r.responseTime = timestamp;
    if (response.fromDiskCache) r.fromCache = "disk";
    if (response.fromServiceWorker) r.fromCache = "service worker";
    if (response.fromPrefetchCache) r.fromCache = "prefetch";
  }

  private onResponse(p: Payload) {
    const r = this.byId.get(p.requestId);
    if (!r) return;
    this.applyResponse(r, p.response, p.timestamp);
    if (p.type) r.resourceType = p.type;
  }

  private onExtra(requestId: string, extra: Payload) {
    const r = this.byId.get(requestId);
    if (!r) {
      const list = this.pendingExtra.get(requestId) ?? [];
      list.push(extra);
      this.pendingExtra.set(requestId, list);
      if (this.pendingExtra.size > 500) {
        const oldest = this.pendingExtra.keys().next().value;
        if (oldest !== undefined) this.pendingExtra.delete(oldest);
      }
      return;
    }
    this.applyExtra(r, extra);
  }

  private applyExtra(r: NetRequest, extra: Payload) {
    if (extra.associatedCookies) {
      // The raw request headers: what actually went out, cookies included.
      r.requestHeaders = { ...r.requestHeaders, ...extra.headers };
      r.requestCookies = extra.associatedCookies;
    } else {
      r.responseHeaders = extra.headers;
      r.responseHeadersText = extra.headersText;
      r.responseCookies = extra.blockedCookies;
    }
  }

  private onBlocked(url: string) {
    const now = Date.now();
    for (let i = this.requests.length - 1; i >= 0 && i >= this.requests.length - 200; i--) {
      const r = this.requests[i];
      if (r.url === url && !r.blockedByDrift && now / 1000 - r.wallTime < 10) {
        r.blockedByDrift = true;
        return;
      }
    }
    this.recentBlocks = this.recentBlocks.filter((b) => now - b.at < 5000);
    this.recentBlocks.push({ url, at: now });
  }

  setPreserveLog(on: boolean) {
    this.preserveLog = on;
    this.changed.notify();
  }

  clear() {
    this.requests = [];
    this.byId.clear();
    this.domContentLoaded = undefined;
    this.load = undefined;
    this.changed.notifySoon();
  }

  setRecording(on: boolean) {
    this.recording = on;
    this.changed.notify();
  }

  responseBody(r: NetRequest): Promise<{ body: string; base64Encoded: boolean }> {
    return this.cdp.send("Network.getResponseBody", { requestId: r.requestId });
  }

  async postData(r: NetRequest): Promise<string | undefined> {
    if (r.postData !== undefined || !r.hasPostData) return r.postData;
    try {
      const { postData } = await this.cdp.send("Network.getRequestPostData", { requestId: r.requestId });
      r.postData = postData;
      return postData;
    } catch {
      return undefined;
    }
  }
}
