import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ModalShell } from "./ModalShell";
import { MODAL_LAYER } from "./modalLayers";

function Dialog({ onClose = () => {} }: { onClose?: () => void }) {
  return (
    <ModalShell open onClose={onClose} label="Test dialog">
      <button>first</button>
      <button>second</button>
      <button>third</button>
    </ModalShell>
  );
}

describe("ModalShell", () => {
  it("exposes itself as a modal dialog with an accessible name", () => {
    render(<Dialog />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName("Test dialog");
  });

  it("renders nothing at all when closed", () => {
    render(
      <ModalShell open={false} onClose={() => {}} label="Test dialog">
        <button>hidden</button>
      </ModalShell>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("hidden")).not.toBeInTheDocument();
  });

  it("moves focus into the dialog on open", () => {
    render(<Dialog />);
    expect(screen.getByRole("button", { name: "first" })).toHaveFocus();
  });

  it("closes on Escape", async () => {
    const onClose = vi.fn();
    render(<Dialog onClose={onClose} />);
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes when the backdrop is clicked", async () => {
    const onClose = vi.fn();
    render(<Dialog onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Close Test dialog" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  /** The audit's finding: Tab used to walk straight out of an open dialog
   * into the chrome behind it. */
  it("wraps focus from the last control back to the first", async () => {
    render(<Dialog />);
    const third = screen.getByRole("button", { name: "third" });
    third.focus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "first" })).toHaveFocus();
  });

  it("wraps focus backwards from the first control to the last", async () => {
    render(<Dialog />);
    screen.getByRole("button", { name: "first" }).focus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole("button", { name: "third" })).toHaveFocus();
  });

  it("keeps Tab inside the dialog rather than reaching outside content", async () => {
    render(
      <>
        <button>outside</button>
        <Dialog />
      </>,
    );
    // Three forward tabs from the last control must never land outside.
    screen.getByRole("button", { name: "third" }).focus();
    for (let i = 0; i < 3; i++) await userEvent.tab();
    expect(screen.getByRole("button", { name: "outside" })).not.toHaveFocus();
  });

  /** Closing used to drop focus to <body>, losing a keyboard user's place. */
  it("returns focus to the element that opened it", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>open</button>
          <ModalShell open={open} onClose={() => setOpen(false)} label="Test dialog">
            <button>inside</button>
          </ModalShell>
        </>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "open" });
    await userEvent.click(trigger);
    expect(screen.getByRole("button", { name: "inside" })).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("focuses the panel itself when it has no focusable content", () => {
    render(
      <ModalShell open onClose={() => {}} label="Empty dialog">
        <span>just text</span>
      </ModalShell>,
    );
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  it("applies the requested stacking layer", () => {
    const { container } = render(
      <ModalShell open onClose={() => {}} label="Layered" layer={MODAL_LAYER.confirm}>
        <button>ok</button>
      </ModalShell>,
    );
    void container;
    const overlay = screen.getByRole("dialog").parentElement!;
    expect(overlay.style.zIndex).toBe(String(MODAL_LAYER.confirm));
  });

  /** Settings and Shortcuts used to share one hard-coded z-index, so which
   * sat on top was decided by render order. */
  it("gives every named modal layer a distinct order", () => {
    const values = Object.values(MODAL_LAYER);
    expect(new Set(values).size).toBe(values.length);
    expect(MODAL_LAYER.confirm).toBeGreaterThan(MODAL_LAYER.settings);
    expect(MODAL_LAYER.confirm).toBeGreaterThan(MODAL_LAYER.shortcuts);
  });
});

/**
 * `ModalShell` draws the backdrop, owns the focus trap and the stacking, and
 * deliberately leaves the *card* to whatever it is wrapping — its own panel
 * class sets nothing but position. That division works right up until a
 * dialog forgets its half, and then there is no card at all: the text and
 * buttons float in the middle of a dimmed screen, which reads as the window
 * having gone fullscreen rather than as a question being asked. The close
 * confirmation shipped like that.
 *
 * Every caller is found by reading the source rather than listed here, so a
 * dialog added later is held to the same rule instead of quietly escaping it.
 */
describe("every dialog drawn in a ModalShell", () => {
  const root = resolve("src");

  function tsxFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return tsxFiles(full);
      return entry.isFile() && entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")
        ? [full]
        : [];
    });
  }

  /** The class each caller hands to `ModalShell`, with the stylesheet it
   * comes from. */
  const cards = tsxFiles(root).flatMap((file) => {
    const source = readFileSync(file, "utf8");
    const tag = /<ModalShell[\s\S]*?>/.exec(source);
    if (!tag) return [];
    const className = /className=\{styles\.(\w+)\}/.exec(tag[0]);
    const stylesheet = /import styles from "([^"]+\.module\.css)"/.exec(source);
    if (!className || !stylesheet) return [];
    return [
      {
        name: basename(file),
        klass: className[1],
        css: resolve(dirname(file), stylesheet[1]),
      },
    ];
  });

  it("finds the dialogs to check", () => {
    expect(cards.length).toBeGreaterThan(2);
  });

  it.each(cards)("$name draws a surface of its own", ({ klass, css }) => {
    // `String.raw`, because a plain template literal quietly swallows the
    // backslashes and leaves a pattern that matches nothing — which looks
    // exactly like every dialog failing the check.
    const rule = new RegExp(String.raw`\.${klass}\s*\{([^}]*)\}`).exec(
      readFileSync(css, "utf8"),
    );
    expect(rule, `.${klass} is not in ${basename(css)}`).not.toBeNull();
    // A background is what makes it a card rather than a hole in the
    // backdrop; the border and the radius are what make it look like one.
    expect(rule![1]).toMatch(/background:/);
    expect(rule![1]).toMatch(/border-radius:/);
  });
});
