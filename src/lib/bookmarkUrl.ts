const VOLATILE_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
  "fbclid",
  "yclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "si",
]);

const YOUTUBE_PARAMS = new Set(["index", "start_radio", "rv", "pp", "feature", "ab_channel"]);

export function canonicalBookmarkUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url.trim();
  }

  if (!/^#[/!]/.test(parsed.hash)) parsed.hash = "";
  const youtube = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(parsed.hostname.toLowerCase());
  const kept = parsed.search
    .slice(1)
    .split("&")
    .filter((piece) => {
      if (piece === "") return false;
      const raw = piece.split("=", 1)[0];
      let key = raw;
      try {
        key = decodeURIComponent(raw);
      } catch {
        void 0;
      }
      key = key.toLowerCase();
      return !(VOLATILE_PARAMS.has(key) || (youtube && YOUTUBE_PARAMS.has(key)));
    });
  parsed.search = kept.length > 0 ? `?${kept.join("&")}` : "";
  return parsed.toString().replace(/\?$/, "");
}

export function isSameBookmarkTarget(a: string, b: string): boolean {
  return canonicalBookmarkUrl(a) === canonicalBookmarkUrl(b);
}
