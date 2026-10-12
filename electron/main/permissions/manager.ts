import type { Session, WebContents } from "electron";
import type { PermissionKind, PermissionsStore } from "./storage";

/** A question nobody answers within this long is answered "no". */
export const PENDING_TIMEOUT_MS = 180_000;

/**
 * Permissions the browser does not ask about. Electron allows everything a page asks for unless
 * told otherwise (WebView2 asked), so each one is decided here: harmless ones are allowed,
 * everything else is refused.
 */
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

interface Pending {
  group: Group;
  origin: string;
  kind: PermissionKind;
  tabId: string;
  incognito: boolean;
  requestedAt: number;
}

/** `scheme://host[:port]`, the unit a decision is stored under. */
export function permissionOrigin(uri: string): string | null {
  try {
    const u = new URL(uri);
    return u.host ? `${u.protocol}//${u.host}` : null;
  } catch {
    return null;
  }
}

/** The managed kinds a page's request needs a decision for; null if the request is not one of ours. */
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

/**
 * Camera, microphone, location and notification requests: answered from the stored decision for the
 * site, or put to the person in the prompt panel. Port of src-tauri/src/permissions/native.rs.
 * A private tab never reads or writes the stored decisions: it always asks.
 */
export class PermissionManager {
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;
  private sweeper: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: PermissionsStore,
    private readonly tabOf: (wc: WebContents) => TabInfoLike | undefined,
    /** Tells the window the tab is in that a question is waiting. */
    private readonly ask: (tabId: string, request: { requestId: string; origin: string; kind: PermissionKind }) => void,
  ) {}

  /** Starts answering permission requests of every page in a session. */
  attach(ses: Session, incognito: boolean): void {
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const tab = this.tabOf(wc);
      const kinds = kindsOf(permission, details as { mediaTypes?: string[] });
      if (kinds === null) return callback(ALLOWED_QUIETLY.has(permission));
      const origin = permissionOrigin((details as { requestingUrl?: string }).requestingUrl || wc.getURL());
      if (!origin || !tab) return callback(false);
      this.request(tab, origin, kinds, incognito, callback);
    });
    // Asked without a prompt (navigator.permissions.query, Notification.permission): only a stored "allow" says yes.
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
      const kinds = kindsOf(permission, { mediaType: (details as { mediaType?: string }).mediaType });
      if (kinds === null) return ALLOWED_QUIETLY.has(permission);
      const tab = wc ? this.tabOf(wc) : undefined;
      if (incognito || tab?.incognito) return false;
      const origin = permissionOrigin(requestingOrigin);
      return !!origin && kinds.length > 0 && kinds.every((k) => this.store.get(origin, k) === "allow");
    });
    this.sweeper ??= setInterval(() => this.releaseExpired(), 30_000);
    this.sweeper.unref();
  }

  /**
   * One request from a page for the given kinds: answered at once from what is stored (a refusal
   * for any one kind refuses all), or put to the person for each kind still undecided.
   */
  request(tab: TabInfoLike, origin: string, kinds: PermissionKind[], incognitoSession: boolean, callback: (allow: boolean) => void): void {
    if (kinds.length === 0) return callback(false);
    const isPrivate = incognitoSession || tab.incognito;
    const values = kinds.map((k) => (isPrivate ? "ask" : this.store.get(origin, k)));
    if (values.includes("deny")) return callback(false);
    const toAsk = kinds.filter((_, i) => values[i] === "ask");
    if (toAsk.length === 0) return callback(true);
    const group: Group = { callback, remaining: toAsk.length, done: false };
    for (const kind of toAsk) {
      const requestId = String(this.nextId++);
      this.pending.set(requestId, { group, origin, kind, tabId: tab.id, incognito: isPrivate, requestedAt: Date.now() });
      this.ask(tab.id, { requestId, origin, kind });
    }
  }

  /** The person answered a prompt. With `remember`, the answer is kept for the site (never for a private tab). */
  respond(requestId: string, allow: boolean, remember: boolean): { remembered: boolean } {
    const p = this.pending.get(requestId);
    if (!p) return { remembered: false };
    this.pending.delete(requestId);
    const remembered = remember && !p.incognito;
    if (remembered) this.store.set(p.origin, p.kind, allow ? "allow" : "deny");
    this.settle(p.group, allow);
    return { remembered };
  }

  /** A "no" ends the whole request at once; a "yes" waits for the other questions of the same request. */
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
    for (const id of ids) {
      const p = this.pending.get(id);
      this.pending.delete(id);
      if (p) this.settle(p.group, false);
    }
  }

  /** A closed tab's questions are answered "no" so the page is not left waiting. */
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
