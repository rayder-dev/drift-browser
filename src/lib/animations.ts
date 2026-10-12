import { useEffect, useState } from "react";
import type { Transition, Variants } from "framer-motion";

// Central home for every Framer Motion timing/easing value used across the
// app, so tab/sidebar/palette/toolbar animations stay visually consistent
// instead of each component picking its own numbers. Mirrors the CSS motion
// tokens in styles/theme.css (--duration-base/--ease-out) where the two
// systems overlap.

export const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1];

export const DURATION = {
  fast: 0.09,
  base: 0.14,
  slow: 0.2,
} as const;

export const SPRING = {
  // Snappy, low-overshoot — tab drag lift/settle, toolbar icon hover.
  snappy: { type: "spring", stiffness: 500, damping: 35, mass: 0.6 } satisfies Transition,
  // Softer, slightly more travel — sidebar slide, command palette scale-in.
  soft: { type: "spring", stiffness: 340, damping: 30, mass: 0.8 } satisfies Transition,
} as const;

export const TWEEN = {
  fast: { duration: DURATION.fast, ease: EASE_OUT } satisfies Transition,
  base: { duration: DURATION.base, ease: EASE_OUT } satisfies Transition,
  slow: { duration: DURATION.slow, ease: EASE_OUT } satisfies Transition,
} as const;

// Tab open/close/switch (HorizontalTabBar, VerticalTabList, TabCard).
export const tabVariants: Variants = {
  initial: { opacity: 0, scale: 0.9 },
  animate: { opacity: 1, scale: 1, transition: TWEEN.base },
  exit: { opacity: 0, scale: 0.9, transition: TWEEN.fast },
};

// Command palette results list stagger (CommandPalette).
export const paletteListVariants: Variants = {
  animate: { transition: { staggerChildren: 0.025 } },
};

export const paletteItemVariants: Variants = {
  initial: { opacity: 0, y: -4 },
  animate: { opacity: 1, y: 0, transition: TWEEN.fast },
};

/** Detects the OS-level "prefers-reduced-motion: reduce" setting and keeps
 * it in sync with live changes, so animated components can shrink/disable
 * motion for users who've asked for it — same intent as theme.css's
 * @media block, but readable from JS for Framer Motion transitions. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false,
  );

  useEffect(() => {
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

/** Scales a transition down to near-instant when reduced motion is on,
 * instead of every call site branching on usePrefersReducedMotion itself. */
export function withReducedMotion<T extends Transition>(transition: T, reduced: boolean): T {
  if (!reduced) return transition;
  // A tween, whatever it was before: a spring with `stiffness`/`damping` set
  // ignores `duration`, so the springs (tab reordering, the sidebar, the
  // palette) went on bouncing for anyone who had asked for less motion.
  return { type: "tween", duration: 0.001, delay: 0 } as T;
}
