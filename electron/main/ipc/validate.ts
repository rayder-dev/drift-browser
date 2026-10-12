// Tiny argument validators. Each throws on bad input and returns the typed value.
// Written by hand on purpose: no schema library in the main process for what is a few checks.

export type Validator<T> = (raw: unknown) => T;

export function record(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("expected object");
  return raw as Record<string, unknown>;
}

export function str(v: unknown, max = 4096): string {
  if (typeof v !== "string" || v.length > max) throw new Error("expected string");
  return v;
}

export function optStr(v: unknown, max = 4096): string | undefined {
  return v === undefined || v === null ? undefined : str(v, max);
}

export function optBool(v: unknown): boolean | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new Error("expected boolean");
  return v;
}

export function bool(v: unknown): boolean {
  if (typeof v !== "boolean") throw new Error("expected boolean");
  return v;
}

export function strList(v: unknown, maxItems = 10_000, maxLen = 8192): string[] {
  if (!Array.isArray(v) || v.length > maxItems) throw new Error("expected list of strings");
  return v.map((x) => str(x, maxLen));
}

/** Command with no arguments: accepts undefined, null or an empty object. */
export const noArgs: Validator<void> = (raw) => {
  if (raw === undefined || raw === null) return;
  if (Object.keys(record(raw)).length > 0) throw new Error("unexpected arguments");
};
