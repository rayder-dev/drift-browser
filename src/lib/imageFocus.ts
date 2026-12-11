export interface Focus {
  x: number;
  y: number;
}

export const CENTRE: Focus = { x: 50, y: 50 };

export interface Size {
  width: number;
  height: number;
}

export function overflow(frame: Size, natural: Size): Size {
  if (!natural.width || !natural.height || !frame.width || !frame.height) {
    return { width: 0, height: 0 };
  }
  const scale = Math.max(frame.width / natural.width, frame.height / natural.height);
  return {
    width: Math.max(0, natural.width * scale - frame.width),
    height: Math.max(0, natural.height * scale - frame.height),
  };
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(100, Math.max(0, value));
}

export function focusAfterDrag(
  from: Focus,
  dx: number,
  dy: number,
  frame: Size,
  natural: Size,
): Focus {
  const room = overflow(frame, natural);
  return {
    x: room.width > 0 ? clamp(from.x - (dx / room.width) * 100) : from.x,
    y: room.height > 0 ? clamp(from.y - (dy / room.height) * 100) : from.y,
  };
}

export function focusAfterNudge(from: Focus, dx: number, dy: number): Focus {
  return { x: clamp(from.x + dx), y: clamp(from.y + dy) };
}

export function focusToCss(focus: Focus): string {
  return `${focus.x}% ${focus.y}%`;
}
