import path from "node:path";
import { internalAddressOf } from "../../shared/internalPages";
import { readJson, writeAtomic } from "../storage/atomicFile";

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

function withOwnAddress(tab: WorkspaceTab): WorkspaceTab {
  const own = typeof tab.url === "string" ? internalAddressOf(tab.url) : null;
  return own ? { ...tab, url: own } : tab;
}

export class SessionStore {
  private previous: Session | null;
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly file: string;

  constructor(profileDir: string) {
    this.file = path.join(profileDir, "session.json");
    const raw = readJson<Partial<Session>>(this.file);
    const tabs = raw && Array.isArray(raw.tabs) ? raw.tabs.filter((t): t is WorkspaceTab => typeof t === "object" && t !== null && typeof t.url === "string") : null;
    const groups = raw && Array.isArray(raw.groups) ? raw.groups.filter((g): g is WorkspaceGroup => typeof g === "object" && g !== null && typeof g.id === "string") : [];
    this.previous = raw && tabs ? { savedAt: Number(raw.savedAt) || 0, tabs: tabs.map(withOwnAddress), groups } : null;
  }

  get(): Session | null {
    return this.previous;
  }

  clear(): void {
    this.previous = null;
    writeAtomic(this.file, "null");
  }

  saveWindow(label: string, tabs: WorkspaceTab[], groups: WorkspaceGroup[]): void {
    this.snapshots.set(label, { tabs: tabs.map(withOwnAddress), groups });
    this.persist();
  }

  forgetWindow(label: string): void {
    if (this.snapshots.delete(label)) this.persist();
  }

  private persist(): void {
    const ordered = [...this.snapshots.entries()].sort(([a], [b]) =>
      a === "main" ? -1 : b === "main" ? 1 : a.localeCompare(b, "en", { numeric: true }),
    );
    const tabs = ordered.flatMap(([, s]) => s.tabs);
    const groups = ordered.flatMap(([, s]) => s.groups);
    const session: Session = { savedAt: Date.now(), tabs, groups };
    writeAtomic(this.file, JSON.stringify(session, null, 2));
  }
}
