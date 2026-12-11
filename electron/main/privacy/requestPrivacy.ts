import { app } from "electron";
import { removeHeader, setHeader, headerKey, type RequestPipeline } from "../engine/RequestPipeline";
import { hostMatchesList } from "../lib/urlPolicy";
import type { Settings } from "../settings/settings";
import { debrandClientHint, debrandUserAgent, isHumanCheckHost, originOfUrl, sameSiteHosts, siteUserAgent, stripTrackingParams } from "./urlRules";

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

const isLoopback = (host: string) =>
  host === "localhost" || host.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(host) || host === "[::1]" || host === "::1" ||
  /^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+)$/.test(host);

export function drivenUserAgent(engineUserAgent: string): string {
  return debrandUserAgent(engineUserAgent, app.getVersion(), app.getName());
}

export function brandsScript(version: string): string {
  const major = version.split(".")[0] || "0";
  return `(function () {
  if (typeof NavigatorUAData === "undefined") return;
  var proto = NavigatorUAData.prototype;
  function rebrand(list, version) {
    if (!list || typeof list.filter !== "function") return list;
    var out = list.filter(function (b) { return !/microsoft edge/i.test(b && b.brand ? b.brand : ""); });
    out.push({ brand: "Drift", version: version });
    return out;
  }
  var desc = Object.getOwnPropertyDescriptor(proto, "brands");
  if (desc && desc.get) {
    var realBrands = desc.get;
    try {
      Object.defineProperty(proto, "brands", { configurable: true, enumerable: desc.enumerable, get: function () { return rebrand(realBrands.call(this), "${major}"); } });
    } catch (e) {}
  }
  var realHighEntropy = proto.getHighEntropyValues;
  if (typeof realHighEntropy === "function") {
    try {
      Object.defineProperty(proto, "getHighEntropyValues", {
        configurable: true, writable: true,
        value: function (hints) {
          return realHighEntropy.call(this, hints).then(function (values) {
            if (values && values.brands) values.brands = rebrand(values.brands, "${major}");
            if (values && values.fullVersionList) values.fullVersionList = rebrand(values.fullVersionList, "${version}");
            return values;
          });
        },
      });
    } catch (e) {}
  }
  var realToJSON = proto.toJSON;
  if (typeof realToJSON === "function") {
    try {
      Object.defineProperty(proto, "toJSON", {
        configurable: true, writable: true,
        value: function () {
          var json = realToJSON.call(this);
          if (json && json.brands) json.brands = rebrand(json.brands, "${major}");
          return json;
        },
      });
    } catch (e) {}
  }
})();`;
}

export function siteUserAgentScript(rules: Record<string, string>): string | null {
  const list = Object.entries(rules)
    .map(([host, ua]) => [host.replace(/^www\./, "").toLowerCase(), ua] as const)
    .filter(([host, ua]) => host !== "" && ua !== "");
  if (list.length === 0) return null;
  return `(function () {
  var rules = ${JSON.stringify(list)};
  var h = location.hostname.toLowerCase().replace(/^www\\./, "");
  var ua = null;
  for (var i = 0; i < rules.length; i++) {
    var r = rules[i][0];
    if (h === r || h.slice(-r.length - 1) === "." + r) { ua = rules[i][1]; break; }
  }
  if (ua === null) return;
  var appVersion = ua.indexOf("Mozilla/") === 0 ? ua.slice("Mozilla/".length) : ua;
  function define(name, value) {
    try { Object.defineProperty(Navigator.prototype, name, { get: function () { return value; }, configurable: true, enumerable: true }); } catch (e) {}
  }
  define("userAgent", ua);
  define("appVersion", appVersion);
})();`;
}

export function installRequestPrivacy(pipeline: RequestPipeline, settings: () => Settings): void {
  pipeline.onBeforeRequest((req) => {
    const s = settings();
    if (!/^https?:/i.test(req.url)) return undefined;
    const host = hostOf(req.url);
    if (!host) return undefined;

    if (s.httpsOnlyMode && req.url.startsWith("http://") && !isLoopback(host) && !hostMatchesList(s.httpsOnlyAllowlist, host)) {
      return { redirectURL: `https://${req.url.slice("http://".length)}` };
    }
    if (s.stripTrackingParams && req.isMainFrame && req.method === "GET") {
      const clean = stripTrackingParams(req.url);
      if (clean) return { redirectURL: clean };
    }
    if (s.turboMode && req.resourceType === "image") return { cancel: true };
    return undefined;
  });

  pipeline.onBeforeSendHeaders((req, headers) => {
    const s = settings();
    if (!/^https?:/i.test(req.url)) return;

    const override = siteUserAgent(s.siteUserAgents, req.url);
    if (override) setHeader(headers, "User-Agent", override);

    if (s.sendGpc) setHeader(headers, "Sec-GPC", "1");
    if (s.sendDnt) setHeader(headers, "DNT", "1");
    for (const [name, version] of [["Sec-CH-UA", app.getVersion().split(".")[0] || "0"], ["Sec-CH-UA-Full-Version-List", app.getVersion()]] as const) {
      const k = headerKey(headers, name);
      if (k && headers[k]) headers[k] = debrandClientHint(headers[k], version);
    }
    if (s.turboMode) setHeader(headers, "Save-Data", "on");

    if (!req.isMainFrame) {
      const docHost = hostOf(req.documentUrl);
      const reqHost = hostOf(req.url);
      if (docHost && reqHost && reqHost !== docHost && !sameSiteHosts(reqHost, docHost) && !isHumanCheckHost(reqHost)) {
        if (s.blockThirdPartyCookies) removeHeader(headers, "Cookie");
        if (s.referrerProtectionEnabled && !hostMatchesList(s.referrerProtectionAllowlist, docHost)) {
          const origin = originOfUrl(req.documentUrl);
          if (origin && headerKey(headers, "Referer")) setHeader(headers, "Referer", origin);
        }
      }
    }
  });
}
