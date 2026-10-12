import { createRequire } from "node:module";

// Port of src-tauri/src/adblock/engine.rs on the same engine (Brave's `adblock` crate, through the
// adblock-rs Node module): rule sets, request checks, cosmetic resources and the block counters.

interface NativeEngine {
  check(url: string, sourceUrl: string, requestType: string, method?: string, debug?: boolean): { should_block: boolean; redirect: string | null };
  urlCosmeticResources(url: string): {
    hide_selectors: string[];
    procedural_actions: string[];
    exceptions: string[];
    injected_script: string;
    generichide: boolean;
  };
  hiddenClassIdSelectors(classes: string[], ids: string[], exceptions: string[]): string[];
  useResources(resources: unknown[]): void;
}
interface NativeModule {
  FilterSet: new (debug: boolean) => { addFilters(rules: string, options?: { permissions?: number }): unknown };
  Engine: new (set: unknown) => NativeEngine;
}

// Loaded on first use: the module is native and tests that do not need the engine should not load it.
const nativeRequire = createRequire(__filename);
const loadNative = (): NativeModule => nativeRequire("adblock-rs") as NativeModule;

/** Lists the browser trusts may use scriptlets and other page-changing rules; others may only block and hide. */
export const TRUSTED_LIST_PERMISSION = 1;
const MAX_TRACKED_SITES = 500;
const MAX_TRACKERS_PER_SITE = 100;

export interface RuleSet {
  trusted: string;
  untrusted: string;
}
export type Verdict = { kind: "allow" } | { kind: "block" } | { kind: "redirect"; dataUrl: string };
export interface TrackerCount {
  host: string;
  count: number;
}
export interface SiteBlockedStats {
  site: string;
  total: number;
  topTrackers: TrackerCount[];
}
export interface PageResources {
  css: string;
  scriptlets: string;
  procedural: string[];
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
};

const sum = (m: Map<string, number>): number => [...m.values()].reduce((a, b) => a + b, 0);

function dropQuietestIfFull(map: Map<string, number>, incoming: string, max: number): void {
  if (map.has(incoming) || map.size < max) return;
  let smallest: string | null = null;
  let smallestCount = Infinity;
  for (const [host, count] of map) {
    if (count < smallestCount || (count === smallestCount && smallest !== null && host < smallest)) {
      smallest = host;
      smallestCount = count;
    }
  }
  if (smallest !== null) map.delete(smallest);
}

/** Adds one block to a bounded map; a full map drops its quietest entry to make room. */
export function recordBlock(stats: Map<string, Map<string, number>>, siteHost: string, trackerHost: string): void {
  if (!stats.has(siteHost) && stats.size >= MAX_TRACKED_SITES) {
    let smallest: string | null = null;
    let smallestTotal = Infinity;
    for (const [host, trackers] of stats) {
      const total = sum(trackers);
      if (total < smallestTotal || (total === smallestTotal && smallest !== null && host < smallest)) {
        smallest = host;
        smallestTotal = total;
      }
    }
    if (smallest !== null) stats.delete(smallest);
  }
  let trackers = stats.get(siteHost);
  if (!trackers) stats.set(siteHost, (trackers = new Map()));
  dropQuietestIfFull(trackers, trackerHost, MAX_TRACKERS_PER_SITE);
  trackers.set(trackerHost, (trackers.get(trackerHost) ?? 0) + 1);
}

/**
 * Turns a procedural filter that is only a style (`##.x:style(...)`) into plain CSS so it needs no
 * script; null when it needs the procedural interpreter.
 */
export function proceduralAsCss(encoded: string): { selector: string; style: string } | null {
  let f: { selector?: { type: string; arg?: string }[]; action?: { type: string; arg?: string } };
  try {
    f = JSON.parse(encoded);
  } catch {
    return null;
  }
  const sel = f.selector ?? [];
  if (sel.length !== 1 || sel[0].type !== "css-selector" || f.action?.type !== "style" || !f.action.arg) return null;
  return { selector: sel[0].arg ?? "", style: f.action.arg };
}

export class AdblockEngine {
  private native: NativeEngine | null = null;
  private baseResources: unknown[] = [];
  private extraResources: unknown[] = [];

  private blockedTotal = 0;
  private readonly tabCounts = new Map<string, number>();
  private readonly tabHosts = new Map<string, Map<string, number>>();
  private readonly siteStats = new Map<string, Map<string, number>>();
  private readonly privateTabs = new Set<string>();

  /** Scriptlet and redirect resources that ship with the browser. */
  setBundledResources(resources: unknown[]): void {
    this.baseResources = resources;
  }

  /** Newer scriptlets downloaded later; they survive every rebuild of the rules. */
  installExtraResources(resources: unknown[]): void {
    this.extraResources = resources;
    this.native?.useResources([...this.baseResources, ...this.extraResources]);
  }

  /** Builds the engine from rules: trusted lists with scriptlet permission, the rest without. */
  replaceRules(rules: RuleSet): void {
    const { FilterSet, Engine } = loadNative();
    const set = new FilterSet(false);
    set.addFilters(rules.trusted, { permissions: TRUSTED_LIST_PERMISSION });
    if (rules.untrusted.trim() !== "") set.addFilters(rules.untrusted);
    const engine = new Engine(set);
    engine.useResources([...this.baseResources, ...this.extraResources]);
    this.native = engine;
  }

  get ready(): boolean {
    return this.native !== null;
  }

  markPrivate(tabId: string): void {
    this.privateTabs.add(tabId);
  }

  /** Decides one request and counts it when blocked. */
  checkRequest(url: string, sourceUrl: string, requestType: string, method: string, tabId: string | null): Verdict {
    if (!this.native) return { kind: "allow" };
    let result: ReturnType<NativeEngine["check"]>;
    try {
      // Without the last argument the engine answers a bare true/false, with no redirect in it.
      result = this.native.check(url, sourceUrl, requestType, method, true);
    } catch {
      return { kind: "allow" };
    }
    if (!result.should_block) return { kind: "allow" };

    this.blockedTotal++;
    const tracker = hostOf(url);
    if (!(tabId !== null && this.privateTabs.has(tabId))) {
      const site = hostOf(sourceUrl);
      if (site && tracker) recordBlock(this.siteStats, site, tracker);
    }
    if (tabId !== null) {
      this.tabCounts.set(tabId, (this.tabCounts.get(tabId) ?? 0) + 1);
      if (tracker) {
        let hosts = this.tabHosts.get(tabId);
        if (!hosts) this.tabHosts.set(tabId, (hosts = new Map()));
        dropQuietestIfFull(hosts, tracker, MAX_TRACKERS_PER_SITE);
        hosts.set(tracker, (hosts.get(tracker) ?? 0) + 1);
      }
    }
    return result.redirect ? { kind: "redirect", dataUrl: result.redirect } : { kind: "block" };
  }

  /** What a page gets for its address: hiding CSS, scriptlets and the filters that need the interpreter. */
  pageResources(url: string): PageResources {
    if (!this.native) return { css: "", scriptlets: "", procedural: [] };
    const r = this.native.urlCosmeticResources(url);
    let css = "";
    if (r.hide_selectors.length > 0) css += `${r.hide_selectors.join(",")}{display:none!important}`;
    const procedural: string[] = [];
    for (const encoded of r.procedural_actions) {
      const plain = proceduralAsCss(encoded);
      if (plain) css += `${plain.selector}{${plain.style}}`;
      else procedural.push(encoded);
    }
    return { css, scriptlets: r.injected_script, procedural };
  }

  /** Generic hiding rules for the classes and ids found on the page; empty when the site opts out. */
  genericSelectors(url: string, classes: string[], ids: string[]): string {
    if (!this.native) return "";
    const r = this.native.urlCosmeticResources(url);
    if (r.generichide) return "";
    const selectors = this.native.hiddenClassIdSelectors(classes, ids, r.exceptions);
    return selectors.length === 0 ? "" : `${selectors.join(",")}{display:none!important}`;
  }

  blockedCount(): number {
    return this.blockedTotal;
  }

  tabBlockedCount(tabId: string): number {
    return this.tabCounts.get(tabId) ?? 0;
  }

  resetTabCount(tabId: string): void {
    this.tabCounts.delete(tabId);
    this.tabHosts.delete(tabId);
  }

  forgetTab(tabId: string): void {
    this.resetTabCount(tabId);
    this.privateTabs.delete(tabId);
  }

  tabBlockedHosts(tabId: string, limit: number): TrackerCount[] {
    return [...(this.tabHosts.get(tabId) ?? [])]
      .map(([host, count]) => ({ host, count }))
      .sort((a, b) => b.count - a.count || (a.host < b.host ? -1 : 1))
      .slice(0, limit);
  }

  siteStatsList(limit: number): SiteBlockedStats[] {
    return [...this.siteStats]
      .map(([site, trackers]) => ({
        site,
        total: sum(trackers),
        topTrackers: [...trackers].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count).slice(0, 40),
      }))
      .sort((a, b) => b.total - a.total)
      .slice(0, limit);
  }

  clearStats(): void {
    this.blockedTotal = 0;
    this.siteStats.clear();
    this.tabCounts.clear();
    this.tabHosts.clear();
  }
}
