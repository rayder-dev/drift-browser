import { InputHTMLAttributes, useState } from "react";

type SliderProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: number;
  onCommit: (value: number) => void;
  format?: (value: number) => string;
};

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
