import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { cx } from "./ui";
import s from "./DevTools.module.css";

function summary(value: unknown): string {
  if (Array.isArray(value)) return `Array(${value.length})`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    return `{${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ", …" : ""}}`;
  }
  return "";
}

function Scalar({ value }: { value: unknown }) {
  if (value === null) return <span className={s.vNull}>null</span>;
  if (typeof value === "string") return <span className={s.vString}>{JSON.stringify(value)}</span>;
  if (typeof value === "number") return <span className={s.vNumber}>{value}</span>;
  if (typeof value === "boolean") return <span className={s.vBoolean}>{String(value)}</span>;
  return <span>{String(value)}</span>;
}

/** A parsed JSON value as an expandable tree — Network's Preview tab and
 * storage values that hold JSON. */
export function JsonTree({ value, name, open: initiallyOpen = false }: { value: unknown; name?: string; open?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const container = value !== null && typeof value === "object";
  return (
    <div className={s.objTree}>
      {container ? (
        <button type="button" className={s.objRow} aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={11} className={cx(s.objToggle, open && s.objToggleOpen)} />
          {name !== undefined && <span className={s.objKey}>{name}</span>}
          {name !== undefined && ": "}
          <span className={s.vObject}>{summary(value)}</span>
        </button>
      ) : (
        <div className={s.objRow}>
          <span className={s.objToggleSpace} />
          {name !== undefined && <span className={s.objKey}>{name}</span>}
          {name !== undefined && ": "}
          <Scalar value={value} />
        </div>
      )}
      {container && open && (
        <div className={s.objChildren}>
          {Object.entries(value as Record<string, unknown>)
            .slice(0, 1000)
            .map(([key, child]) => (
              <JsonTree key={key} name={key} value={child} />
            ))}
        </div>
      )}
    </div>
  );
}

/** `text` as JSON, or undefined when it is not. */
export function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed || !/^[[{"\d-tfn]/.test(trimmed)) return undefined;
  try {
    return JSON.parse(trimmed.replace(/^\)\]\}'[^\n]*\n/, ""));
  } catch {
    return undefined;
  }
}
