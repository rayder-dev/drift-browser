import { useEffect, useState } from "react";
import { getThemeScene } from "../../lib/ipcApi";
import { onThemesChanged } from "../../lib/themePacks";

const cache = new Map<string, string>();

function currentSceneId(): string | null {
  return document.documentElement.dataset.scene ?? null;
}

export function useSceneId(): string | null {
  const [id, setId] = useState<string | null>(currentSceneId);
  useEffect(() => {
    const observer = new MutationObserver(() => setId(currentSceneId()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-scene"] });
    setId(currentSceneId());
    return () => observer.disconnect();
  }, []);
  return id;
}

export function ThemeScene() {
  const id = useSceneId();
  const [version, setVersion] = useState(0);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(
    () =>
      onThemesChanged(() => {
        cache.clear();
        setVersion((v) => v + 1);
      }),
    [],
  );

  useEffect(() => {
    if (!id) {
      setUrl(null);
      return;
    }
    const hit = cache.get(id);
    if (hit) {
      setUrl(hit);
      return;
    }
    let cancelled = false;
    getThemeScene(id)
      .then((scene) => {
        if (scene) cache.set(id, scene);
        if (!cancelled) setUrl(scene);
      })
      .catch(() => {
        if (!cancelled) setUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [id, version]);

  if (!url) return null;
  return (
    <img
      src={url}
      alt=""
      aria-hidden="true"
      draggable={false}
      style={{
        position: "fixed",
        inset: 0,
        width: "100%",
        height: "100%",
        objectFit: "cover",
        zIndex: 0,
        pointerEvents: "none",
        userSelect: "none",
      }}
    />
  );
}
