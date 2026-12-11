import type { Session, WebContents } from "electron";
import type { PermissionKind, PermissionsStore } from "./storage";

export const PENDING_TIMEOUT_MS = 180_000;

const ALLOWED_QUIETLY = new Set(["fullscreen", "pointerLock", "clipboard-sanitized-write", "keyboardLock", "speaker-selection"]);

interface TabInfoLike {
  id: string;
  incognito: boolean;
}

interface Group {
  callback: (allow: boolean) => void;
  remaining: number;
  done: boolean;
}

const MAX_PENDING_PER_TAB = 8;

interface Pending {
  groups: Group[];
  origin: string;
  kind: PermissionKind;
  tabId: string;
  incognito: boolean;
  requestedAt: number;
}

export function permissionOrigin(uri: string): string | null {
  try {
    const u = new URL(uri);
    return u.host ? `${u.protocol}//${u.host}` : null;
  } catch {
    return null;
  }
}

export function kindsOf(permission: string, details: { mediaTypes?: readonly string[]; mediaType?: string }): PermissionKind[] | null {
  switch (permission) {
    case "media": {
      const types = details.mediaTypes ?? (details.mediaType ? [details.mediaType] : []);
      const out: PermissionKind[] = [];
      if (types.includes("video")) out.push("camera");
      if (types.includes("audio")) out.push("microphone");
      return out;
    }
    case "geolocation":
      return ["geolocation"];
    case "notifications":
      return ["notifications"];
    default:
      return null;
  }
}

export class PermissionManager {
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;
  private sweeper: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: PermissionsStore,
    private readonly tabOf: (wc: WebContents) => TabInfoLike | undefined,
    private readonly ask: (tabId: string, request: { requestId: string; origin: string; kind: PermissionKind }) => void,
    private readonly released: (tabId: string, requestIds: string[]) => void = () => {},
  ) {}

  attach(ses: Session, incognito: boolean): void {
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const tab = this.tabOf(wc);
      const kinds = kindsOf(permission, details as { mediaTypes?: string[] });
      if (kinds === null) return callback(ALLOWED_QUIETLY.has(permission));
      const origin = permissionOrigin((details as { requestingUrl?: string }).requestingUrl || wc.getURL());
      if (!origin || !tab) return callback(false);
      this.request(tab, origin, kinds, incognito, callback);
    });
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
      const kinds = kindsOf(permission, { mediaType: (details as { mediaType?: string }).mediaType });
      if (kinds === null) return ALLOWED_QUIETLY.has(permission);
      const tab = wc ? this.tabOf(wc) : undefined;
      if (incognito || tab?.incognito) return false;
      if (wc && !tab) return false;
      const origin = permissionOrigin(requestingOrigin);
      return !!origin && kinds.length > 0 && kinds.every((k) => this.store.get(origin, k) === "allow");
    });
    this.sweeper ??= setInterval(() => this.releaseExpired(), 30_000);
    this.sweeper.unref();
  }

  request(tab: TabInfoLike, origin: string, kinds: PermissionKind[], incognitoSession: boolean, callback: (allow: boolean) => void): void {
    if (kinds.length === 0) return callback(false);
    const isPrivate = incognitoSession || tab.incognito;
    const values = kinds.map((k) => (isPrivate ? "ask" : this.store.get(origin, k)));
    if (values.includes("deny")) return callback(false);
    const toAsk = kinds.filter((_, i) => values[i] === "ask");
    if (toAsk.length === 0) return callback(true);
    const mine = [...this.pending.values()].filter((p) => p.tabId === tab.id);
    const fresh = toAsk.filter((k) => !mine.some((p) => p.origin === origin && p.kind === k && p.incognito === isPrivate));
    if (mine.length + fresh.length > MAX_PENDING_PER_TAB) return callback(false);
    const group: Group = { callback, remaining: toAsk.length, done: false };
    for (const kind of toAsk) {
      const same = mine.find((p) => p.origin === origin && p.kind === kind && p.incognito === isPrivate);
      if (same) {
        same.groups.push(group);
        continue;
      }
      const requestId = String(this.nextId++);
      this.pending.set(requestId, { groups: [group], origin, kind, tabId: tab.id, incognito: isPrivate, requestedAt: Date.now() });
      this.ask(tab.id, { requestId, origin, kind });
    }
  }

  respond(requestId: string, allow: boolean, remember: boolean): { remembered: boolean } {
    const p = this.pending.get(requestId);
    if (!p) return { remembered: false };
    this.pending.delete(requestId);
    const remembered = remember && !p.incognito;
    if (remembered) this.store.set(p.origin, p.kind, allow ? "allow" : "deny");
    for (const g of p.groups) this.settle(g, allow);
    return { remembered };
  }

  private settle(group: Group, allow: boolean): void {
    if (group.done) return;
    if (!allow) {
      group.done = true;
      group.callback(false);
      return;
    }
    group.remaining--;
    if (group.remaining <= 0) {
      group.done = true;
      group.callback(true);
    }
  }

  private release(ids: string[]): void {
    const byTab = new Map<string, string[]>();
    for (const id of ids) {
      const p = this.pending.get(id);
      this.pending.delete(id);
      if (!p) continue;
      for (const g of p.groups) this.settle(g, false);
      byTab.set(p.tabId, [...(byTab.get(p.tabId) ?? []), id]);
    }
    for (const [tabId, list] of byTab) this.released(tabId, list);
  }

  releaseForTab(tabId: string): void {
    this.release([...this.pending].filter(([, p]) => p.tabId === tabId).map(([id]) => id));
  }

  releaseExpired(): void {
    const now = Date.now();
    this.release([...this.pending].filter(([, p]) => now - p.requestedAt >= PENDING_TIMEOUT_MS).map(([id]) => id));
  }

  releaseAll(): void {
    this.release([...this.pending.keys()]);
  }

  pendingCount(): number {
    return this.pending.size;
  }
}
