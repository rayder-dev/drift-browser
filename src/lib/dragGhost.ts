let last = { x: -100, y: -100 };

if (typeof window !== "undefined") {
  window.addEventListener(
    "pointermove",
    (e) => {
      last = { x: e.clientX, y: e.clientY };
    },
    { capture: true, passive: true },
  );
}

export function lastPointer(): { x: number; y: number } {
  return last;
}

export function showDragGhost(label: string): () => void {
  const el = document.createElement("div");
  el.textContent = label;
  Object.assign(el.style, {
    position: "fixed",
    left: "0",
    top: "0",
    zIndex: "2147483000",
    maxWidth: "240px",
    padding: "4px 10px",
    borderRadius: "8px",
    background: "var(--bg-panel)",
    border: "1px solid var(--accent)",
    color: "var(--text-primary)",
    fontSize: "12px",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    pointerEvents: "none",
    willChange: "transform",
  });
  const place = (x: number, y: number) => {
    el.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
  };
  place(last.x, last.y);
  const move = (e: PointerEvent) => place(e.clientX, e.clientY);
  window.addEventListener("pointerrawupdate", move as EventListener, { capture: true, passive: true });
  window.addEventListener("pointermove", move, { capture: true, passive: true });
  document.body.appendChild(el);
  return () => {
    window.removeEventListener("pointerrawupdate", move as EventListener, true);
    window.removeEventListener("pointermove", move, true);
    el.remove();
  };
}
