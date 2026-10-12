import type { BrowserEngine } from "../engine/BrowserEngine";
import { INJECTED } from "../injected";
import { bool, record, str } from "../ipc/validate";

// Port of the playback half of commands/media.rs: pausing and resuming a tab's media from the media
// panel, its speed and volume, and Picture-in-Picture.

const UI = ["chrome", "overlay", "internal"] as const;
/** Said to the page before the browser starts playback itself: a click in the browser's chrome is the person acting. */
const ALLOW_PLAYBACK = "window.__driftAutoplay && window.__driftAutoplay.allow();";

/** Marks what it stops, so PLAY_SCRIPT can start the same elements again and nothing else. */
export const PAUSE_SCRIPT = `
(function () {
  var media = document.querySelectorAll('video, audio');
  for (var i = 0; i < media.length; i++) {
    var el = media[i];
    if (!el.paused && !el.ended) {
      el.dataset.driftPaused = '1';
      el.pause();
    }
  }
})();
`;

export const PLAY_SCRIPT = `
(function () {
  var media = document.querySelectorAll('video, audio');
  for (var i = 0; i < media.length; i++) {
    var el = media[i];
    if (el.dataset.driftPaused !== '1') continue;
    delete el.dataset.driftPaused;
    var started = el.play();
    if (started && started.catch) started.catch(function () {});
  }
})();
`;

/** Opens the browser's own Picture-in-Picture window for the video that is playing, or else the biggest one. */
export const PICTURE_IN_PICTURE_SCRIPT = `
(function () {
  var videos = Array.prototype.slice.call(document.querySelectorAll('video')).filter(function (v) {
    return v.readyState > 0 && !v.disablePictureInPicture;
  });
  if (!videos.length) return false;
  var area = function (v) { return v.videoWidth * v.videoHeight; };
  videos.sort(function (a, b) {
    var pa = a.paused ? 0 : 1, pb = b.paused ? 0 : 1;
    return pb - pa || area(b) - area(a);
  });
  if (document.pictureInPictureElement === videos[0]) { document.exitPictureInPicture(); return true; }
  return videos[0].requestPictureInPicture().then(function () { return true; }, function () { return false; });
})()
`;

export interface MediaSettings {
  rate: number | null;
  volume: number | null;
}

export function pushMediaScript(s: MediaSettings): string {
  return `window.__driftMedia&&(window.__driftMedia.setRate(${s.rate ?? "null"}),window.__driftMedia.setVolume(${s.volume ?? "null"}));`;
}

export function registerMediaCommands(engine: BrowserEngine): void {
  const settings = new Map<string, MediaSettings>();
  engine.scripts.provide("media-control", () => INJECTED.mediaControl);

  const run = (id: string, code: string, userGesture = false) => {
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed()) throw new Error(`no webview for tab "${id}"`);
    return wc.executeJavaScript(code, userGesture);
  };
  const push = (id: string) => {
    const s = settings.get(id);
    const wc = engine.tabs.webContentsOf(id);
    if (s && wc && !wc.isDestroyed()) void wc.executeJavaScript(pushMediaScript(s)).catch(() => undefined);
  };
  const change = (id: string, patch: Partial<MediaSettings>) => {
    const next = { rate: null, volume: null, ...settings.get(id), ...patch };
    if (next.rate === null && next.volume === null) settings.delete(id);
    else settings.set(id, next);
    push(id);
  };

  // A new page (or a woken tab) gets the chosen speed and volume back.
  engine.tabs.on("loading", (id, _w, loading) => {
    if (!loading) push(id);
  });
  engine.tabs.on("closed", (id) => settings.delete(id));

  engine.commands.register("set_tab_playing", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64), playing: bool(record(raw).playing) }),
    handler: async (a) => void (await run(a.id, a.playing ? ALLOW_PLAYBACK + PLAY_SCRIPT : PAUSE_SCRIPT)),
  });
  engine.commands.register("set_tab_playback_rate", {
    allow: UI,
    validate: (raw) => {
      const rate = record(raw).rate;
      if (rate !== null && rate !== undefined && (typeof rate !== "number" || !Number.isFinite(rate))) throw new Error("expected a speed");
      return { id: str(record(raw).id, 64), rate: typeof rate === "number" ? Math.min(16, Math.max(0.0625, rate)) : null };
    },
    handler: (a) => change(a.id, { rate: a.rate }),
  });
  engine.commands.register("set_tab_volume", {
    allow: UI,
    validate: (raw) => {
      const volume = record(raw).volume;
      if (volume !== null && volume !== undefined && (typeof volume !== "number" || !Number.isFinite(volume))) throw new Error("expected a volume");
      return { id: str(record(raw).id, 64), volume: typeof volume === "number" ? Math.min(1, Math.max(0, volume)) : null };
    },
    handler: (a) => change(a.id, { volume: a.volume }),
  });
  engine.commands.register("get_tab_media_settings", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: (a) => settings.get(a.id) ?? { rate: null, volume: null },
  });
  engine.commands.register("request_picture_in_picture", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    // Run as if the person clicked in the page: the engine only opens the window for a gesture.
    handler: async (a) => void (await run(a.id, ALLOW_PLAYBACK + PICTURE_IN_PICTURE_SCRIPT, true)),
  });
}
