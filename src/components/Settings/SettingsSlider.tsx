import { InputHTMLAttributes, useState } from "react";

type SliderProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: number;
  /** Called once the person lets go (pointer released, key released, focus
   * left), with the value they settled on. */
  onCommit: (value: number) => void;
  /** Writes the value beside the slider. It follows the thumb while it is
   * being dragged; without it the setting's number was only to be found in
   * its collapsed explanation, and only after letting go. */
  format?: (value: number) => string;
};

/** A settings slider that saves when it is released rather than at every
 * step of the drag.
 *
 * Saving at every step made "Sidebar width" shake the whole page: Settings is
 * itself a tab to the right of the sidebar, so each new width moved the page
 * -- and the slider with it -- under a pointer that had not moved, which read
 * as yet another value, which moved the page again. "Default zoom" did the
 * same through the page's own zoom. Every other slider sent a settings write
 * per pixel, and a late reply could briefly pull the thumb back to an older
 * value. While dragging, the thumb now follows the pointer on its own and
 * nothing else changes. */
export function SettingsSlider({ value, onCommit, format, ...rest }: SliderProps) {
  const [draft, setDraft] = useState<number | null>(null);

  function commit() {
    if (draft === null) return;
    if (draft !== value) onCommit(draft);
    setDraft(null);
  }

  const input = (
    <input
      {...rest}
      type="range"
      value={draft ?? value}
      onChange={(e) => setDraft(Number(e.target.value))}
      onPointerUp={commit}
      onPointerCancel={commit}
      onKeyUp={commit}
      onBlur={commit}
    />
  );
  if (!format) return input;
  return (
    <span style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
      <output
        style={{
          minWidth: 64,
          textAlign: "right",
          fontSize: 12,
          fontVariantNumeric: "tabular-nums",
          color: "var(--text-secondary)",
          whiteSpace: "nowrap",
        }}
      >
        {format(draft ?? value)}
      </output>
      {input}
    </span>
  );
}
