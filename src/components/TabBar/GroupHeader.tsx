import { useState } from "react";
import { TabGroup } from "../../state/TabSystemContext";
import { t } from "../../i18n";

/** A tab group's chip in the strip or the vertical list: a click folds the
 * group, a double-click renames it in place.
 *
 * In place, not through `window.prompt`: that is WebView2's own dialog,
 * titled with the app's internal origin ("tauri.localhost says") and drawn
 * in the system's style rather than the browser's. */
export function GroupHeader({
  group,
  className,
  dotClassName,
  onToggle,
  onRename,
}: {
  group: TabGroup;
  className: string;
  dotClassName: string;
  onToggle: () => void;
  onRename: (name: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  if (draft !== null) {
    const commit = () => {
      const name = draft.trim();
      setDraft(null);
      if (name && name !== group.name) onRename(name);
    };
    return (
      <span className={className}>
        <span className={dotClassName} style={{ background: group.color }} />
        <input
          // Focused the moment it appears, which is the whole of the gesture.
          autoFocus
          value={draft}
          aria-label={t("Rename group")}
          size={Math.max(4, draft.length)}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            else if (e.key === "Escape") setDraft(null);
          }}
          style={{
            font: "inherit",
            color: "inherit",
            background: "transparent",
            border: "none",
            outline: "none",
            padding: 0,
            minWidth: 0,
          }}
        />
      </span>
    );
  }

  return (
    <button
      className={className}
      onClick={onToggle}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setDraft(group.name);
      }}
      title={group.collapsed ? t("Expand group (double-click to rename)") : t("Collapse group (double-click to rename)")}
    >
      <span className={dotClassName} style={{ background: group.color }} />
      {group.name}
    </button>
  );
}
