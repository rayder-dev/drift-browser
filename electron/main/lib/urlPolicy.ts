import { normalizeHost } from "./hosts";

const ALLOWED_SCHEMES = new Set(["http:", "https:", "about:", "browser:"]);

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function isNavigable(url: string): boolean {
  const u = parse(url);
  return u !== null && ALLOWED_SCHEMES.has(u.protocol);
}

export function isWebContent(url: string): boolean {
  const u = parse(url);
  return u !== null && (u.protocol === "http:" || u.protocol === "https:");
}

export function hostMatchesList(list: readonly string[], host: string): boolean {
  const h = normalizeHost(host);
  if (list.length === 0 || h === "") return false;
  return list.some((entry) => {
    const e = normalizeHost(entry);
    return e !== "" && (h === e || h.endsWith(`.${e}`));
  });
}
