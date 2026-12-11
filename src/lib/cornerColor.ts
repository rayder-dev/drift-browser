import { useEffect } from "react";
import { setCornerColor } from "./ipcApi";

function windowColor(): string | null {
  const probe = document.createElement("span");
  probe.style.display = "none";
  probe.style.color = "var(--bg-app)";
  document.documentElement.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  if (!document.documentElement.getAttribute("data-theme")) return null;
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.canvas.width = 1;
  ctx.canvas.height = 1;
  ctx.fillStyle = resolved;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  if (a !== 255) return null;
  return `rgb(${r}, ${g}, ${b})`;
}

export function useCornerColor(): void {
  useEffect(() => {
    let frame = 0;
    let last = "";
    const send = () => {
      frame = 0;
      const color = windowColor();
      if (color === null || color === last) return;
      last = color;
      void setCornerColor(color).catch(() => {});
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(send);
    };
    schedule();
    const late = [window.setTimeout(schedule, 500), window.setTimeout(schedule, 2500)];
    const observer = new MutationObserver(send);
    observer.observe(document.documentElement, { attributes: true });
    observer.observe(document.body, { attributes: true });
    return () => {
      observer.disconnect();
      late.forEach((id) => window.clearTimeout(id));
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, []);
}
