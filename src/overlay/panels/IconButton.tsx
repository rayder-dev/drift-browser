import { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode } from "react";

export function IconButton({
  title,
  onClick,
  children,
  style,
  disabled,
}: {
  title: string;
  onClick: (e: ReactMouseEvent<HTMLButtonElement>) => void;
  children?: ReactNode;
  style?: CSSProperties;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (disabled) return;
        onClick(e);
      }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: "none",
        border: "none",
        padding: 2,
        borderRadius: 4,
        cursor: disabled ? "default" : "pointer",
        color: "inherit",
        opacity: disabled ? 0.25 : 0.65,
        flexShrink: 0,
        ...style,
      }}
    >
      {children}
    </button>
  );
}
