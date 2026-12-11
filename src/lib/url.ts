export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, "");
}

export function splitAddress(url: string): { domain: string; path: string } {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { domain: url, path: "" };
    }
    const path = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}${parsed.hash}`;
    return { domain: parsed.host.replace(/^www\./, ""), path };
  } catch {
    return { domain: url, path: "" };
  }
}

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
