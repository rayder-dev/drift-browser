/**
 * Dragging a picture around inside a frame that crops it.
 *
 * Both places the browser shows a picture of the user's — the New Tab
 * wallpaper and a profile avatar — draw it "cover": scaled until it fills a
 * frame of some other shape, with whatever hangs over the edges cropped
 * away. Which part is cropped is a percentage pair (see `StoredImage`), and
 * this is the arithmetic that turns "the pointer moved 40 pixels left" into
 * the change to those percentages.
 *
 * It is worth doing exactly rather than approximately. A drag that moves the
 * picture by some fraction of the pointer's travel feels broken in a way
 * people cannot name — they simply keep overshooting. Done properly, the
 * pixel under the pointer stays under the pointer, which needs the picture's
 * real size, the frame's real size, and no guessing.
 */

/** Where a picture is framed, in percent along each axis. */
export interface Focus {
  x: number;
  y: number;
}

export const CENTRE: Focus = { x: 50, y: 50 };

export interface Size {
  width: number;
  height: number;
}

/**
 * How much of the picture hangs outside the frame, in pixels, once it has
 * been scaled to cover it.
 *
 * Zero on an axis means the picture fits that axis exactly — a landscape in
 * a landscape window is often within a pixel of it — and there is nothing to
 * drag along it. Callers use that to say so rather than letting the user
 * push at a picture that cannot move.
 */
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

/**
 * The focus after dragging the picture by `dx`/`dy` pixels.
 *
 * The sign is the part worth stating: dragging the picture to the *right*
 * brings its left edge into view, and the left edge is a *smaller*
 * percentage. So the percentage moves against the pointer, which is what
 * makes it feel like moving the photograph rather than moving a window over
 * it.
 */
export function focusAfterDrag(
  from: Focus,
  dx: number,
  dy: number,
  frame: Size,
  natural: Size,
): Focus {
  const room = overflow(frame, natural);
  return {
    // An axis with no overflow is fully visible: there is nothing to reveal,
    // and dividing by that zero would send the focus to NaN.
    x: room.width > 0 ? clamp(from.x - (dx / room.width) * 100) : from.x,
    y: room.height > 0 ? clamp(from.y - (dy / room.height) * 100) : from.y,
  };
}

/**
 * The focus after a nudge from the arrow keys, in percentage points.
 *
 * Keyboard steps are in percent rather than pixels on purpose: a step of "so
 * many pixels of the original" would move a 6000-pixel-wide photograph
 * imperceptibly and a small one across the whole frame.
 */
export function focusAfterNudge(from: Focus, dx: number, dy: number): Focus {
  return { x: clamp(from.x + dx), y: clamp(from.y + dy) };
}

/** As CSS wants it, for `background-position` or `object-position`. */
export function focusToCss(focus: Focus): string {
  return `${focus.x}% ${focus.y}%`;
}
