export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Splits a URL into a bold-domain / muted-path pair for the address bar's
 * display state. Falls back to treating the whole string as "domain" with no
 * path when it isn't a parseable URL (e.g. a search query being typed).
 *
 * Uses `host`, not `hostname`, so a non-default port stays visible: the port
 * is part of the origin, and rendering `https://example.com:8443/login` as
 * plain `example.com` made a page on an attacker-chosen port read exactly
 * like the real site on 443. (`host` omits the port when it's the scheme's
 * default, so the ordinary case is unchanged.) */
/** An address as a list row shows it: without the `http(s)://` in front,
 * as Chrome's history and bookmarks do. In the monospaced URL column the
 * narrow slashes sat in wide cells and read as "https:// site.ru", and the
 * scheme pushed the part that tells pages apart further into the ellipsis.
 * The full address stays in the row's tooltip. */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, "");
}

export function splitAddress(url: string): { domain: string; path: string } {
  try {
    const parsed = new URL(url);
    // Only http(s) has a domain worth emphasising over its path. Splitting
    // `browser://settings` the same way rendered it as a bare, unattributed
    // "settings", and `file:///C:/notes.txt` as an all-muted path with no
    // domain at all — both read as fragments of an address rather than an
    // address. These schemes stay whole and fully legible.
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { domain: url, path: "" };
    }
    const path = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}${parsed.hash}`;
    return { domain: parsed.host.replace(/^www\./, ""), path };
  } catch {
    return { domain: url, path: "" };
  }
}

/** Splits a URL into muted-prefix / bold-host / muted-suffix for the
 * "show full URL" display mode, which otherwise renders the literal string
 * as one undifferentiated span.
 *
 * That setting exists to show the *whole* address, unlike the normal
 * domain/path split — so this still reconstructs the whole thing, just from
 * `URL`'s parsed fields rather than the raw string, which is what makes the
 * host identifiable at all: `https://real-site.com@evil.com/` has
 * `evil.com` as its actual host (userinfo ends at `@`), but shown as one
 * flat bold string it reads as "real-site.com" at a glance — the exact
 * userinfo-confusion pattern general-purpose browsers stopped rendering
 * plainly years ago. Bolding only `host` here, the same as `splitAddress`
 * does, keeps "full URL" from being a way to defeat that. */
export function splitFullAddress(url: string): { prefix: string; host: string; suffix: string } {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { prefix: "", host: url, suffix: "" };
    }
    const userinfo = parsed.username
      ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ""}@`
      : "";
    return {
      prefix: `${parsed.protocol}//${userinfo}`,
      host: parsed.host,
      suffix: `${parsed.pathname}${parsed.search}${parsed.hash}`,
    };
  } catch {
    return { prefix: "", host: url, suffix: "" };
  }
}

export function faviconUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.protocol}//${parsed.host}/favicon.ico`;
  } catch {
    return null;
  }
}

const AVATAR_COLORS = ["#ef4b4b", "#5b8cff", "#8b8fa3", "#22c55e", "#f59e0b", "#8b5cf6"];

export function avatarColor(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}
