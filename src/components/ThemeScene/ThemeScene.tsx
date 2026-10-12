import { useEffect, useState } from "react";
import { getThemeScene } from "../../lib/tauriApi";
import { onThemesChanged } from "../../lib/themePacks";

/** Scenes already fetched, by theme id. A scene is a few hundred kilobytes of
 * text turned into a `data:` URL; a New Tab page opens often. Dropped when the
 * installed themes change, since a theme can be installed over itself. */
const cache = new Map<string, string>();

function currentSceneId(): string | null {
  return document.documentElement.dataset.scene ?? null;
}

/** The id of the theme whose scene is in use in this document, or `null`.
 * `useTheme` marks `<html data-scene>`; this follows that attribute. */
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

/**
 * The picture a theme draws behind the New Tab page, if the colours in use are
 * one theme's (`useTheme` marks `<html data-scene>`; this only watches it, so
 * it needs no copy of the theme state and follows a change at once).
 *
 * Drawn as an `<img>` on purpose: an SVG shown that way can animate but cannot
 * run script, load anything or be reached by the page's own code -- which is
 * the whole reason a downloaded theme may be shown at all.
 *
 * Positioned inline rather than by a class, because the page lifts everything
 * else it holds above the wallpaper layer with a selector no class of ours
 * could outrank.
 */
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
