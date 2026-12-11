const on = process.env.DRIFT_TIMING === "1";
let last = 0;

export function mark(label: string): void {
  if (!on) return;
  const now = Math.round(process.uptime() * 1000);
  console.info(`[startup] ${String(now).padStart(5)} ms  (+${String(now - last).padStart(4)})  ${label}`);
  last = now;
}
