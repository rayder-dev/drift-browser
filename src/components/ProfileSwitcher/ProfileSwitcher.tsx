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
} from "../../lib/ipcApi";
import { focusToCss } from "../../lib/imageFocus";
import { profileName } from "../../lib/profileName";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import styles from "./ProfileSwitcher.module.css";
import { t } from "../../i18n";

const KIND = "profiles";
const MENU_WIDTH = 240;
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
    const rows = Math.min(Math.max(profiles.length, 1), MAX_VISIBLE_PROFILES);
    void showOverlay(KIND, {
      left: rect.right - MENU_WIDTH,
      top: rect.bottom + OVERLAY_GAP_PX,
      width: MENU_WIDTH,
      height: MENU_CHROME_HEIGHT + rows * PROFILE_ROW_HEIGHT,
    });
  }

  const active = profiles.find((p) => p.id === activeId);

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
        title={active ? t("Profile: {0}", { 0: profileName(active.name) }) : t("Profile")}
        style={{
          background: avatar ? "transparent" : active ? active.color : "var(--accent)",
        }}
        data-toolbar-anchor="profile"
      >
        {avatar ? (
          <img
            src={avatar.url}
            alt=""
            className={styles.avatarImage}
            style={{ objectPosition: focusToCss(avatar) }}
          />
        ) : active ? (
          initialOf(profileName(active.name))
        ) : (
          "?"
        )}
      </button>
    </div>
  );
}
