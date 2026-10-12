import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

// Port of src-tauri/src/workspaces/session.rs: the open tabs, saved when a window closes so the
// next launch can offer them back. Same file (session.json) and shape.

export interface WorkspaceTab {
  url: string;
  title: string;
  pinned: boolean;
  groupId?: string | null;
}

export interface WorkspaceGroup {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
}

export interface Session {
  savedAt: number;
  tabs: WorkspaceTab[];
  groups: WorkspaceGroup[];
}

type Snapshot = { tabs: WorkspaceTab[]; groups: WorkspaceGroup[] };

export class SessionStore {
  private session: Session | null;
  /** The latest tabs of each open window, by window label; the file holds all of them together. */
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly file: string;

  constructor(profileDir: string) {
    this.file = path.join(profileDir, "session.json");
    const raw = readJson<Partial<Session>>(this.file);
    this.session = raw && Array.isArray(raw.tabs) ? { savedAt: Number(raw.savedAt) || 0, tabs: raw.tabs, groups: Array.isArray(raw.groups) ? raw.groups : [] } : null;
  }

  /** What the last run left behind, or null. */
  get(): Session | null {
    return this.session;
  }

  clear(): void {
    this.session = null;
    writeAtomic(this.file, "null");
  }

  /** Records one window's tabs; the saved session is every window's, the first window's first. */
  saveWindow(label: string, tabs: WorkspaceTab[], groups: WorkspaceGroup[]): void {
    this.snapshots.set(label, { tabs, groups });
    this.persist();
  }

  /** A window that was closed on purpose is not brought back next time. */
  forgetWindow(label: string): void {
    if (this.snapshots.delete(label)) this.persist();
  }

  private persist(): void {
    const ordered = [...this.snapshots.entries()].sort(([a], [b]) => (a === "main" ? -1 : b === "main" ? 1 : a < b ? -1 : a > b ? 1 : 0));
    const tabs = ordered.flatMap(([, s]) => s.tabs);
    const groups = ordered.flatMap(([, s]) => s.groups);
    this.session = { savedAt: Date.now(), tabs, groups };
    writeAtomic(this.file, JSON.stringify(this.session, null, 2));
  }
}
