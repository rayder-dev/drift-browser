import type { Display, Point } from "electron";

export function buttonPoint(display: Display, cursor: Point, known: readonly Point[] = []): Point {
  const b = display.bounds;
  const w = display.workArea;
  const bottom = w.y + w.height < b.y + b.height;
  const top = !bottom && w.y > b.y;
  const left = !bottom && !top && w.x > b.x;
  const right = !bottom && !top && !left && w.x + w.width < b.x + b.width;
  const within = (p: Point): boolean => p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  const inWork = cursor.x >= w.x && cursor.x < w.x + w.width && cursor.y >= w.y && cursor.y < w.y + w.height;
  const onBar = within(cursor) && !inWork;

  let at: (a: number) => Point;
  let middle: number;
  let along: (p: Point) => number;
  if (left || right) {
    const x = left ? b.x + (w.x - b.x) / 2 : w.x + w.width + (b.x + b.width - w.x - w.width) / 2;
    at = (a) => ({ x, y: a });
    middle = b.y + b.height / 2;
    along = (p) => p.y;
  } else {
    const y = bottom ? w.y + w.height + (b.y + b.height - w.y - w.height) / 2 : top ? b.y + (w.y - b.y) / 2 : b.y + b.height - 4;
    at = (a) => ({ x: a, y });
    middle = b.x + b.width / 2;
    along = (p) => p.x;
  }

  const here = known.filter(within);
  const pointer = along(cursor);
  const nearest = here.length === 0 ? null : here.reduce((best, p) => (Math.abs(along(p) - pointer) < Math.abs(along(best) - pointer) ? p : best));
  if (nearest) return nearest;
  return onBar ? at(pointer) : at(middle);
}
