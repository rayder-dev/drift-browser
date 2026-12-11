import type { BrowserEngine } from "../engine/BrowserEngine";
import { INJECTED } from "../injected";
import { bool, record, str } from "../ipc/validate";
import { autoplayAllowScript } from "../privacy/pageProtections";

const UI = ["chrome", "overlay", "internal"] as const;
const ALLOW_PLAYBACK = autoplayAllowScript();

const DEEP_MEDIA = `
function deepMedia(root, out) {
  try {
    var found = root.querySelectorAll('video, audio');
    for (var i = 0; i < found.length; i++) out.push(found[i]);
    var all = root.querySelectorAll('*');
    for (var j = 0; j < all.length; j++) {
      if (all[j].shadowRoot) deepMedia(all[j].shadowRoot, out);
    }
  } catch (e) {}
  return out;
}
`;

export const PAUSE_SCRIPT = `
(function () {
  ${DEEP_MEDIA}
  var media = deepMedia(document, []);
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
  ${DEEP_MEDIA}
  var media = deepMedia(document, []);
  var started = 0;
  var play = function (el) {
    var result;
    try { result = el.play(); } catch (e) { return; }
    if (result && result.catch) result.catch(function () {});
    started++;
  };
  for (var i = 0; i < media.length; i++) {
    var el = media[i];
    if (el.dataset.driftPaused !== '1') continue;
    delete el.dataset.driftPaused;
    play(el);
  }
  if (started > 0) return;
  // Nothing was paused from here: the person or the page paused it (a click on the player, the end of a clip). Pressing Play
  // here still has to play: the one that matters most, a video before a sound, the bigger and the further loaded first, and
  // only that one, so that a page's preview clips and hidden players are left alone.
  var best = null, bestScore = -1;
  for (var j = 0; j < media.length; j++) {
    var m = media[j];
    if (!(m.readyState > 0 || m.currentSrc || m.srcObject)) continue;
    var r;
    try { r = m.getBoundingClientRect(); } catch (e) { continue; }
    var area = Math.max(r.width * r.height, (m.videoWidth || 0) * (m.videoHeight || 0));
    var score = area + (m.tagName === 'VIDEO' ? 1e6 : 0) + (m.readyState >= 2 ? 1e3 : 0) + (m.paused ? 0 : -1e12);
    if (m.paused && score > bestScore) { bestScore = score; best = m; }
  }
  if (best) play(best);
})();
`;

const PICK_VIDEO = `
${DEEP_MEDIA}
function pickVideo() {
  var best = null, bestScore = -1;
  var videos = deepMedia(document, []);
  for (var i = 0; i < videos.length; i++) {
    var v = videos[i];
    if (v.tagName !== 'VIDEO') continue;
    if (!(v.readyState > 0 || v.currentSrc || v.srcObject)) continue;
    var r;
    try { r = v.getBoundingClientRect(); } catch (e) { continue; }
    var area = Math.max(r.width * r.height, (v.videoWidth || 0) * (v.videoHeight || 0));
    var score = area + (v.paused ? 0 : 1e9) + (v.readyState >= 2 ? 1e6 : 0);
    if (score > bestScore) { bestScore = score; best = v; }
  }
  return best ? { video: best, score: bestScore } : null;
}
`;

export const PICTURE_IN_PICTURE_PROBE = `
(function () {
  ${PICK_VIDEO}
  var pick = pickVideo();
  return JSON.stringify({ score: pick ? pick.score : -1, floating: !!document.pictureInPictureElement });
})()
`;

export const PICTURE_IN_PICTURE_ENTER = `
(function () {
  ${PICK_VIDEO}
  var pick = pickVideo();
  if (!pick) return false;
  try { pick.video.disablePictureInPicture = false; pick.video.removeAttribute('disablepictureinpicture'); } catch (e) {}
  return pick.video.requestPictureInPicture().then(function () { return true; }, function () { return false; });
})()
`;

export const PICTURE_IN_PICTURE_EXIT = `
(function () {
  if (!document.pictureInPictureElement) return false;
  return document.exitPictureInPicture().then(function () { return true; }, function () { return false; });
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

  const webContentsOf = (id: string) => {
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed()) throw new Error(`no webview for tab "${id}"`);
    return wc;
  };
  const runInFrames = async (id: string, code: string, userGesture = false): Promise<{ frame: Electron.WebFrameMain; answer: unknown }[]> => {
    const wc = webContentsOf(id);
    const frames = wc.mainFrame.framesInSubtree.filter((f) => !f.detached);
    const within = <T>(work: Promise<T>): Promise<T | null> => Promise.race([work, new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000).unref())]);
    const answers = await Promise.all(
      frames.map((frame) =>
        within(frame.executeJavaScript(code, userGesture).then((answer: unknown) => ({ frame, answer }), () => null)),
      ),
    );
    return answers.filter((a): a is { frame: Electron.WebFrameMain; answer: unknown } => a !== null);
  };
  const push = (id: string, s: MediaSettings | undefined = settings.get(id)) => {
    const wc = engine.tabs.webContentsOf(id);
    if (s && wc && !wc.isDestroyed()) void runInFrames(id, pushMediaScript(s)).catch(() => undefined);
  };
  const change = (id: string, patch: Partial<MediaSettings>) => {
    const next = { rate: null, volume: null, ...settings.get(id), ...patch };
    if (next.rate === null && next.volume === null) settings.delete(id);
    else settings.set(id, next);
    push(id, next);
  };

  engine.tabs.on("loading", (id, _w, loading) => {
    if (!loading) push(id);
  });
  engine.tabs.on("closed", (id) => settings.delete(id));

  engine.commands.register("set_tab_playing", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64), playing: bool(record(raw).playing) }),
    handler: async (a) => void (await runInFrames(a.id, a.playing ? ALLOW_PLAYBACK + PLAY_SCRIPT : PAUSE_SCRIPT, a.playing)),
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
    handler: async (a) => {
      const probes = await runInFrames(a.id, PICTURE_IN_PICTURE_PROBE, true);
      const read = probes.map(({ frame, answer }) => {
        try {
          return { frame, ...(JSON.parse(String(answer)) as { score: number; floating: boolean }) };
        } catch {
          return { frame, score: -1, floating: false };
        }
      });
      const floating = read.find((p) => p.floating);
      if (floating) {
        await floating.frame.executeJavaScript(PICTURE_IN_PICTURE_EXIT, true).catch(() => undefined);
        return;
      }
      const best = read.filter((p) => p.score >= 0).sort((x, y) => y.score - x.score)[0];
      if (best) await best.frame.executeJavaScript(ALLOW_PLAYBACK + PICTURE_IN_PICTURE_ENTER, true).catch(() => undefined);
    },
  });
}
