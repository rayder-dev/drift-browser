import { useEffect, useState } from "react";
import type { Transition, Variants } from "framer-motion";

export const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1];

export const DURATION = {
  fast: 0.09,
  base: 0.14,
  slow: 0.2,
} as const;

export const SPRING = {
  snappy: { type: "spring", stiffness: 500, damping: 35, mass: 0.6 } satisfies Transition,
  soft: { type: "spring", stiffness: 340, damping: 30, mass: 0.8 } satisfies Transition,
} as const;

export const TWEEN = {
  fast: { duration: DURATION.fast, ease: EASE_OUT } satisfies Transition,
  base: { duration: DURATION.base, ease: EASE_OUT } satisfies Transition,
  slow: { duration: DURATION.slow, ease: EASE_OUT } satisfies Transition,
} as const;

export const tabVariants: Variants = {
  initial: { opacity: 0, scale: 0.9 },
  animate: { opacity: 1, scale: 1, transition: TWEEN.base },
  exit: { opacity: 0, scale: 0.9, transition: TWEEN.fast },
};

export const paletteListVariants: Variants = {
  animate: { transition: { staggerChildren: 0.025 } },
};

export const paletteItemVariants: Variants = {
  initial: { opacity: 0, y: -4 },
  animate: { opacity: 1, y: 0, transition: TWEEN.fast },
};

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

export function withReducedMotion<T extends Transition>(transition: T, reduced: boolean): T {
  if (!reduced) return transition;
  return { type: "tween", duration: 0.001, delay: 0 } as T;
}
