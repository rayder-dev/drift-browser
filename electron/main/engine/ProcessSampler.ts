import { app } from "electron";
import os from "node:os";

export interface ProcessSample {
  pid: number;
  type: string;
  service: string;
  memoryBytes: number;
  cpuPercent: number | null;
  smoothedCpu: number | null;
}

export class ProcessSampler {
  private seen = new Set<number>();
  private smoothed = new Map<number, number>();

  private last: { at: number; rows: ProcessSample[] } | null = null;

  sample(): ProcessSample[] {
    if (this.last && Date.now() - this.last.at < 1000) return this.last.rows;
    const rows = this.read();
    this.last = { at: Date.now(), rows };
    return rows;
  }

  private read(): ProcessSample[] {
    const cores = Math.max(1, os.cpus().length);
    const now = new Set<number>();
    const smoothed = new Map<number, number>();
    const out = app.getAppMetrics().map((m): ProcessSample => {
      now.add(m.pid);
      const raw = m.cpu.percentCPUUsage;
      const known = this.seen.has(m.pid);
      const before = this.smoothed.get(m.pid);
      const average = known ? (before === undefined ? raw : before * 0.7 + raw * 0.3) : undefined;
      if (average !== undefined) smoothed.set(m.pid, average);
      return {
        pid: m.pid,
        type: m.type,
        service: m.serviceName ?? m.name ?? "",
        memoryBytes: m.memory.workingSetSize * 1024,
        cpuPercent: known ? Math.min(100, Math.max(0, raw / cores)) : null,
        smoothedCpu: average ?? null,
      };
    });
    this.seen = now;
    this.smoothed = smoothed;
    return out;
  }
}

export const processSampler = new ProcessSampler();
