import { bridge, invoke } from "@ipc/core";
import { listen } from "./events";
import { playSound, soundForKey, typingSoundsEnabled, type Sound } from "./uiSounds";

const NOT_TEXT = new Set(["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image"]);

export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || el.nodeType !== 1) return false;
  if (el.tagName === "TEXTAREA") return !(el as HTMLTextAreaElement).readOnly && !(el as HTMLTextAreaElement).disabled;
  if (el.tagName === "INPUT") {
    const input = el as HTMLInputElement;
    return !NOT_TEXT.has((input.type || "text").toLowerCase()) && !input.readOnly && !input.disabled;
  }
  return el.isContentEditable === true;
}

let installed = false;

export function installTypingSounds(): void {
  if (installed) return;
  installed = true;
  let label = "";
  try {
    label = bridge().label;
  } catch {
    return;
  }
  const inWindow = label === "main" || label.startsWith("win-");
  const inTab = label.startsWith("tab-");
  if (!inWindow && !inTab) return;

  if (inWindow) listen<{ kind: Sound }>("typing-sound", (event) => playSound(event.payload.kind)).catch(() => {});

  document.addEventListener(
    "keydown",
    (e) => {
      if (!typingSoundsEnabled()) return;
      if (e.repeat && e.key !== "Backspace" && e.key !== "Delete") return;
      if (!isTypingTarget(e.composedPath()[0] ?? e.target)) return;
      const kind = soundForKey(e);
      if (!kind) return;
      if (inWindow) playSound(kind);
      else void invoke("typing_key", { kind }).catch(() => {});
    },
    true,
  );
}
