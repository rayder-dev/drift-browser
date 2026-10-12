import { RotateCcw } from "lucide-react";
import { t } from "../../i18n";
import { useSignal } from "./cdp";
import { DEVICES, LOCATIONS, VISION_DEFICIENCIES, type Rendering } from "./emulation";
import type { DevtoolsSession } from "./session";
import { Check, Select, ToolButton } from "./ui";
import s from "./DevTools.module.css";

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className={s.renderRow}>
      <div>
        <div className={s.renderLabel}>{label}</div>
        {hint && <div className={s.dim}>{hint}</div>}
      </div>
      <div>{children}</div>
    </div>
  );
}

/** Chrome's Rendering and Sensors drawers, together. */
export function RenderingPane({ session }: { session: DevtoolsSession }) {
  const emulation = session.emulation;
  useSignal(emulation.changed);
  const r = emulation.rendering;
  const set = (patch: Partial<Rendering>) => emulation.setRendering(patch);
  const toggle = (key: keyof Rendering, label: string, hint: string) => (
    <Row label={label} hint={hint}>
      <Check label="" checked={Boolean(r[key])} onChange={(v) => set({ [key]: v } as Partial<Rendering>)} />
    </Row>
  );
  return (
    <div className={s.rendering}>
      <h4 className={s.appSubtitle}>{t("Rendering")}</h4>
      {toggle("paintFlashing", t("Paint flashing"), t("Highlights areas of the page that need to be repainted."))}
      {toggle("layoutShifts", t("Layout shift regions"), t("Highlights areas of the page that moved."))}
      {toggle("layerBorders", t("Layer borders"), t("Shows layer borders and tiles."))}
      {toggle("fpsMeter", t("Frame rendering stats"), t("Shows frame rate and GPU usage on the page."))}
      {toggle("scrollIssues", t("Scrolling performance issues"), t("Highlights elements that can slow scrolling."))}
      <Row label={t("Emulate CSS media type")}>
        <Select title={t("Emulate CSS media type")} value={r.media} onChange={(media) => set({ media })} options={[{ value: "", label: t("No emulation") }, { value: "screen", label: "screen" }, { value: "print", label: "print" }]} />
      </Row>
      <Row label="prefers-color-scheme">
        <Select title="prefers-color-scheme" value={r.colorScheme} onChange={(colorScheme) => set({ colorScheme })} options={[{ value: "", label: t("No emulation") }, { value: "light", label: "light" }, { value: "dark", label: "dark" }]} />
      </Row>
      <Row label="prefers-reduced-motion">
        <Select title="prefers-reduced-motion" value={r.reducedMotion} onChange={(reducedMotion) => set({ reducedMotion })} options={[{ value: "", label: t("No emulation") }, { value: "reduce", label: "reduce" }, { value: "no-preference", label: "no-preference" }]} />
      </Row>
      <Row label="prefers-contrast">
        <Select title="prefers-contrast" value={r.contrast} onChange={(contrast) => set({ contrast })} options={[{ value: "", label: t("No emulation") }, { value: "more", label: "more" }, { value: "less", label: "less" }, { value: "no-preference", label: "no-preference" }]} />
      </Row>
      <Row label="forced-colors">
        <Select title="forced-colors" value={r.forcedColors} onChange={(forcedColors) => set({ forcedColors })} options={[{ value: "", label: t("No emulation") }, { value: "active", label: "active" }, { value: "none", label: "none" }]} />
      </Row>
      <Row label={t("Emulate vision deficiencies")}>
        <Select title={t("Emulate vision deficiencies")} value={r.vision} onChange={(vision) => set({ vision })} options={VISION_DEFICIENCIES.map((v) => ({ value: v.id, label: t(v.label) }))} />
      </Row>
      {toggle("disableJs", t("Disable JavaScript"), t("Applies from the next script the page runs."))}
      {toggle("focusedPage", t("Emulate a focused page"), t("Keeps the page focused while you work in the tools."))}

      <h4 className={s.appSubtitle}>{t("Sensors")}</h4>
      <Row label={t("Location")} hint={t("Also sets the matching time zone and language when picked.")}>
        <Select
          title={t("Location")}
          value={r.geolocation}
          onChange={(id) => {
            const place = LOCATIONS.find((l) => l.id === id);
            set({ geolocation: id, timezone: place?.timezone ?? r.timezone, locale: place?.locale ?? r.locale });
          }}
          options={LOCATIONS.map((l) => ({ value: l.id, label: t(l.label) }))}
        />
      </Row>
      <Row label={t("Time zone")}>
        <input
          className={s.textInput}
          defaultValue={r.timezone}
          key={r.timezone}
          placeholder="Europe/Moscow"
          aria-label={t("Time zone")}
          onKeyDown={(e) => e.key === "Enter" && set({ timezone: e.currentTarget.value.trim() })}
          onBlur={(e) => e.currentTarget.value.trim() !== r.timezone && set({ timezone: e.currentTarget.value.trim() })}
        />
      </Row>
      <Row label={t("Locale")}>
        <input
          className={s.textInput}
          defaultValue={r.locale}
          key={r.locale}
          placeholder="ru-RU"
          aria-label={t("Locale")}
          onKeyDown={(e) => e.key === "Enter" && set({ locale: e.currentTarget.value.trim() })}
          onBlur={(e) => e.currentTarget.value.trim() !== r.locale && set({ locale: e.currentTarget.value.trim() })}
        />
      </Row>
    </div>
  );
}

/** The device-mode bar shown while a device is emulated. */
export function DeviceToolbar({ session }: { session: DevtoolsSession }) {
  const emulation = session.emulation;
  useSignal(emulation.changed);
  const device = emulation.device;
  if (!device) return null;
  const [width, height] = emulation.size();
  const responsive = device.id === "responsive";
  const setDimension = (which: "w" | "h", value: string) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return;
    const [w, h] = which === "w" ? [n, height] : [width, n];
    if (emulation.landscape) emulation.setSize(h, w);
    else emulation.setSize(w, h);
  };
  return (
    <div className={s.deviceBar}>
      <Select
        title={t("Device")}
        value={device.id}
        onChange={(id) => void emulation.setDevice(DEVICES.find((d) => d.id === id) ?? null)}
        options={DEVICES.map((d) => ({ value: d.id, label: d.id === "responsive" ? t("Responsive") : d.name }))}
      />
      <input
        className={s.dimInput}
        key={`w${width}`}
        defaultValue={width}
        disabled={!responsive}
        aria-label={t("Width")}
        onKeyDown={(e) => e.key === "Enter" && setDimension("w", e.currentTarget.value)}
        onBlur={(e) => setDimension("w", e.currentTarget.value)}
      />
      ×
      <input
        className={s.dimInput}
        key={`h${height}`}
        defaultValue={height}
        disabled={!responsive}
        aria-label={t("Height")}
        onKeyDown={(e) => e.key === "Enter" && setDimension("h", e.currentTarget.value)}
        onBlur={(e) => setDimension("h", e.currentTarget.value)}
      />
      <span className={s.dim}>
        {Math.round(emulation.scale() * 100)}% · DPR {device.dpr}
      </span>
      <ToolButton icon={RotateCcw} title={t("Rotate")} onClick={() => emulation.rotate()} />
    </div>
  );
}
