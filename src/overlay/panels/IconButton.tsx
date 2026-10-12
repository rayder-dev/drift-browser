import { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode } from "react";

/** Small icon-only action button used by the list rows in the profiles
 * panel (rename / delete / duplicate / switch).
 *
 * These were `<span role="button">` with an `onClick` and nothing else: not
 * focusable, not activatable by Enter or Space, and announced by screen
 * readers as a button that could never actually be pressed — while also
 * being nested inside the row's own `<button>`, which is invalid HTML and
 * left the nesting up to the browser to untangle. A real `<button>` in a
 * flat row gets keyboard support, focus and correct semantics for free,
 * with no bespoke key handling to keep in sync.
 *
 * `title` doubles as the accessible name, so every instance is labelled.
 */
export function IconButton({
  title,
  onClick,
  children,
  style,
  disabled,
}: {
  title: string;
  onClick: (e: ReactMouseEvent<HTMLButtonElement>) => void;
  /** Optional: a colour swatch carries its meaning entirely in its
   * background, so `title`/`aria-label` is the only content it needs. */
  children?: ReactNode;
  style?: CSSProperties;
  /** Shown, but refusing.
   *
   * Preferred over dropping the button from the row: when one row has three
   * actions and the next has two, the remaining icons shift sideways and the
   * rows stop looking like a list of the same thing. A dimmed button keeps
   * the column straight and — through `title` — says why it won't work,
   * which a missing button never can. */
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
