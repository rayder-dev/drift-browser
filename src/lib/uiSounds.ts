export type Sound = "open" | "close" | "done" | "tick" | "key" | "space" | "return" | "back";

const TYPING: readonly Sound[] = ["key", "space", "return", "back"];

interface Tone {
  at: number;
  from: number;
  to: number;
  ms: number;
  gain: number;
  attack: number;
  overtones?: [number, number][];
}

interface Puff {
  at: number;
  ms: number;
  ring?: number;
  gain: number;
  band: number;
  q?: number;
}

interface Recipe {
  tones: Tone[];
  puffs: Puff[];
  ceiling: number;
}

const RECIPES: Record<Sound, Recipe> = {
  open: {
    ceiling: 9000,
    puffs: [
      { at: 0, ms: 6, gain: 0.85, band: 3300, q: 0.7 },
      { at: 0, ms: 5, ring: 55, gain: 5, band: 2150, q: 11 },
    ],
    tones: [{ at: 0, from: 150, to: 68, ms: 60, gain: 0.8, attack: 1 }],
  },
  close: {
    ceiling: 5000,
    puffs: [
      { at: 0, ms: 12, gain: 0.6, band: 950, q: 0.8 },
      { at: 52, ms: 5, gain: 0.25, band: 2400, q: 0.8 },
    ],
    tones: [{ at: 0, from: 108, to: 54, ms: 75, gain: 0.75, attack: 1 }],
  },
  done: {
    ceiling: 12000,
    puffs: [{ at: 0, ms: 4, gain: 0.35, band: 4200, q: 0.8 }],
    tones: [{ at: 0, from: 2349, to: 2349, ms: 780, gain: 0.34, attack: 1, overtones: [[2.42, 0.28], [4.15, 0.14], [6.3, 0.06]] }],
  },
  tick: {
    ceiling: 9000,
    puffs: [
      { at: 0, ms: 4, gain: 0.9, band: 3600, q: 0.9 },
      { at: 38, ms: 3, gain: 0.45, band: 2800, q: 0.9 },
    ],
    tones: [{ at: 0, from: 820, to: 520, ms: 20, gain: 0.3, attack: 1 }],
  },
  key: {
    ceiling: 8000,
    puffs: [
      { at: 0, ms: 4, gain: 0.55, band: 3500, q: 0.7 },
      { at: 0, ms: 4, ring: 30, gain: 2.6, band: 2500, q: 10 },
    ],
    tones: [{ at: 0, from: 200, to: 105, ms: 38, gain: 0.45, attack: 1 }],
  },
  space: {
    ceiling: 5000,
    puffs: [{ at: 0, ms: 9, gain: 0.5, band: 1500, q: 0.7 }],
    tones: [{ at: 0, from: 135, to: 62, ms: 75, gain: 0.65, attack: 1 }],
  },
  return: {
    ceiling: 7000,
    puffs: [
      { at: 0, ms: 55, gain: 0.22, band: 1800, q: 0.8 },
      { at: 58, ms: 7, gain: 0.7, band: 1200, q: 0.8 },
    ],
    tones: [{ at: 58, from: 115, to: 58, ms: 90, gain: 0.7, attack: 1 }],
  },
  back: {
    ceiling: 5500,
    puffs: [{ at: 0, ms: 7, gain: 0.45, band: 1900, q: 0.8 }],
    tones: [{ at: 0, from: 160, to: 80, ms: 50, gain: 0.55, attack: 1 }],
  },
};

const CEILING = 0.45;
const QUIET_AT_START_MS = 4000;
const MIN_GAP_MS = 45;
const TYPING_GAP_MS = 18;
export const DEFAULT_VOLUME = 60;

let enabled = false;
let typing = false;
let volume = DEFAULT_VOLUME;
let context: AudioContext | null = null;
let noise: AudioBuffer | null = null;
let lastAt = -Infinity;

export function setSoundsEnabled(on: unknown, percent?: unknown, typingToo?: unknown): void {
  enabled = on === true;
  if (typeof percent === "number" && Number.isFinite(percent)) volume = Math.min(100, Math.max(0, Math.round(percent)));
  if (typingToo !== undefined) typing = typingToo === true;
}

export function soundForKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; repeat?: boolean; isComposing?: boolean }): Sound | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return null;
  if (e.key === "Enter") return "return";
  if (e.key === "Backspace" || e.key === "Delete") return "back";
  if (e.key === " ") return "space";
  return e.key.length === 1 ? "key" : null;
}

export function typingSoundsEnabled(): boolean {
  return enabled && typing && volume > 0;
}

export function soundsEnabled(): boolean {
  return enabled;
}

export function gainForVolume(percent: number): number {
  const p = Math.min(100, Math.max(0, percent)) / 100;
  return CEILING * p * p;
}

const jitter = (spread: number): number => 1 + (Math.random() * 2 - 1) * spread;

function noiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noise && noise.sampleRate === ctx.sampleRate) return noise;
  const length = Math.floor(ctx.sampleRate * 0.12);
  noise = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}

export function playSound(kind: Sound, options?: { preview?: boolean }): void {
  if (!enabled || volume <= 0 || typeof AudioContext === "undefined") return;
  const isTyping = TYPING.includes(kind);
  if (isTyping && !typing && !options?.preview) return;
  const now = performance.now();
  if (!options?.preview && (now < QUIET_AT_START_MS || now - lastAt < (isTyping ? TYPING_GAP_MS : MIN_GAP_MS))) return;
  lastAt = now;
  try {
    context ??= new AudioContext();
    const ctx = context;
    if (ctx.state === "suspended") void ctx.resume();
    const start = ctx.currentTime + 0.005;
    const recipe = RECIPES[kind];
    const pitch = jitter(0.04);
    const weight = jitter(0.1);

    const master = ctx.createGain();
    master.gain.value = gainForVolume(volume) * weight;
    const soften = ctx.createBiquadFilter();
    soften.type = "lowpass";
    soften.frequency.value = recipe.ceiling;
    soften.Q.value = 0.5;
    soften.connect(master).connect(ctx.destination);

    let last = start;
    for (const tone of recipe.tones) {
      const begin = start + tone.at / 1000;
      const end = begin + tone.ms / 1000;
      last = Math.max(last, end);
      for (const [multiple, share] of [[1, 1] as [number, number], ...(tone.overtones ?? [])]) {
        const osc = ctx.createOscillator();
        const level = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(tone.from * multiple * pitch, begin);
        if (tone.to !== tone.from) osc.frequency.exponentialRampToValueAtTime(tone.to * multiple * pitch, end);
        level.gain.setValueAtTime(0.0001, begin);
        level.gain.exponentialRampToValueAtTime(tone.gain * share, begin + tone.attack / 1000);
        level.gain.exponentialRampToValueAtTime(0.0001, end);
        osc.connect(level).connect(soften);
        osc.start(begin);
        osc.stop(end + 0.02);
      }
    }
    for (const puff of recipe.puffs) {
      const begin = start + puff.at / 1000;
      const burst = puff.ms / 1000;
      const end = begin + (puff.ring ?? puff.ms) / 1000;
      last = Math.max(last, end);
      const source = ctx.createBufferSource();
      source.buffer = noiseBuffer(ctx);
      const band = ctx.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.value = puff.band * pitch;
      band.Q.value = puff.q ?? 0.9;
      const level = ctx.createGain();
      level.gain.setValueAtTime(puff.gain, begin);
      level.gain.exponentialRampToValueAtTime(0.0001, end);
      source.connect(band).connect(level).connect(soften);
      source.start(begin, 0, burst);
    }
    window.setTimeout(() => master.disconnect(), (last - ctx.currentTime) * 1000 + 100);
  } catch {
    void 0;
  }
}
