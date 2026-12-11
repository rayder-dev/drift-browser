import { randomBytes } from "node:crypto";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { INJECTED } from "../injected";
import type { PermissionsStore } from "../permissions/storage";
import type { Settings, SettingsStore } from "../settings/settings";
import { tr } from "../ui/text";

function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}

export function webgpuScript(allowed: string[]): string {
  return `(function () {
  if (${JSON.stringify(allowed)}.indexOf(location.origin) >= 0) return;
  try { delete Navigator.prototype.gpu; } catch (e) {}
  if ("gpu" in navigator) { try { Object.defineProperty(Navigator.prototype, "gpu", { get: function () { return undefined; }, configurable: true }); } catch (e) {} }
})();`;
}

export function autoplayBlocked(globalBlocked: boolean, incognito: boolean, stored: "allow" | "deny" | "ask"): boolean {
  if (incognito) return globalBlocked;
  if (stored === "allow") return false;
  if (stored === "deny") return true;
  return globalBlocked;
}

export function privacyScript(s: Pick<Settings, "sendGpc" | "sendDnt" | "approximateLocation" | "warnInsecureForms">, texts: { message: string; dismiss: string }): string {
  if (!(s.sendGpc || s.sendDnt || s.approximateLocation || s.warnInsecureForms)) return "";
  return `(function () {
  if (window.__driftPrivacy) return;
  window.__driftPrivacy = true;
  function define(proto, name, value) {
    try { Object.defineProperty(proto, name, { get: function () { return value; }, configurable: true }); } catch (e) {}
  }
  if (${s.sendGpc}) define(Navigator.prototype, 'globalPrivacyControl', true);
  if (${s.sendDnt}) define(Navigator.prototype, 'doNotTrack', '1');
  if (${s.approximateLocation} && window.Geolocation && Geolocation.prototype) {
    // On the prototype, not on navigator.geolocation: a replacement on the one object is skipped by
    // Geolocation.prototype.getCurrentPosition.call(navigator.geolocation, ...).
    var geo = Geolocation.prototype;
    var rough = function (p) {
      var c = p.coords;
      return {
        coords: {
          latitude: Math.round(c.latitude * 10) / 10,
          longitude: Math.round(c.longitude * 10) / 10,
          accuracy: Math.max(c.accuracy || 0, 10000),
          altitude: null, altitudeAccuracy: null, heading: null, speed: null
        },
        timestamp: p.timestamp
      };
    };
    var wrap = function (name) {
      var original = geo[name];
      if (typeof original !== 'function') return;
      try {
        Object.defineProperty(geo, name, {
          configurable: true,
          writable: true,
          value: function (ok, fail, options) {
            return original.call(this, typeof ok === 'function' ? function (p) { ok(rough(p)); } : ok, fail, options);
          }
        });
      } catch (e) {}
    };
    wrap('getCurrentPosition');
    wrap('watchPosition');
  }
  if (${s.warnInsecureForms} && window.top === window && location.protocol === 'http:') {
    var h = location.hostname;
    if (h !== 'localhost' && !/^127\\./.test(h) && h !== '[::1]' && !/\\.localhost$/.test(h)) {
      var shown = false;
      document.addEventListener('focusin', function (e) {
        var t = e.target;
        if (shown || !t || t.tagName !== 'INPUT' || t.type !== 'password') return;
        shown = true;
        var bar = document.createElement('div');
        bar.setAttribute('role', 'alert');
        bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;display:flex;gap:12px;align-items:center;justify-content:center;padding:8px 12px;background:#b3261e;color:#fff;font:13px/1.35 system-ui,sans-serif;';
        var text = document.createElement('span');
        text.textContent = ${JSON.stringify(texts.message)};
        var close = document.createElement('button');
        close.textContent = ${JSON.stringify(texts.dismiss)};
        close.style.cssText = 'border:1px solid #fff;background:transparent;color:#fff;border-radius:4px;padding:2px 8px;cursor:pointer;font:inherit;';
        close.addEventListener('click', function () { bar.remove(); });
        bar.appendChild(text);
        bar.appendChild(close);
        (document.body || document.documentElement).appendChild(bar);
      }, true);
    }
  }
})();`;
}

const fill = (template: string, placeholder: string, value: boolean) => template.replace(placeholder, value ? "true" : "false");

const CONTROL_TOKEN = randomBytes(16).toString("hex");
const sealed = (script: string) => script.replace("__CONTROL_TOKEN__", JSON.stringify(CONTROL_TOKEN));

export const autoplayAllowScript = (): string => `window.__driftAutoplay && window.__driftAutoplay.allow(${JSON.stringify(CONTROL_TOKEN)});`;

export function installPageProtections(engine: BrowserEngine, settings: SettingsStore, permissions: PermissionsStore): void {
  const s = () => settings.get();

  engine.scripts.provide("webrtc", () => sealed(fill(INJECTED.webrtc, "__INITIAL_ENABLED__", s().webrtcIpProtection)));
  const webrtcPolicy = (on: boolean) => (on ? "default_public_interface_only" : "default");
  engine.tabs.onView((wc) => wc.setWebRTCIPHandlingPolicy(webrtcPolicy(s().webrtcIpProtection)));
  engine.scripts.provide("fingerprint", () => sealed(fill(INJECTED.fingerprint, "__INITIAL_ENABLED__", s().fingerprintProtection)));
  engine.scripts.provide("webgpu", (ctx) =>
    webgpuScript(ctx.incognito ? [] : permissions.originsWith("webgpu", "allow")),
  );
  let webgpuLists = "";
  const webgpuNow = () => JSON.stringify(permissions.originsWith("webgpu", "allow"));
  webgpuLists = webgpuNow();
  permissions.onChange(() => {
    const next = webgpuNow();
    if (next === webgpuLists) return;
    webgpuLists = next;
    engine.scripts.refresh();
  });
  engine.scripts.provide("privacy", () => {
    const russian = settings.resolvedUiLanguage() === "ru";
    return (
      privacyScript(s(), {
        message: tr(russian, "This page is not secure: a password typed here can be intercepted."),
        dismiss: tr(russian, "Got it"),
      }) || null
    );
  });
  engine.scripts.provide("autoplay", () => sealed(fill(INJECTED.autoplay, "__BLOCK__", s().blockAutoplay)));

  engine.scripts.handle("autoplay_policy", (ctx) => {
    const origin = originOf(engine.tabs.get(ctx.tabId)?.url ?? "");
    const stored = origin && !ctx.incognito ? permissions.get(origin, "autoplay") : "ask";
    return autoplayBlocked(s().blockAutoplay, ctx.incognito, stored);
  });

  const callInTab = (id: string, expression: string) => {
    const wc = engine.tabs.webContentsOf(id);
    if (wc && !wc.isDestroyed()) void wc.executeJavaScript(expression).catch(() => undefined);
  };

  const allTabs = () => engine.windows.all().flatMap((w) => engine.tabs.list(w.id));
  settings.onChange((now, before) => {
    if (now.fingerprintProtection !== before.fingerprintProtection) {
      for (const t of allTabs()) callInTab(t.id, `window.__driftFingerprint && window.__driftFingerprint.setEnabled(${now.fingerprintProtection}, ${JSON.stringify(CONTROL_TOKEN)})`);
    }
    if (now.webrtcIpProtection !== before.webrtcIpProtection) {
      for (const t of allTabs()) {
        callInTab(t.id, `window.__driftWebrtc && window.__driftWebrtc.setEnabled(${now.webrtcIpProtection}, ${JSON.stringify(CONTROL_TOKEN)})`);
        const wc = engine.tabs.webContentsOf(t.id);
        if (wc && !wc.isDestroyed()) wc.setWebRTCIPHandlingPolicy(webrtcPolicy(now.webrtcIpProtection));
      }
    }
    if (now.blockAutoplay !== before.blockAutoplay) {
      for (const t of allTabs()) {
        const wc = engine.tabs.webContentsOf(t.id);
        const origin = wc ? originOf(wc.getURL()) : null;
        const stored = origin && !t.incognito ? permissions.get(origin, "autoplay") : "ask";
        callInTab(t.id, `window.__driftAutoplay && window.__driftAutoplay.setBlocked(${autoplayBlocked(now.blockAutoplay, t.incognito, stored)}, ${JSON.stringify(CONTROL_TOKEN)})`);
      }
    }
  });
}
