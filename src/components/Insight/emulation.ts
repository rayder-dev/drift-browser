import { N_ } from "../../i18n";
import { Cdp, Signal } from "./cdp";

export interface Device {
  id: string;
  name: string;
  width: number;
  height: number;
  dpr: number;
  mobile: boolean;
  touch: boolean;
  ua: "ios" | "ipad" | "android" | "desktop";
}

export const DEVICES: Device[] = [
  { id: "responsive", name: "Responsive", width: 400, height: 720, dpr: 1, mobile: false, touch: false, ua: "desktop" },
  { id: "iphone-se", name: "iPhone SE", width: 375, height: 667, dpr: 2, mobile: true, touch: true, ua: "ios" },
  { id: "iphone-12-pro", name: "iPhone 12 Pro", width: 390, height: 844, dpr: 3, mobile: true, touch: true, ua: "ios" },
  { id: "iphone-14-pro-max", name: "iPhone 14 Pro Max", width: 430, height: 932, dpr: 3, mobile: true, touch: true, ua: "ios" },
  { id: "pixel-7", name: "Pixel 7", width: 412, height: 915, dpr: 2.625, mobile: true, touch: true, ua: "android" },
  { id: "galaxy-s20-ultra", name: "Samsung Galaxy S20 Ultra", width: 412, height: 915, dpr: 3.5, mobile: true, touch: true, ua: "android" },
  { id: "galaxy-a51", name: "Samsung Galaxy A51/71", width: 412, height: 914, dpr: 2.625, mobile: true, touch: true, ua: "android" },
  { id: "ipad-mini", name: "iPad Mini", width: 768, height: 1024, dpr: 2, mobile: true, touch: true, ua: "ipad" },
  { id: "ipad-air", name: "iPad Air", width: 820, height: 1180, dpr: 2, mobile: true, touch: true, ua: "ipad" },
  { id: "ipad-pro", name: "iPad Pro", width: 1024, height: 1366, dpr: 2, mobile: true, touch: true, ua: "ipad" },
  { id: "surface-pro-7", name: "Surface Pro 7", width: 912, height: 1368, dpr: 2, mobile: false, touch: true, ua: "desktop" },
  { id: "nest-hub", name: "Nest Hub", width: 1024, height: 600, dpr: 2, mobile: false, touch: true, ua: "android" },
];

function chromeMajor(): string {
  return /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? "130";
}

function userAgentFor(kind: Device["ua"]): string {
  const chrome = `${chromeMajor()}.0.0.0`;
  switch (kind) {
    case "ios":
      return "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
    case "ipad":
      return "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
    case "android":
      return `Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Mobile Safari/537.36`;
    default:
      return "";
  }
}

export interface Rendering {
  paintFlashing: boolean;
  layoutShifts: boolean;
  layerBorders: boolean;
  fpsMeter: boolean;
  scrollIssues: boolean;
  media: "" | "screen" | "print";
  colorScheme: "" | "light" | "dark";
  reducedMotion: "" | "reduce" | "no-preference";
  contrast: "" | "more" | "less" | "no-preference";
  forcedColors: "" | "active" | "none";
  vision: string;
  disableJs: boolean;
  focusedPage: boolean;
  cpuThrottle: number;
  geolocation: string;
  timezone: string;
  locale: string;
}

export const DEFAULT_RENDERING: Rendering = {
  paintFlashing: false,
  layoutShifts: false,
  layerBorders: false,
  fpsMeter: false,
  scrollIssues: false,
  media: "",
  colorScheme: "",
  reducedMotion: "",
  contrast: "",
  forcedColors: "",
  vision: "none",
  disableJs: false,
  focusedPage: false,
  cpuThrottle: 1,
  geolocation: "",
  timezone: "",
  locale: "",
};

export const VISION_DEFICIENCIES = [
  { id: "none", label: N_("No emulation") },
  { id: "blurredVision", label: N_("Blurred vision") },
  { id: "reducedContrast", label: N_("Reduced contrast") },
  { id: "protanopia", label: N_("Protanopia (no red)") },
  { id: "deuteranopia", label: N_("Deuteranopia (no green)") },
  { id: "tritanopia", label: N_("Tritanopia (no blue)") },
  { id: "achromatopsia", label: N_("Achromatopsia (no color)") },
];

export const LOCATIONS: { id: string; label: string; latitude?: number; longitude?: number; timezone?: string; locale?: string }[] = [
  { id: "", label: N_("No override") },
  { id: "berlin", label: N_("Berlin"), latitude: 52.520007, longitude: 13.404954, timezone: "Europe/Berlin", locale: "de-DE" },
  { id: "london", label: N_("London"), latitude: 51.507351, longitude: -0.127758, timezone: "Europe/London", locale: "en-GB" },
  { id: "moscow", label: N_("Moscow"), latitude: 55.755826, longitude: 37.6173, timezone: "Europe/Moscow", locale: "ru-RU" },
  { id: "mumbai", label: N_("Mumbai"), latitude: 19.075984, longitude: 72.877656, timezone: "Asia/Kolkata", locale: "mr-IN" },
  { id: "sanfrancisco", label: N_("San Francisco"), latitude: 37.774929, longitude: -122.419416, timezone: "America/Los_Angeles", locale: "en-US" },
  { id: "shanghai", label: N_("Shanghai"), latitude: 31.230416, longitude: 121.473701, timezone: "Asia/Shanghai", locale: "zh-Hans-CN" },
  { id: "saopaulo", label: N_("São Paulo"), latitude: -23.55052, longitude: -46.633309, timezone: "America/Sao_Paulo", locale: "pt-BR" },
  { id: "tokyo", label: N_("Tokyo"), latitude: 35.689487, longitude: 139.691706, timezone: "Asia/Tokyo", locale: "ja-JP" },
  { id: "unavailable", label: N_("Location unavailable") },
];

export class EmulationModel {
  readonly changed = new Signal();
  /** The device being emulated, or null when off. */
  device: Device | null = null;
  width = 400;
  height = 720;
  landscape = false;
  rendering: Rendering = { ...DEFAULT_RENDERING };
  /** The page's own viewport before emulation, to fit devices into. */
  private viewport: { width: number; height: number } | null = null;
  private touched = new Set<string>();

  constructor(private cdp: Cdp) {}

  scale(): number {
    if (!this.viewport) return 1;
    const [w, h] = this.size();
    return Math.min(1, (this.viewport.width - 16) / w, (this.viewport.height - 16) / h);
  }

  size(): [number, number] {
    return this.landscape ? [this.height, this.width] : [this.width, this.height];
  }

  async setDevice(device: Device | null) {
    if (device && !this.device) {
      try {
        const { result } = await this.cdp.send("Runtime.evaluate", {
          expression: "[innerWidth, innerHeight]",
          returnByValue: true,
        });
        const [width, height] = result.value as number[];
        this.viewport = { width, height };
      } catch {
        this.viewport = null;
      }
    }
    this.device = device;
    if (device && device.id !== "responsive") {
      this.width = device.width;
      this.height = device.height;
    }
    await this.applyDevice();
  }

  setSize(width: number, height: number) {
    this.width = Math.max(50, Math.min(9999, Math.round(width)));
    this.height = Math.max(50, Math.min(9999, Math.round(height)));
    void this.applyDevice();
  }

  rotate() {
    this.landscape = !this.landscape;
    void this.applyDevice();
  }

  private async applyDevice() {
    const device = this.device;
    this.touched.add("device");
    if (!device) {
      this.cdp.fire("Emulation.clearDeviceMetricsOverride");
      this.cdp.fire("Emulation.setTouchEmulationEnabled", { enabled: false });
      this.cdp.fire("Emulation.setEmitTouchEventsForMouse", { enabled: false });
      this.cdp.fire("Emulation.setUserAgentOverride", { userAgent: "" });
      this.changed.notify();
      return;
    }
    const [width, height] = this.size();
    await this.cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: device.dpr,
      mobile: device.mobile,
      scale: this.scale(),
      screenWidth: width,
      screenHeight: height,
      screenOrientation: this.landscape
        ? { type: "landscapePrimary", angle: 90 }
        : { type: "portraitPrimary", angle: 0 },
    }).catch(() => {});
    this.cdp.fire("Emulation.setTouchEmulationEnabled", { enabled: device.touch, maxTouchPoints: device.touch ? 5 : 1 });
    this.cdp.fire("Emulation.setEmitTouchEventsForMouse", { enabled: device.touch, configuration: device.mobile ? "mobile" : "desktop" });
    this.cdp.fire("Emulation.setUserAgentOverride", { userAgent: userAgentFor(device.ua) });
    this.changed.notify();
  }

  setRendering(patch: Partial<Rendering>) {
    const next = { ...this.rendering, ...patch };
    const before = this.rendering;
    this.rendering = next;
    const changed = (key: keyof Rendering) => key in patch && before[key] !== next[key];
    if (changed("paintFlashing")) this.cdp.fire("Overlay.setShowPaintRects", { result: next.paintFlashing });
    if (changed("layoutShifts")) this.cdp.fire("Overlay.setShowLayoutShiftRegions", { result: next.layoutShifts });
    if (changed("layerBorders")) this.cdp.fire("Overlay.setShowDebugBorders", { show: next.layerBorders });
    if (changed("fpsMeter")) this.cdp.fire("Overlay.setShowFPSCounter", { show: next.fpsMeter });
    if (changed("scrollIssues")) this.cdp.fire("Overlay.setShowScrollBottleneckRects", { show: next.scrollIssues });
    if (["media", "colorScheme", "reducedMotion", "contrast", "forcedColors"].some((k) => changed(k as keyof Rendering))) {
      this.touched.add("media");
      this.cdp.fire("Emulation.setEmulatedMedia", {
        media: next.media,
        features: [
          { name: "prefers-color-scheme", value: next.colorScheme },
          { name: "prefers-reduced-motion", value: next.reducedMotion },
          { name: "prefers-contrast", value: next.contrast },
          { name: "forced-colors", value: next.forcedColors },
        ],
      });
    }
    if (changed("vision")) this.cdp.fire("Emulation.setEmulatedVisionDeficiency", { type: next.vision });
    if (changed("disableJs")) this.cdp.fire("Emulation.setScriptExecutionDisabled", { value: next.disableJs });
    if (changed("focusedPage")) this.cdp.fire("Emulation.setFocusEmulationEnabled", { enabled: next.focusedPage });
    if (changed("cpuThrottle")) this.cdp.fire("Emulation.setCPUThrottlingRate", { rate: next.cpuThrottle });
    if (changed("geolocation")) {
      this.touched.add("geolocation");
      const place = LOCATIONS.find((l) => l.id === next.geolocation);
      if (!next.geolocation) this.cdp.fire("Emulation.clearGeolocationOverride");
      else if (place?.latitude === undefined) this.cdp.fire("Emulation.setGeolocationOverride", {});
      else this.cdp.fire("Emulation.setGeolocationOverride", { latitude: place.latitude, longitude: place.longitude, accuracy: 100 });
    }
    if (changed("timezone")) {
      this.touched.add("timezone");
      this.cdp.fire("Emulation.setTimezoneOverride", { timezoneId: next.timezone });
    }
    if (changed("locale")) {
      this.touched.add("locale");
      this.cdp.fire("Emulation.setLocaleOverride", { locale: next.locale });
    }
    this.changed.notify();
  }

  /** The calls that undo everything this model changed. */
  resetCalls(): [string, object?][] {
    const calls: [string, object?][] = [];
    const r = this.rendering;
    if (this.touched.has("device")) {
      calls.push(
        ["Emulation.clearDeviceMetricsOverride"],
        ["Emulation.setTouchEmulationEnabled", { enabled: false }],
        ["Emulation.setEmitTouchEventsForMouse", { enabled: false }],
        ["Emulation.setUserAgentOverride", { userAgent: "" }],
      );
    }
    if (r.paintFlashing) calls.push(["Overlay.setShowPaintRects", { result: false }]);
    if (r.layoutShifts) calls.push(["Overlay.setShowLayoutShiftRegions", { result: false }]);
    if (r.layerBorders) calls.push(["Overlay.setShowDebugBorders", { show: false }]);
    if (r.fpsMeter) calls.push(["Overlay.setShowFPSCounter", { show: false }]);
    if (r.scrollIssues) calls.push(["Overlay.setShowScrollBottleneckRects", { show: false }]);
    if (this.touched.has("media")) calls.push(["Emulation.setEmulatedMedia", { media: "", features: [] }]);
    if (r.vision !== "none") calls.push(["Emulation.setEmulatedVisionDeficiency", { type: "none" }]);
    if (r.disableJs) calls.push(["Emulation.setScriptExecutionDisabled", { value: false }]);
    if (r.focusedPage) calls.push(["Emulation.setFocusEmulationEnabled", { enabled: false }]);
    if (r.cpuThrottle !== 1) calls.push(["Emulation.setCPUThrottlingRate", { rate: 1 }]);
    if (this.touched.has("geolocation")) calls.push(["Emulation.clearGeolocationOverride"]);
    if (this.touched.has("timezone")) calls.push(["Emulation.setTimezoneOverride", { timezoneId: "" }]);
    if (this.touched.has("locale")) calls.push(["Emulation.setLocaleOverride", { locale: "" }]);
    return calls;
  }
}
