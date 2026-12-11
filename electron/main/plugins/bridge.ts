import { randomBytes, timingSafeEqual } from "node:crypto";

export const REPLY_TIMEOUT_MS = 10_000;

interface Pending {
  pluginId: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class PendingRequests {
  private readonly waiting = new Map<string, Pending>();

  wait(requestId: string, pluginId: string, timeoutMs = REPLY_TIMEOUT_MS, timeoutMessage = "plugin background did not reply in time"): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(requestId);
        reject(new Error(timeoutMessage));
      }, timeoutMs);
      timer.unref();
      this.waiting.set(requestId, { pluginId, resolve, reject, timer });
    });
  }

  newId(): string {
    return randomBytes(16).toString("hex");
  }

  resolve(callerPluginId: string, requestId: string, value: unknown): boolean {
    const p = this.waiting.get(requestId);
    if (!p || p.pluginId !== callerPluginId) return false;
    this.waiting.delete(requestId);
    clearTimeout(p.timer);
    p.resolve(value);
    return true;
  }

  cancel(requestId: string, error?: Error): void {
    const p = this.waiting.get(requestId);
    if (!p) return;
    this.waiting.delete(requestId);
    clearTimeout(p.timer);
    if (error) p.reject(error);
  }

  hasFor(pluginId: string): boolean {
    for (const p of this.waiting.values()) if (p.pluginId === pluginId) return true;
    return false;
  }

  cancelFor(pluginId: string): void {
    for (const [id, p] of this.waiting) {
      if (p.pluginId === pluginId) this.cancel(id, new Error("plugin background closed before replying"));
    }
  }
}

export class ContentScriptNonces {
  private readonly byTab = new Map<string, Map<string, string>>();

  issue(tabId: string, pluginId: string): string {
    const nonce = randomBytes(16).toString("hex");
    let plugins = this.byTab.get(tabId);
    if (!plugins) this.byTab.set(tabId, (plugins = new Map()));
    plugins.set(pluginId, nonce);
    return nonce;
  }

  verify(tabId: string, pluginId: string, candidate: string): boolean {
    const expected = this.byTab.get(tabId)?.get(pluginId);
    if (!expected || expected.length !== candidate.length) return false;
    return timingSafeEqual(Buffer.from(expected), Buffer.from(candidate));
  }

  clear(tabId: string): void {
    this.byTab.delete(tabId);
  }
}
