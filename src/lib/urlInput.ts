import { buildSearchUrl } from "./searchEngine";
import { CustomEngine } from "./ipcApi";

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

const NAVIGABLE_SCHEMES = ["http://", "https://"];

const OCTET = "(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_RE = new RegExp(`^${OCTET}(\\.${OCTET}){3}(:\\d+)?([/?#].*)?$`);

function hasNavigableScheme(input: string): boolean {
  const lower = input.toLowerCase();
  return NAVIGABLE_SCHEMES.some((scheme) => lower.startsWith(scheme));
}

function lastHostLabel(input: string): string {
  const host = input.split(/[/?#]/, 1)[0];
  const labels = host.split(".");
  return labels[labels.length - 1] ?? "";
}

export function withDotCom(input: string): string {
  const trimmed = input.trim();
  return /^[\p{L}\p{N}-]+$/u.test(trimmed) ? `www.${trimmed}.com` : input;
}

export function isProbablyUrl(input: string): boolean {
  const trimmed = input.trim();
  if (/\s/.test(trimmed)) return false;
  if (SCHEME_RE.test(trimmed)) {
    if (!hasNavigableScheme(trimmed)) return false;
    return trimmed.replace(SCHEME_RE, "").split(/[/?#]/, 1)[0] !== "";
  }
  const authority = trimmed.split(/[/?#]/, 1)[0];
  if (authority.includes("@")) return false;
  const port = /:(\d+)$/.exec(authority);
  if (port && Number(port[1]) > 65535) return false;
  if (/^\[[0-9a-f:.]+\](:\d+)?$/i.test(authority)) return true;
  if (authority.includes(":") && !/^[^:]+:\d+$/.test(authority)) return false;
  if (/^localhost(:\d+)?([/?#].*)?$/i.test(trimmed)) return true;
  if (IPV4_RE.test(trimmed)) return true;
  if (!/^[^\s/]+\.[^\s/]{2,}(\/.*)?$/.test(trimmed)) return false;
  const host = authority.replace(/:\d+$/, "").replace(/\.$/, "");
  const label = "[\\p{L}\\p{N}_]([\\p{L}\\p{N}_-]*[\\p{L}\\p{N}_])?";
  if (!new RegExp(`^${label}(\\.${label})*$`, "u").test(host)) return false;
  if ([...(host.split(".").pop() ?? "")].length < 2) return false;
  return !/^\d+$/.test(lastHostLabel(trimmed));
}

const LOCAL_SUFFIXES = [".local", ".lan", ".home.arpa", ".internal", ".localhost"];

function isLocalAddress(input: string): boolean {
  if (IPV4_RE.test(input)) return true;
  const host = input.split(/[/?#]/, 1)[0].replace(/:\d+$/, "").toLowerCase();
  if (host.startsWith("[")) return true;
  return host === "localhost" || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export interface ResolvedInput {
  url: string;
  httpFallback: boolean;
}

export function resolveInput(
  input: string,
  searchEngine: string,
  customSearchUrl: string,
  customEngines?: CustomEngine[],
): ResolvedInput {
  const trimmed = input.trim();
  if (isProbablyUrl(trimmed)) {
    if (hasNavigableScheme(trimmed)) return { url: trimmed, httpFallback: false };
    if (isLocalAddress(trimmed)) return { url: `http://${trimmed}`, httpFallback: false };
    return { url: `https://${trimmed}`, httpFallback: true };
  }
  return {
    url: searchUrlFor(trimmed, searchEngine, customSearchUrl, customEngines),
    httpFallback: false,
  };
}

export function resolveInputToUrl(
  input: string,
  searchEngine: string,
  customSearchUrl: string,
  customEngines?: CustomEngine[],
): string {
  return resolveInput(input, searchEngine, customSearchUrl, customEngines).url;
}

function searchUrlFor(
  trimmed: string,
  searchEngine: string,
  customSearchUrl: string,
  customEngines?: CustomEngine[],
): string {
  const engine = matchKeyword(trimmed, customEngines);
  if (engine) {
    return buildSearchUrl(engine.query, engine.keyword, customSearchUrl, customEngines);
  }
  return buildSearchUrl(trimmed, searchEngine, customSearchUrl, customEngines);
}

function matchKeyword(
  input: string,
  customEngines?: CustomEngine[],
): { keyword: string; query: string } | null {
  if (!customEngines || customEngines.length === 0) return null;
  const at = input.indexOf(" ");
  if (at <= 0) return null;
  const keyword = input.slice(0, at).toLowerCase();
  const query = input.slice(at + 1).trim();
  if (!query) return null;
  return customEngines.some((e) => e.keyword === keyword) ? { keyword, query } : null;
}
