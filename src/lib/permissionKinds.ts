import { PermissionKind } from "./ipcApi";
import { N_ } from "../i18n";

export const KINDS: { kind: PermissionKind; label: string; askLabel?: string }[] = [
  { kind: "camera", label: N_("Camera") },
  { kind: "microphone", label: N_("Microphone") },
  { kind: "geolocation", label: N_("Location") },
  { kind: "notifications", label: N_("Notifications") },
  { kind: "cookies", label: N_("Cookies") },
  { kind: "autoplay", label: N_("Autoplay sound") },
  { kind: "webgpu", label: N_("WebGPU (3D and AI on the page)"), askLabel: N_("Off (default)") },
];
