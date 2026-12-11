import { session, type Session } from "electron";
import { randomUUID } from "node:crypto";

export type SessionKey = { kind: "regular" } | { kind: "profile"; id: string } | { kind: "private"; id: string };

type Initialiser = (ses: Session, key: SessionKey) => void;

export class SessionManager {
  private readonly sessions = new Map<string, Session>();
  private readonly initialisers: Initialiser[] = [];

  onSessionCreated(fn: Initialiser): void {
    this.initialisers.push(fn);
    for (const [name, ses] of this.sessions) fn(ses, this.keyOf(name));
  }

  newPrivateKey(): SessionKey {
    return { kind: "private", id: randomUUID() };
  }

  get(key: SessionKey): Session {
    const name = this.partitionOf(key);
    let ses = this.sessions.get(name);
    if (!ses) {
      ses = session.fromPartition(name);
      this.sessions.set(name, ses);
      try {
        for (const fn of this.initialisers) fn(ses, key);
      } catch (e) {
        this.sessions.delete(name);
        throw e;
      }
    }
    return ses;
  }

  async dispose(key: SessionKey): Promise<void> {
    if (key.kind !== "private") return;
    const name = this.partitionOf(key);
    const ses = this.sessions.get(name);
    if (!ses) return;
    this.sessions.delete(name);
    for (const clear of [() => ses.clearStorageData(), () => ses.clearCache(), () => ses.clearAuthCache(), () => ses.clearHostResolverCache()]) {
      try {
        await clear();
      } catch (e) {
        console.warn("could not clear part of a private session:", e);
      }
    }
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
