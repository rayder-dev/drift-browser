import type { TabBudgetRule } from "../settings/settings";
import { normalizeHost } from "../lib/hosts";

// Port of src-tauri/src/throttle/policy.rs: deciding how hard a background tab should be throttled.
// Everything here is a pure function of a tab's measurements, its current level and the user's rules.
//
// A budget rather than a hard cap, because neither number can be enforced on a renderer process:
// crossing one starts slowing the page's own timers down, the only lever a browser has over a script
// that will not stop on its own.

export interface Budget {
  cpuPercent: number;
  memoryMb: number;
}

/** What the sweep knows about one tab at the moment it decides. */
export interface TabSample {
  host: string;
  /** Null while unknown: a renderer's first-ever CPU reading has nothing to be a rate against, and an unknown is not evidence of overuse. */
  cpuPercent: number | null;
  memoryBytes: number | null;
  /** True while the tab is making an audible sound right now. */
  audible: boolean;
  /** Pinned, or with suspension turned off for that tab: both already mean "this tab matters more" elsewhere. */
  protectedTab: boolean;
  /** Several tabs in one renderer share its working set, so the figure is the group's. */
  sharedProcess: boolean;
}

/** Above this the page has no timers left to slow down; the only step left is suspension. */
export const MAX_LEVEL = 2;

function matches(rule: TabBudgetRule, pageHost: string): boolean {
  const r = normalizeHost(rule.host);
  const p = normalizeHost(pageHost);
  if (r === "" || p === "") return false;
  return p === r || p.endsWith(`.${r}`);
}

/** The most specific rule for `host`; the longest host wins, so music.youtube.com beats youtube.com whatever was typed first. */
export function ruleFor(rules: readonly TabBudgetRule[], host: string): TabBudgetRule | undefined {
  let best: TabBudgetRule | undefined;
  for (const rule of rules) {
    if (matches(rule, host) && (!best || normalizeHost(rule.host).length > normalizeHost(best.host).length)) best = rule;
  }
  return best;
}

/**
 * Whether either half of the budget is exceeded. Memory from a shared renderer is not held against the
 * tab (the figure belongs to every tab in that process); CPU is, since a process pegging a core is worth
 * slowing down whichever of its tabs is responsible.
 */
function overBudget(sample: TabSample, global: Budget, rule: TabBudgetRule | undefined): boolean {
  const cpuLimit = rule?.cpuPercent ?? global.cpuPercent;
  const memoryLimit = rule?.memoryMb ?? global.memoryMb;
  if (sample.cpuPercent !== null && sample.cpuPercent > cpuLimit) return true;
  if (sample.sharedProcess) return false;
  return sample.memoryBytes !== null && sample.memoryBytes > memoryLimit * 1024 * 1024;
}

/**
 * The level a tab should be at now, given where it is already. Movement is one step at a time in both
 * directions: up, because the gentler level is often enough; down, because a page that has just gone
 * quiet under throttling is partly quiet because of it, and dropping the brake at once invites it
 * straight back over the line.
 */
export function nextLevel(current: number, sample: TabSample, global: Budget, rules: readonly TabBudgetRule[]): number {
  const rule = ruleFor(rules, sample.host);
  const policy = rule?.policy ?? "auto";
  if (policy === "never" || sample.protectedTab) return 0;
  // A tab making sound is doing the thing it was left open to do; a throttled player stutters.
  if (sample.audible && !(rule?.throttleWithAudio ?? false)) return 0;
  const over = policy === "always" ? true : overBudget(sample, global, rule);
  return over ? Math.min(current + 1, MAX_LEVEL) : Math.max(current - 1, 0);
}
