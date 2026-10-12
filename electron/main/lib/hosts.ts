/**
 * Port of url_policy::normalize_host: a pasted URL is reduced to its host, lowercased,
 * without credentials, port, leading `www.` or stray dots. A rule written for
 * `example.com` therefore applies on `www.example.com` too, which is what whoever types it means.
 */
export function normalizeHost(input: string): string {
  let s = input.trim().toLowerCase();
  const scheme = s.indexOf("://");
  if (scheme >= 0) s = s.slice(scheme + 3);
  s = s.split(/[/?#]/, 1)[0] ?? s;
  s = s.slice(s.lastIndexOf("@") + 1);
  const colon = s.lastIndexOf(":");
  if (colon >= 0 && /^\d*$/.test(s.slice(colon + 1))) s = s.slice(0, colon);
  while (s.startsWith("www.")) s = s.slice(4);
  return s.replace(/^\.+|\.+$/g, "");
}

export function normalizeHostList(list: string[]): string[] {
  return list.map(normalizeHost).filter((h) => h !== "");
}
