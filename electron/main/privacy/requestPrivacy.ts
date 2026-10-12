import { app } from "electron";
import { removeHeader, setHeader, headerKey, type RequestPipeline } from "../engine/RequestPipeline";
import { hostMatchesList } from "../lib/urlPolicy";
import type { Settings } from "../settings/settings";
import { debrandClientHint, debrandUserAgent, isHumanCheckHost, originOfUrl, sameSiteHosts, siteUserAgent, stripTrackingParams } from "./urlRules";

// What the privacy settings do to requests. Port of the request half of
// src-tauri/src/adblock/webview_filter.rs (HTTPS-only, user agent, Do-Not-Track signals, Turbo mode,
// third-party cookies, referrer trimming) and of strip_tracking_params in privacy.rs.

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/** This computer is never upgraded to https: a local server has no certificate to offer. */
const isLoopback = (host: string) => host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]" || host === "::1";

/** The user agent of this browser: the engine's own, with Drift in the place of the app tokens. */
export function drivenUserAgent(engineUserAgent: string): string {
  return debrandUserAgent(engineUserAgent, app.getVersion(), app.getName());
}

/** The script that puts "Drift" among the brands a page reads from `navigator.userAgentData`. */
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

/** Adds the privacy rules to a request pipeline. `settings` is read on every request, so changes apply at once. */
export function installRequestPrivacy(pipeline: RequestPipeline, settings: () => Settings): void {
  pipeline.onBeforeRequest((req) => {
    const s = settings();
    if (!/^https?:/i.test(req.url)) return undefined;
    const host = hostOf(req.url);
    if (!host) return undefined;

    // HTTPS-only: a plain-http address is tried as https unless the site was excepted.
    if (s.httpsOnlyMode && req.url.startsWith("http://") && !isLoopback(host) && !hostMatchesList(s.httpsOnlyAllowlist, host)) {
      return { redirectURL: `https://${req.url.slice("http://".length)}` };
    }
    // Tracking parameters are cut from an address the person navigates to.
    if (s.stripTrackingParams && req.isMainFrame && req.method === "GET") {
      const clean = stripTrackingParams(req.url);
      if (clean) return { redirectURL: clean };
    }
    // Turbo mode: pictures are not loaded at all.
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
    for (const name of ["Sec-CH-UA", "Sec-CH-UA-Full-Version-List"]) {
      const k = headerKey(headers, name);
      if (k && headers[k]) headers[k] = debrandClientHint(headers[k], app.getVersion().split(".")[0] || "0");
    }
    if (s.turboMode) setHeader(headers, "Save-Data", "on");

    // A request to another site than the page's own: no cookies of ours go with it, and the page's
    // full address is not given away as the referrer.
    if (!req.isMainFrame) {
      const docHost = hostOf(req.documentUrl);
      const reqHost = hostOf(req.url);
      if (docHost && reqHost && reqHost !== docHost && !sameSiteHosts(reqHost, docHost) && !isHumanCheckHost(reqHost)) {
        if (s.blockThirdPartyCookies) removeHeader(headers, "Cookie");
        if (s.referrerProtectionEnabled && !hostMatchesList(s.referrerProtectionAllowlist, docHost)) {
          const origin = originOfUrl(req.documentUrl);
          if (origin) setHeader(headers, "Referer", origin);
        }
      }
    }
  });
}
