import { useState } from "react";

export function useResetOnChange(subject: unknown, reset: () => void) {
  const [previous, setPrevious] = useState(subject);
  if (!Object.is(previous, subject)) {
    setPrevious(subject);
    reset();
  }
}
