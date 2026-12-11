import { useSyncExternalStore } from "react";
import { N_ } from "../i18n";
import silkImg from "../assets/backgrounds/silk.jpg";
import silkThumb from "../assets/backgrounds/silk-thumb.jpg";
import polarNightImg from "../assets/backgrounds/polar-night.jpg";
import polarNightThumb from "../assets/backgrounds/polar-night-thumb.jpg";
import alpineHazeImg from "../assets/backgrounds/alpine-haze.jpg";
import alpineHazeThumb from "../assets/backgrounds/alpine-haze-thumb.jpg";
import stillSeaImg from "../assets/backgrounds/still-sea.jpg";
import stillSeaThumb from "../assets/backgrounds/still-sea-thumb.jpg";
import pineFogImg from "../assets/backgrounds/pine-fog.jpg";
import pineFogThumb from "../assets/backgrounds/pine-fog-thumb.jpg";
import duneGlowImg from "../assets/backgrounds/dune-glow.jpg";
import duneGlowThumb from "../assets/backgrounds/dune-glow-thumb.jpg";
import frostedGlassImg from "../assets/backgrounds/frosted-glass.jpg";
import frostedGlassThumb from "../assets/backgrounds/frosted-glass-thumb.jpg";
import smokeImg from "../assets/backgrounds/smoke.jpg";
import smokeThumb from "../assets/backgrounds/smoke-thumb.jpg";
import tidesImg from "../assets/backgrounds/tides.jpg";
import tidesThumb from "../assets/backgrounds/tides-thumb.jpg";
import stardustImg from "../assets/backgrounds/stardust.jpg";
import stardustThumb from "../assets/backgrounds/stardust-thumb.jpg";

const KEY = "drift-newtab-prefs";

export interface GradientBackground {
  id: string;
  label: string;
  css: string;
}

export const GRADIENTS: GradientBackground[] = [
  { id: "ocean", label: N_("Deep sea"), css: "linear-gradient(160deg, #031926 0%, #0b4f6c 55%, #20a4b8 100%)" },
  { id: "forest", label: N_("Forest"), css: "linear-gradient(150deg, #0b1f14 0%, #1d5a3a 55%, #8fbf6a 100%)" },
  { id: "ember", label: N_("Ember"), css: "linear-gradient(140deg, #2a0a0a 0%, #8a1f1a 50%, #f08a3c 100%)" },
  { id: "aurora", label: N_("Aurora"), css: "linear-gradient(135deg, #061b2b 0%, #1b6b6e 45%, #7a4fd0 100%)" },
  { id: "sand", label: N_("Sand"), css: "linear-gradient(150deg, #5a3a28 0%, #c47a4a 55%, #f1c892 100%)" },
  { id: "rose", label: N_("Rose"), css: "linear-gradient(135deg, #3b1330 0%, #b0396b 55%, #f5a3b8 100%)" },
  { id: "midnight", label: N_("Midnight"), css: "linear-gradient(160deg, #05060f 0%, #12183a 60%, #2b3a7a 100%)" },
];

export interface ReadyBackground extends GradientBackground {
  thumb?: string;
}

function picture(file: string): string {
  return `center / cover no-repeat url("${file}")`;
}

export const ART_BACKGROUNDS: ReadyBackground[] = [
  { id: "silk", label: N_("Silk"), css: picture(silkImg), thumb: picture(silkThumb) },
  { id: "polar-night", label: N_("Polar night"), css: picture(polarNightImg), thumb: picture(polarNightThumb) },
  { id: "alpine-haze", label: N_("Alpine haze"), css: picture(alpineHazeImg), thumb: picture(alpineHazeThumb) },
  { id: "still-sea", label: N_("Still sea"), css: picture(stillSeaImg), thumb: picture(stillSeaThumb) },
  { id: "pine-fog", label: N_("Pine fog"), css: picture(pineFogImg), thumb: picture(pineFogThumb) },
  { id: "dune-glow", label: N_("Dune glow"), css: picture(duneGlowImg), thumb: picture(duneGlowThumb) },
  { id: "frosted-glass", label: N_("Frosted glass"), css: picture(frostedGlassImg), thumb: picture(frostedGlassThumb) },
  { id: "smoke", label: N_("Smoke"), css: picture(smokeImg), thumb: picture(smokeThumb) },
  { id: "tides", label: N_("Tides"), css: picture(tidesImg), thumb: picture(tidesThumb) },
  { id: "stardust", label: N_("Stardust"), css: picture(stardustImg), thumb: picture(stardustThumb) },
];

export const BACKGROUNDS: ReadyBackground[] = [...ART_BACKGROUNDS, ...GRADIENTS];

export interface NewTabPrefs {
  showShortcuts: boolean;
  showSearch: boolean;
  showLogo: boolean;
  dim: number;
  blur: number;
  gradient: string | null;
  rotateDaily: boolean;
}

export const MAX_DIM = 70;
export const MAX_BLUR = 20;

export const DEFAULT_PREFS: NewTabPrefs = {
  showShortcuts: true,
  showSearch: true,
  showLogo: true,
  dim: 0,
  blur: 0,
  gradient: null,
  rotateDaily: false,
};

function clamp(value: unknown, max: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(0, Math.round(value))) : 0;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function gradientId(value: unknown): string | null {
  return typeof value === "string" && BACKGROUNDS.some((g) => g.id === value) ? value : null;
}

export function parsePrefs(raw: string | null): NewTabPrefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const p = JSON.parse(raw) as Record<string, unknown> | null;
    if (typeof p !== "object" || p === null) return DEFAULT_PREFS;
    return {
      showShortcuts: bool(p.showShortcuts, true),
      showSearch: bool(p.showSearch, true),
      showLogo: bool(p.showLogo, true),
      dim: clamp(p.dim, MAX_DIM),
      blur: clamp(p.blur, MAX_BLUR),
      gradient: gradientId(p.gradient),
      rotateDaily: bool(p.rotateDaily, false),
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function gradientForDay(date: Date): ReadyBackground {
  const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  return BACKGROUNDS[day % BACKGROUNDS.length];
}

export function activeGradient(prefs: NewTabPrefs, now: Date): ReadyBackground | null {
  if (prefs.rotateDaily) return gradientForDay(now);
  return BACKGROUNDS.find((g) => g.id === prefs.gradient) ?? null;
}

export function backdropFilter(dim: number, blur: number): { filter?: string; transform?: string } {
  if (dim <= 0 && blur <= 0) return {};
  const parts: string[] = [];
  if (blur > 0) parts.push(`blur(${blur}px)`);
  if (dim > 0) parts.push(`brightness(${(100 - dim) / 100})`);
  return { filter: parts.join(" "), ...(blur > 0 ? { transform: `scale(${1 + blur * 0.005})` } : {}) };
}

let current: NewTabPrefs | null = null;
const listeners = new Set<() => void>();

function read(): NewTabPrefs {
  if (current) return current;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    void 0;
  }
  current = parsePrefs(raw);
  return current;
}

export function setPrefs(patch: Partial<NewTabPrefs>): void {
  current = parsePrefs(JSON.stringify({ ...read(), ...patch }));
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    void 0;
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    current = parsePrefs(e.newValue);
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useNewTabPrefs(): NewTabPrefs {
  return useSyncExternalStore(subscribe, read);
}
