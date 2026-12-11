import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { TabGroup } from "../../state/TabSystemContext";
import { t } from "../../i18n";

export function GroupHeader({
  group,
  className,
  dotClassName,
  onToggle,
  onRename,
  onRemove,
}: {
  group: TabGroup;
  className: string;
  dotClassName: string;
  onToggle: () => void;
  onRename: (name: string) => void;
  onRemove?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const foldTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (foldTimer.current !== null) window.clearTimeout(foldTimer.current);
    },
    [],
  );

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
          autoFocus
          value={draft}
          aria-label={t("Rename group")}
          size={Math.max(4, draft.length)}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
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
      onClick={() => {
        if (foldTimer.current !== null) window.clearTimeout(foldTimer.current);
        foldTimer.current = window.setTimeout(() => {
          foldTimer.current = null;
          onToggle();
        }, 220);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (foldTimer.current !== null) window.clearTimeout(foldTimer.current);
        foldTimer.current = null;
        setDraft(group.name);
      }}
      title={group.collapsed ? t("Expand group (double-click to rename)") : t("Collapse group (double-click to rename)")}
    >
      <span className={dotClassName} style={{ background: group.color }} />
      {group.name}
      {onRemove && (
        <span
          role="button"
          tabIndex={0}
          title={t("End split view")}
          aria-label={t("End split view")}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              onRemove();
            }
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 16, height: 16, marginLeft: 6, borderRadius: 4, cursor: "pointer", opacity: 0.8 }}
        >
          <X size={12} strokeWidth={2.5} />
        </span>
      )}
    </button>
  );
}
