import { FullPageCapture } from "./ipcApi";

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("failed to decode screenshot tile"));
    img.src = dataUrl;
  });
}

export async function stitchFullPageCapture(capture: FullPageCapture): Promise<string> {
  const { tiles, devicePixelRatio } = capture;
  if (tiles.length === 0) {
    throw new Error("no tiles to stitch");
  }
  if (tiles.length === 1) {
    return tiles[0].dataUrl;
  }

  const tops = tiles.map((tile) => Math.round(tile.y * devicePixelRatio));
  const first = await loadImage(tiles[0].dataUrl);

  const canvas = document.createElement("canvas");
  canvas.width = first.width;
  canvas.height = tops[tops.length - 1] + first.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("could not get a 2D canvas context to stitch tiles");
  }

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.drawImage(first, 0, tops[0]);
  for (let i = 1; i < tiles.length; i++) {
    ctx.drawImage(await loadImage(tiles[i].dataUrl), 0, tops[i]);
  }

  return canvas.toDataURL("image/png");
}
