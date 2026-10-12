import { FullPageCapture } from "./tauriApi";

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("failed to decode screenshot tile"));
    img.src = dataUrl;
  });
}

/**
 * Composites a `FullPageCapture`'s per-scroll-position tiles into one PNG
 * data URL, using an offscreen `<canvas>` — see `screenshot.rs`'s
 * `CaptureTile` doc comment for why this lives on the frontend instead of
 * decoding/re-encoding PNGs in Rust. Each tile already carries the CSS-pixel
 * scroll offset it was captured at (already clamped to a reachable scroll
 * position by the backend), scaled here by `devicePixelRatio` since the
 * captured bitmaps are physical pixels but `y` is a CSS-pixel offset.
 */
export async function stitchFullPageCapture(capture: FullPageCapture): Promise<string> {
  const { tiles, devicePixelRatio } = capture;
  if (tiles.length === 0) {
    throw new Error("no tiles to stitch");
  }
  if (tiles.length === 1) {
    // Nothing to composite — skip the canvas round trip entirely.
    return tiles[0].dataUrl;
  }

  const tops = tiles.map((tile) => Math.round(tile.y * devicePixelRatio));
  // Only the first tile is decoded up front: every tile is a capture of the
  // same viewport, so one of them is enough to learn the size of all of
  // them. The rest are decoded as they are drawn — a full-page capture can
  // run to `MAX_TILES` (40) screen-sized bitmaps, which is a lot of memory
  // to hold decoded at once for the sake of measuring them.
  const first = await loadImage(tiles[0].dataUrl);

  const canvas = document.createElement("canvas");
  // The width of a tile, not `pageWidth`.
  //
  // A tile is a capture of the viewport, so it is exactly as wide as the
  // window — while `pageWidth` is the document's `scrollWidth`, which counts
  // horizontal overflow: a table wider than the window, a code block with
  // long lines. Sizing the canvas to that left everything the capture
  // actually holds squeezed against the left edge with a transparent band
  // filling the rest, and the further an element stuck out, the emptier the
  // picture got. The honest size is the one that was photographed.
  canvas.width = first.width;
  // Likewise the real bottom of the last tile rather than `pageHeight`,
  // which can round to a hair more and leave a transparent line.
  canvas.height = tops[tops.length - 1] + first.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("could not get a 2D canvas context to stitch tiles");
  }

  // Any pixel the tiles do not cover — a rounding seam between two of them —
  // is a hole in a PNG, which reads as whatever is behind the image wherever
  // it is later opened. Filled so it is at least a colour.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.drawImage(first, 0, tops[0]);
  for (let i = 1; i < tiles.length; i++) {
    ctx.drawImage(await loadImage(tiles[i].dataUrl), 0, tops[i]);
  }

  return canvas.toDataURL("image/png");
}
