import type { TabBudgetRule } from "../settings/settings";
import { normalizeHost } from "../lib/hosts";

export interface Budget {
  cpuPercent: number;
  memoryMb: number;
}

export interface TabSample {
  host: string;
  cpuPercent: number | null;
  memoryBytes: number | null;
  audible: boolean;
  protectedTab: boolean;
  sharedProcess: boolean;
}

export const MAX_LEVEL = 2;

function matches(rule: TabBudgetRule, pageHost: string): boolean {
  const r = normalizeHost(rule.host);
  const p = normalizeHost(pageHost);
  if (r === "" || p === "") return false;
  return p === r || p.endsWith(`.${r}`);
}

export function ruleFor(rules: readonly TabBudgetRule[], host: string): TabBudgetRule | undefined {
  let best: TabBudgetRule | undefined;
  for (const rule of rules) {
    if (matches(rule, host) && (!best || normalizeHost(rule.host).length > normalizeHost(best.host).length)) best = rule;
  }
  return best;
}

function overBudget(sample: TabSample, global: Budget, rule: TabBudgetRule | undefined): boolean {
  const cpuLimit = rule?.cpuPercent ?? global.cpuPercent;
  const memoryLimit = rule?.memoryMb ?? global.memoryMb;
  if (sample.cpuPercent !== null && sample.cpuPercent > cpuLimit) return true;
  if (sample.sharedProcess) return false;
  return sample.memoryBytes !== null && sample.memoryBytes > memoryLimit * 1024 * 1024;
}

export function nextLevel(current: number, sample: TabSample, global: Budget, rules: readonly TabBudgetRule[]): number {
  const rule = ruleFor(rules, sample.host);
  const policy = rule?.policy ?? "auto";
  if (policy === "never" || sample.protectedTab) return 0;
  if (sample.audible && !(rule?.throttleWithAudio ?? false)) return 0;
  const over = policy === "always" ? true : overBudget(sample, global, rule);
  return over ? Math.min(current + 1, MAX_LEVEL) : Math.max(current - 1, 0);
}
