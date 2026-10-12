import { session, type Session } from "electron";
import { randomUUID } from "node:crypto";

export type SessionKey = { kind: "regular" } | { kind: "profile"; id: string } | { kind: "private"; id: string };

type Initialiser = (ses: Session, key: SessionKey) => void;

/**
 * Decides which Electron session a tab lives in and runs every registered
 * initialiser exactly once on each new session. Features (request filtering,
 * downloads, permissions, preload scripts, extensions) hook in here and never
 * touch `session.*` on their own, so a later extension layer is one more initialiser.
 */
export class SessionManager {
  private readonly sessions = new Map<string, Session>();
  private readonly initialisers: Initialiser[] = [];

  onSessionCreated(fn: Initialiser): void {
    this.initialisers.push(fn);
    for (const [name, ses] of this.sessions) fn(ses, this.keyOf(name));
  }

  /** Key of a private session that has not been used yet. */
  newPrivateKey(): SessionKey {
    return { kind: "private", id: randomUUID() };
  }

  get(key: SessionKey): Session {
    const name = this.partitionOf(key);
    let ses = this.sessions.get(name);
    if (!ses) {
      ses = session.fromPartition(name);
      this.sessions.set(name, ses);
      for (const fn of this.initialisers) fn(ses, key);
    }
    return ses;
  }

  /** Drops a private session's data once its window is gone. */
  async dispose(key: SessionKey): Promise<void> {
    if (key.kind !== "private") return;
    const name = this.partitionOf(key);
    const ses = this.sessions.get(name);
    if (!ses) return;
    await ses.clearStorageData();
    await ses.clearCache();
    this.sessions.delete(name);
  }

  partitionOf(key: SessionKey): string {
    switch (key.kind) {
      case "regular":
        return "persist:drift";
      case "profile":
        return `persist:profile-${key.id}`;
      case "private":
        return `drift-private-${key.id}`;
    }
  }

  private keyOf(partition: string): SessionKey {
    if (partition === "persist:drift") return { kind: "regular" };
    if (partition.startsWith("persist:profile-")) return { kind: "profile", id: partition.slice("persist:profile-".length) };
    return { kind: "private", id: partition.slice("drift-private-".length) };
  }
}
