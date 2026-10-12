import { useState } from "react";

/**
 * Clears state when the thing on screen is replaced by a different thing.
 *
 * The browser is full of panels that follow the active tab — the console, the
 * DOM tree, the performance snapshot, the reading panel — and every one of
 * them has to forget what it was showing when the tab changes underneath it.
 * A stale DOM tree is not merely untidy: its node ids refer to a page that is
 * no longer there, so clicking one asks the new page about a node it has
 * never heard of.
 *
 * That reset used to live in an effect. It worked, and it was a frame late:
 * effects run *after* the browser has painted, so the panel drew the previous
 * tab's contents once before clearing them — a visible flicker of somebody
 * else's data on every tab switch, and the reason React's own lint rule
 * objects to setting state in an effect.
 *
 * Adjusting state during the render that noticed the change is what React
 * documents in its place ("You Might Not Need an Effect" → *Adjusting some
 * state when a prop changes*). React re-runs the component immediately, before
 * anything reaches the screen, so nothing stale is ever painted. The cost is
 * one extra render pass, which is cheaper than the paint it replaces.
 *
 * ```ts
 * useResetOnChange(activeTabId, () => {
 *   setSnapshot(null);
 *   setSelected(null);
 * });
 * ```
 *
 * `subject` is compared by identity (`Object.is`), so it wants an id or some
 * other stable value — an object rebuilt on every render would reset the
 * state on every render.
 */
export function useResetOnChange(subject: unknown, reset: () => void) {
  const [previous, setPrevious] = useState(subject);
  if (!Object.is(previous, subject)) {
    // Both before the reset and unconditionally: without this the component
    // would notice the same change again on the re-render it just caused, and
    // keep resetting for ever.
    setPrevious(subject);
    reset();
  }
}
