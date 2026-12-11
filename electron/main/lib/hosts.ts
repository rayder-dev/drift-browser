export function normalizeHost(input: string): string {
  let s = input.trim().toLowerCase();
  const scheme = s.indexOf("://");
  if (scheme >= 0) s = s.slice(scheme + 3);
  s = s.split(/[/?#]/, 1)[0] ?? s;
  s = s.slice(s.lastIndexOf("@") + 1);
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    if (end >= 0) s = s.slice(0, end + 1);
  } else if (s.split(":").length <= 2) {
    const colon = s.lastIndexOf(":");
    if (colon >= 0 && /^\d*$/.test(s.slice(colon + 1))) s = s.slice(0, colon);
  }
  while (s.startsWith("www.") && s.indexOf(".", 4) !== -1) s = s.slice(4);
  return s.replace(/^\.+|\.+$/g, "");
}

export function normalizeHostList(list: string[]): string[] {
  return list.map(normalizeHost).filter((h) => h !== "");
}
