import type { WebContents } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { INJECTED } from "../injected";
import { record, str } from "../ipc/validate";
import type { PermissionsStore } from "../permissions/storage";
import type { Settings, SettingsStore } from "../settings/settings";
import { tr } from "../ui/text";

// The page-side half of the privacy settings. Port of dark_mode.rs, autoplay.rs, webrtc.rs,
// fingerprint.rs (their scripts are in injected/) and of page_script in privacy.rs.

const UI = ["chrome", "overlay", "internal"] as const;

/** A page's origin ("https://host:port"), or null for an address that has none. */
function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}

/** Dark mode is for websites only: the browser's own pages have a theme of their own. */
export function darkWantedForUrl(global: boolean, url: string): boolean {
  return global && /^https?:\/\//i.test(url);
}

/** What a page may do with sound: the global rule, the site's own Allow/Deny over it (never in a private tab). */
export function autoplayBlocked(globalBlocked: boolean, incognito: boolean, stored: "allow" | "deny" | "ask"): boolean {
  if (incognito) return globalBlocked;
  if (stored === "allow") return false;
  if (stored === "deny") return true;
  return globalBlocked;
}

/** The signals, the approximate position and the warning before a password goes into an http page. */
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

export function installPageProtections(engine: BrowserEngine, settings: SettingsStore, permissions: PermissionsStore): void {
  const s = () => settings.get();

  // Each script is always installed and only gated by its flag, so a later change in settings can reach open tabs.
  engine.scripts.provide("dark-mode", () => fill(INJECTED.darkMode, "__INITIAL_ENABLED__", s().forceDarkWebContent));
  engine.scripts.provide("webrtc", () => fill(INJECTED.webrtc, "__INITIAL_ENABLED__", s().webrtcIpProtection));
  engine.scripts.provide("fingerprint", () => fill(INJECTED.fingerprint, "__INITIAL_ENABLED__", s().fingerprintProtection));
  engine.scripts.provide("privacy", () => {
    const russian = settings.resolvedUiLanguage() === "ru";
    return (
      privacyScript(s(), {
        message: tr(russian, "This page is not secure: a password typed here can be intercepted."),
        dismiss: tr(russian, "Got it"),
      }) || null
    );
  });
  // The starting policy is the global one; the site's own decision replaces it as the page starts.
  engine.scripts.provide(
    "autoplay",
    () =>
      fill(INJECTED.autoplay, "__BLOCK__", s().blockAutoplay) +
      `\n;try{window.__TAURI__.core.invoke("plugin:page-bridge|autoplay_policy",{origin:location.origin}).then(function(b){if(typeof b==="boolean"&&window.__driftAutoplay){window.__driftAutoplay.setBlocked(b);}});}catch(e){}`,
  );

  engine.scripts.handle("autoplay_policy", (ctx, args) => {
    const origin = originOf(str(args.origin, 2048));
    const stored = origin && !ctx.incognito ? permissions.get(origin, "autoplay") : "ask";
    return autoplayBlocked(s().blockAutoplay, ctx.incognito, stored);
  });

  // Chromium's own auto dark mode, switched per page; the page then reports a site it should skip.
  const setAutoDark = (wc: WebContents, enabled: boolean) => {
    if (wc.isDestroyed() || !wc.debugger.isAttached()) return;
    // An empty override clears it, which is "off": nothing else turns the mode on.
    void wc.debugger.sendCommand("Emulation.setAutoDarkModeOverride", enabled ? { enabled: true } : {}).catch(() => undefined);
  };
  engine.tabs.onView((wc) => {
    wc.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) setAutoDark(wc, darkWantedForUrl(s().forceDarkWebContent, event.url));
    });
  });

  engine.scripts.handle("report_site_force_dark", (ctx, args, from) => {
    if (!from.isTop) return;
    const disabled = args.disabled === true;
    const wc = engine.tabs.webContentsOf(ctx.tabId);
    if (wc) setAutoDark(wc, !disabled && darkWantedForUrl(s().forceDarkWebContent, wc.getURL()));
    engine.windows.get(ctx.windowId)?.send("site-force-dark-state", { id: ctx.tabId, disabled });
  });

  const callInTab = (id: string, expression: string) => {
    const wc = engine.tabs.webContentsOf(id);
    if (wc && !wc.isDestroyed()) void wc.executeJavaScript(expression).catch(() => undefined);
  };
  const idArg = (raw: unknown) => ({ id: str(record(raw).id, 64) });
  engine.commands.register("toggle_site_force_dark", { allow: UI, validate: idArg, handler: (a) => callInTab(a.id, "window.__driftForceDark && window.__driftForceDark.toggleSite()") });
  engine.commands.register("request_site_force_dark_state", { allow: UI, validate: idArg, handler: (a) => callInTab(a.id, "window.__driftForceDark && window.__driftForceDark.reportState()") });

  // A changed setting reaches the tabs that are already open, without a reload.
  const allTabs = () => engine.windows.all().flatMap((w) => engine.tabs.list(w.id));
  settings.onChange((now, before) => {
    if (now.forceDarkWebContent !== before.forceDarkWebContent) {
      for (const t of allTabs()) {
        const wc = engine.tabs.webContentsOf(t.id);
        if (!wc) continue;
        setAutoDark(wc, darkWantedForUrl(now.forceDarkWebContent, wc.getURL()));
        callInTab(t.id, `window.__driftForceDark && window.__driftForceDark.setGlobal(${now.forceDarkWebContent})`);
      }
    }
    if (now.fingerprintProtection !== before.fingerprintProtection) {
      for (const t of allTabs()) callInTab(t.id, `window.__driftFingerprint && window.__driftFingerprint.setEnabled(${now.fingerprintProtection})`);
    }
    if (now.webrtcIpProtection !== before.webrtcIpProtection) {
      for (const t of allTabs()) callInTab(t.id, `window.__driftWebrtc && window.__driftWebrtc.setEnabled(${now.webrtcIpProtection})`);
    }
    if (now.blockAutoplay !== before.blockAutoplay) {
      for (const t of allTabs()) {
        const wc = engine.tabs.webContentsOf(t.id);
        const origin = wc ? originOf(wc.getURL()) : null;
        const stored = origin && !t.incognito ? permissions.get(origin, "autoplay") : "ask";
        callInTab(t.id, `window.__driftAutoplay && window.__driftAutoplay.setBlocked(${autoplayBlocked(now.blockAutoplay, t.incognito, stored)})`);
      }
    }
  });
}
