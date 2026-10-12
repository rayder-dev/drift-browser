import { useEffect, useRef, useState } from "react";
import { listen } from "../../lib/events";
import {
  showOverlay,
  hideOverlay,
  getActiveProfile,
  getProfileAvatar,
  listProfiles,
  Profile,
  StoredImage,
} from "../../lib/tauriApi";
import { focusToCss } from "../../lib/imageFocus";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import styles from "./ProfileSwitcher.module.css";
import { t } from "../../i18n";

const KIND = "profiles";
const MENU_WIDTH = 240;
// Keep in step with ProfilesPanel.tsx, which grows to fit and scrolls past
// this many profiles. The chrome is padding, border and the "Add profile" row.
const MAX_VISIBLE_PROFILES = 4;
const PROFILE_ROW_HEIGHT = 32;
const MENU_CHROME_HEIGHT = 50;

function initialOf(name: string): string {
  return name.trim().slice(0, 2).toUpperCase() || "?";
}

export function ProfileSwitcher() {
  const open = useOverlayOpen(KIND);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  function refresh() {
    void Promise.all([listProfiles(), getActiveProfile()]).then(([list, active]) => {
      setProfiles(list);
      setActiveId(active);
    });
  }

  useEffect(() => {
    refresh();
  }, []);

  // Re-fetch every time the dropdown opens/closes, since creating/renaming/
  // removing a profile happens inside ProfilesPanel.tsx — a separate
  // document in the overlay webview — rather than here.
  useEffect(() => {
    if (!open) refresh();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        void hideOverlay();
      }
    }
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, [open]);

  function toggle() {
    if (open) {
      void hideOverlay();
      return;
    }
    const rect = triggerRef.current!.getBoundingClientRect();
    // A first guess at the panel's height from the profile count; the panel
    // itself refits to its content as soon as it renders.
    const rows = Math.min(Math.max(profiles.length, 1), MAX_VISIBLE_PROFILES);
    void showOverlay(KIND, {
      left: rect.right - MENU_WIDTH,
      top: rect.bottom + OVERLAY_GAP_PX,
      width: MENU_WIDTH,
      height: MENU_CHROME_HEIGHT + rows * PROFILE_ROW_HEIGHT,
    });
  }

  const active = profiles.find((p) => p.id === activeId);

  // The active profile's picture, if it has one. Re-read on
  // "profiles-changed", which the avatar commands emit, so choosing a
  // picture in the panel updates this button without a restart.
  const [avatar, setAvatar] = useState<StoredImage | null>(null);
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    const load = () => {
      void getProfileAvatar(activeId).then((url) => {
        if (!cancelled) setAvatar(url);
      });
    };
    load();
    const unlisten = listen("profiles-changed", load);
    return () => {
      cancelled = true;
      void unlisten.then((fn) => fn());
    };
  }, [activeId]);

  return (
    <div ref={rootRef}>
      <button
        ref={triggerRef}
        className={styles.trigger}
        data-active={open ? "" : undefined}
        onClick={toggle}
        title={active ? `Profile: ${active.name}` : t("Profile")}
        // Dropped entirely once there is a picture: any of it left visible
        // reads as a coloured ring drawn around the photo rather than as the
        // profile's colour.
        style={{
          background: avatar ? "transparent" : active ? active.color : "var(--accent)",
        }}
        // Right edge OverflowMenu.tsx anchors its widened dropdown to — see
        // that file's toggle() for why.
        data-toolbar-anchor="profile"
      >
        {avatar ? (
          // Framed where the user put it: in a 26-pixel circle the difference
          // between the centre of a photograph and the face in it is the
          // difference between a portrait and a shoulder.
          <img
            src={avatar.url}
            alt=""
            className={styles.avatarImage}
            style={{ objectPosition: focusToCss(avatar) }}
          />
        ) : active ? (
          initialOf(active.name)
        ) : (
          "?"
        )}
      </button>
    </div>
  );
}
