import { useState } from "react";
import { Camera, Bell, MapPin, Mic, Volume2 } from "lucide-react";
import { hideOverlay, respondToPermission, PermissionKind } from "../../lib/tauriApi";
import { t } from "../../i18n";

export interface PermissionPromptPayload {
  requestId: string;
  origin: string;
  kind: PermissionKind;
}

const ICONS: Record<PermissionKind, typeof Camera> = {
  camera: Camera,
  microphone: Mic,
  geolocation: MapPin,
  notifications: Bell,
  cookies: Bell,
  // Never actually prompted for — autoplay is decided by a setting and a
  // per-site override, not by a page asking. Present because the map is
  // exhaustive over PermissionKind.
  autoplay: Volume2,
};

const LABELS: Record<PermissionKind, string> = {
  camera: "use your camera",
  microphone: "use your microphone",
  geolocation: "know your location",
  notifications: "show notifications",
  cookies: "use cookies",
  autoplay: "play sound automatically",
};

export function PermissionPromptPanel({ payload }: { payload: PermissionPromptPayload }) {
  const [remember, setRemember] = useState(true);
  const Icon = ICONS[payload.kind];

  function respond(allow: boolean) {
    void respondToPermission(payload.requestId, allow, remember);
    void hideOverlay();
  }

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        padding: 12,
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
        border: "1px solid var(--border-soft)",
        borderRadius: 8,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        fontSize: 13,
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        <Icon size={16} strokeWidth={2.25} style={{ flexShrink: 0, marginTop: 1 }} />
        <div>
          <strong>{payload.origin}</strong>{" "}{t("wants to")}{" "}{LABELS[payload.kind]}.
        </div>
      </div>
      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, opacity: 0.8 }}>
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        {t("Remember this decision")}
      </label>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button
          onClick={() => respond(false)}
          style={{
            padding: "6px 12px",
            border: "none",
            borderRadius: 6,
            background: "transparent",
            color: "inherit",
            cursor: "pointer",
          }}
        >
          {t("Block")}
        </button>
        <button
          onClick={() => respond(true)}
          style={{
            padding: "6px 12px",
            border: "none",
            borderRadius: 6,
            background: "var(--accent, #5b8cff)",
            color: "#fff",
            cursor: "pointer",
          }}
        >
          {t("Allow")}
        </button>
      </div>
    </div>
  );
}
