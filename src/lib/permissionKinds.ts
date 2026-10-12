import { PermissionKind } from "./tauriApi";
import { N_ } from "../i18n";

// Shared between SitePermissionsPanel.tsx (single-origin popup) and
// SitePermissionsPage.tsx (browser://permissions overview) so the set of
// permission kinds and their display labels only live in one place.
export const KINDS: { kind: PermissionKind; label: string }[] = [
  { kind: "camera", label: N_("Camera") },
  { kind: "microphone", label: N_("Microphone") },
  { kind: "geolocation", label: N_("Location") },
  { kind: "notifications", label: N_("Notifications") },
  { kind: "cookies", label: N_("Cookies") },
  { kind: "autoplay", label: N_("Autoplay sound") },
];
