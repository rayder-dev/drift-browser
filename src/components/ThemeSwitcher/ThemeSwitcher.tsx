import { useEffect } from "react";
import { useTheme } from "../../hooks/useTheme";
import { setPageTheme, PagePalette } from "../../lib/ipcApi";

function resolvedPalette(): PagePalette {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const read = (token: string) => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color;
  };
  const palette = {
    bgApp: read("--bg-app"),
    bgPanel: read("--bg-panel"),
    text: read("--text-primary"),
    textSecondary: read("--text-secondary"),
    border: read("--border"),
    accent: read("--accent"),
    onAccent: read("--on-accent"),
  };
  probe.remove();
  return palette;
}

export function ThemeSwitcher() {
  const { selection, customColors } = useTheme();
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      void setPageTheme(resolvedPalette()).catch(() => {});
    });
    return () => cancelAnimationFrame(frame);
  }, [selection, customColors]);
  return null;
}
