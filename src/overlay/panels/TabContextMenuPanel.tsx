import { useEffect, useState } from "react";
import {
  AppWindow,
  ChevronRight,
  Columns2,
  CopyPlus,
  Group,
  MoonStar,
  Pin,
  PinOff,
  RefreshCw,
  Sun,
  Ungroup,
  VenetianMask,
  XCircle,
} from "lucide-react";
import { emitTo } from "@ipc/event";
import {
  getTabAutoReload,
  hideOverlay,
  setTabAutoReload,
} from "../../lib/ipcApi";
import { GROUP_COLORS } from "../../lib/tabGroups";
import styles from "../../components/Toolbar/OverflowMenu.module.css";

import { N_, t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

export interface TabContextPayload {
  tabId: string;
  url: string;
  title: string;
  pinned: boolean;
  groupId: string | null;
  groups: { id: string; name: string; color: string }[];
  isActive: boolean;
  suspended: boolean;
  suspensionDisabled: boolean;
  muted: boolean;
  inSplit: boolean;
  canSplit: boolean;
  canDetach: boolean;
}


const RELOAD_INTERVALS: { label: string; seconds: number | null }[] = [
  { label: N_("Off"), seconds: null },
  { label: N_("Every 10 seconds"), seconds: 10 },
  { label: N_("Every 30 seconds"), seconds: 30 },
  { label: N_("Every minute"), seconds: 60 },
  { label: N_("Every 5 minutes"), seconds: 300 },
  { label: N_("Every 15 minutes"), seconds: 900 },
];

function reloadLabel(seconds: number | null): string {
  return RELOAD_INTERVALS.find((i) => i.seconds === seconds)?.label ?? t("Every {0} s", { 0: seconds });
}

export function TabContextMenuPanel({ payload }: { payload: TabContextPayload }) {
  const [showGroupPicker, setShowGroupPicker] = useState(false);
  const [showReloadPicker, setShowReloadPicker] = useState(false);
  const [reloadEvery, setReloadEvery] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getTabAutoReload(payload.tabId).then((seconds) => {
      if (!cancelled) setReloadEvery(seconds);
    });
    return () => {
      cancelled = true;
    };
  }, [payload.tabId]);
  const [newGroupName, setNewGroupName] = useState(() => t("New group"));

  function addToGroup(groupId: string) {
    void hideOverlay();
    void emitTo(windowLabel(), "tab-context-action", { action: "add-to-group", tabId: payload.tabId, groupId });
  }

  function createGroup(color: string) {
    void hideOverlay();
    void emitTo(windowLabel(), "tab-context-action", {
      action: "create-group",
      tabId: payload.tabId,
      name: newGroupName.trim() || t("New group"),
      color,
    });
  }

  return (
    <div
      className={styles.menu}
      role="menu"
      data-focus={showGroupPicker && payload.groupId === null ? "" : undefined}
      style={{ position: "static", inset: "auto", width: "100%", height: "auto" }}
    >
      <button
        className={styles.item}
        role="menuitem"
        onClick={() => {
          void hideOverlay();
          void emitTo(windowLabel(), "tab-context-action", {
            action: payload.pinned ? "unpin" : "pin",
            tabId: payload.tabId,
          });
        }}
      >
        {payload.pinned ? <PinOff size={14} strokeWidth={2.25} /> : <Pin size={14} strokeWidth={2.25} />}
        {payload.pinned ? t("Unpin tab") : t("Pin tab")}
      </button>

      {payload.canDetach && (
        <button
          className={styles.item}
          role="menuitem"
          onClick={() => {
            void hideOverlay();
            void emitTo(windowLabel(), "tab-context-action", { action: "open-in-new-window", tabId: payload.tabId });
          }}
        >
          <AppWindow size={14} strokeWidth={2.25} />
          {t("Open in new window")}
        </button>
      )}

      <button
        className={styles.item}
        role="menuitem"
        onClick={() => {
          void hideOverlay();
          void emitTo(windowLabel(), "tab-context-action", {
            action: "duplicate",
            tabId: payload.tabId,
          });
        }}
      >
        <CopyPlus size={14} strokeWidth={2.25} />
        {t("Duplicate tab")}
      </button>

      <button
        className={styles.item}
        role="menuitem"
        onClick={() => {
          void hideOverlay();
          void emitTo(windowLabel(), "tab-context-action", {
            action: "open-incognito",
            tabId: payload.tabId,
            url: payload.url,
          });
        }}
      >
        <VenetianMask size={14} strokeWidth={2.25} />
        {t("Open in incognito tab")}
      </button>

      {payload.groupId !== null ? (
        <button
          className={styles.item}
          role="menuitem"
          onClick={() => {
            void hideOverlay();
            void emitTo(windowLabel(), "tab-context-action", { action: "ungroup", tabId: payload.tabId });
          }}
        >
          <Ungroup size={14} strokeWidth={2.25} />
          {t("Remove from group")}
        </button>
      ) : !showGroupPicker ? (
        <button className={styles.item} role="menuitem" onClick={() => setShowGroupPicker(true)}>
          <Group size={14} strokeWidth={2.25} />
          {t("Add to group")}
          <ChevronRight size={13} strokeWidth={2.25} style={{ marginLeft: "auto", opacity: 0.6, pointerEvents: "none" }} />
        </button>
      ) : (
        <div data-focus-group="" className={styles.focusGroup}>
          {payload.groups.map((g) => (
            <button
              key={g.id}
              className={styles.item}
              role="menuitem"
              onClick={() => addToGroup(g.id)}
              style={{ gap: 8 }}
            >
              <span style={{ width: 10, height: 10, borderRadius: "50%", background: g.color, flexShrink: 0 }} />
              {g.name}
            </button>
          ))}
          {payload.groups.length > 0 && <div className={styles.divider} role="separator" />}
          <div style={{ padding: "2px 8px 6px" }}>
            <input
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder={t("Group name")}
              aria-label={t("New group name")}
              style={{
                width: "100%",
                boxSizing: "border-box",
                padding: "5px 7px",
                borderRadius: 6,
                border: "1px solid var(--border-soft)",
                background: "var(--bg-app)",
                color: "var(--text-primary)",
                fontSize: 12.5,
              }}
            />
          </div>
          <div style={{ display: "flex", gap: 8, padding: "0 8px 4px" }}>
            {GROUP_COLORS.map((color) => (
              <button
                key={color}
                onClick={() => createGroup(color)}
                title={t("Create group")}
                aria-label={t("Create group with this color")}
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: "50%",
                  background: color,
                  border: "none",
                  padding: 0,
                  cursor: "pointer",
                }}
              />
            ))}
          </div>
        </div>
      )}

      <button
        className={styles.item}
        role="menuitem"
        aria-expanded={showReloadPicker}
        onClick={() => setShowReloadPicker((open) => !open)}
      >
        <RefreshCw size={14} strokeWidth={2.25} />
        {reloadEvery === null ? t("Reload automatically") : t(reloadLabel(reloadEvery))}
        <ChevronRight size={13} strokeWidth={2.25} style={{ marginLeft: "auto", pointerEvents: "none" }} />
      </button>

      {showReloadPicker &&
        RELOAD_INTERVALS.map((interval) => (
          <button
            key={interval.label}
            className={styles.item}
            role="menuitem"
            style={{
              paddingLeft: 30,
              color: interval.seconds === reloadEvery ? "var(--accent)" : undefined,
            }}
            onClick={() => {
              setReloadEvery(interval.seconds);
              setShowReloadPicker(false);
              void setTabAutoReload(payload.tabId, interval.seconds);
            }}
          >
            {t(interval.label)}
          </button>
        ))}

      {!payload.isActive && !payload.suspended && (
        <button
          className={styles.item}
          role="menuitem"
          onClick={() => {
            void hideOverlay();
            void emitTo(windowLabel(), "tab-context-action", { action: "suspend", tabId: payload.tabId });
          }}
        >
          <MoonStar size={14} strokeWidth={2.25} />
          {t("Suspend tab now")}
        </button>
      )}

      <button
        className={styles.item}
        role="menuitem"
        onClick={() => {
          void hideOverlay();
          void emitTo(windowLabel(), "tab-context-action", {
            action: "toggle-suspension-disabled",
            tabId: payload.tabId,
          });
        }}
      >
        {payload.suspensionDisabled ? <MoonStar size={14} strokeWidth={2.25} /> : <Sun size={14} strokeWidth={2.25} />}
        {payload.suspensionDisabled ? t("Allow auto-suspend") : t("Never suspend this tab")}
      </button>

      {payload.canSplit && (
        <button
          className={styles.item}
          role="menuitem"
          onClick={() => {
            void hideOverlay();
            void emitTo(windowLabel(), "tab-context-action", {
              action: payload.inSplit ? "remove-from-split" : "split-with",
              tabId: payload.tabId,
            });
          }}
        >
          <Columns2 size={14} strokeWidth={2.25} />
          {payload.inSplit ? t("Remove from split view") : t("Open in split view")}
        </button>
      )}

      <button
        className={styles.item}
        role="menuitem"
        onClick={() => {
          void hideOverlay();
          void emitTo(windowLabel(), "tab-context-action", { action: "close-others", tabId: payload.tabId });
        }}
      >
        <XCircle size={14} strokeWidth={2.25} />
        {t("Close other tabs")}
      </button>
    </div>
  );
}
