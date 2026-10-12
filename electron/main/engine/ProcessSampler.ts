import { app } from "electron";
import os from "node:os";

/** What the engine knows about one of its processes at one moment. */
export interface ProcessSample {
  pid: number;
  /** The engine's own word for it: "Browser", "Tab", "GPU", "Utility"... */
  type: string;
  /** The service a utility process runs ("Network Service"), when it says. */
  service: string;
  memoryBytes: number;
  /** 0-100 across all processors; null on the first reading of a process (a rate needs two). */
  cpuPercent: number | null;
}

/**
 * Memory and processor figures for every process the browser has started. The engine reports processor
 * use as a rate since the previous reading, so the first reading of a process has nothing to be a rate
 * against and is reported as unknown rather than as zero.
 */
export class ProcessSampler {
  private seen = new Set<number>();

  sample(): ProcessSample[] {
    const cores = Math.max(1, os.cpus().length);
    const now = new Set<number>();
    const out = app.getAppMetrics().map((m): ProcessSample => {
      now.add(m.pid);
      const raw = m.cpu.percentCPUUsage;
      return {
        pid: m.pid,
        type: m.type,
        service: m.serviceName ?? m.name ?? "",
        memoryBytes: m.memory.workingSetSize * 1024,
        // The engine counts one fully busy core as 100; the figure shown is of the whole machine.
        cpuPercent: this.seen.has(m.pid) ? Math.min(100, Math.max(0, raw / cores)) : null,
      };
    });
    this.seen = now;
    return out;
  }
}

/** One for the whole browser: two samplers reading in turn would each shorten the other's averaging window. */
export const processSampler = new ProcessSampler();
