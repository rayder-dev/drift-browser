import { N_ } from "../i18n";

/** What a blocked host is for, in words a person would use. */
export type TrackerCategory = "advertising" | "analytics" | "social" | "other";

export const CATEGORY_LABELS: Record<TrackerCategory, string> = {
  advertising: N_("Advertising"),
  analytics: N_("Analytics"),
  social: N_("Social media"),
  other: N_("Other trackers"),
};

/** The order categories are listed in. */
export const CATEGORY_ORDER: TrackerCategory[] = ["advertising", "analytics", "social", "other"];

// Registrable domains of the trackers that turn up on most pages. Anything
// not listed is "other" – a guess from the name would be wrong as often as
// right, and "other trackers" is an honest answer.
const KNOWN: Record<string, TrackerCategory> = {
  "doubleclick.net": "advertising",
  "googlesyndication.com": "advertising",
  "googleadservices.com": "advertising",
  "adservice.google.com": "advertising",
  "adnxs.com": "advertising",
  "criteo.com": "advertising",
  "criteo.net": "advertising",
  "taboola.com": "advertising",
  "outbrain.com": "advertising",
  "pubmatic.com": "advertising",
  "rubiconproject.com": "advertising",
  "openx.net": "advertising",
  "adsrvr.org": "advertising",
  "amazon-adsystem.com": "advertising",
  "moatads.com": "advertising",
  "smartadserver.com": "advertising",
  "yandexadexchange.net": "advertising",
  "an.yandex.ru": "advertising",
  "mc.yandex.ru": "analytics",
  "google-analytics.com": "analytics",
  "googletagmanager.com": "analytics",
  "analytics.google.com": "analytics",
  "hotjar.com": "analytics",
  "scorecardresearch.com": "analytics",
  "quantserve.com": "analytics",
  "segment.io": "analytics",
  "segment.com": "analytics",
  "mixpanel.com": "analytics",
  "amplitude.com": "analytics",
  "clarity.ms": "analytics",
  "top.mail.ru": "analytics",
  "liveinternet.ru": "analytics",
  "facebook.net": "social",
  "facebook.com": "social",
  "twitter.com": "social",
  "ads-twitter.com": "social",
  "linkedin.com": "social",
  "licdn.com": "social",
  "pinterest.com": "social",
  "tiktok.com": "social",
  "snapchat.com": "social",
  "vk.com": "social",
};

/** `host` itself or the closest parent domain that is in the table. */
export function trackerCategory(host: string): TrackerCategory {
  let name = host.toLowerCase();
  while (name) {
    const hit = KNOWN[name];
    if (hit) return hit;
    const dot = name.indexOf(".");
    if (dot < 0) break;
    name = name.slice(dot + 1);
  }
  return "other";
}

/** `items` split by category, in `CATEGORY_ORDER`, empty categories left out.
 * Order inside a category is the order the items came in. */
export function groupByCategory<T extends { host: string }>(
  items: T[],
): { category: TrackerCategory; items: T[] }[] {
  const groups = new Map<TrackerCategory, T[]>();
  for (const item of items) {
    const category = trackerCategory(item.host);
    const list = groups.get(category);
    if (list) list.push(item);
    else groups.set(category, [item]);
  }
  return CATEGORY_ORDER.filter((c) => groups.has(c)).map((category) => ({
    category,
    items: groups.get(category)!,
  }));
}
