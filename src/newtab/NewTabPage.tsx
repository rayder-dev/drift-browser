import {
  FormEvent,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { emitTo } from "@tauri-apps/api/event";
import { listen } from "../lib/events";
import { Check, Image as ImageIcon, Move, Plus, Search, X } from "lucide-react";
import { IncognitoMask } from "./IncognitoMask";
import { useTheme } from "../hooks/useTheme";
import {
  addNewTabShortcut,
  clearNewTabWallpaper,
  expectHttpFallback,
  getSettings,
  getNewTabShortcuts,
  getNewTabWallpaper,
  CustomEngine,
  removeNewTabShortcut,
  restoreNewTabWallpaper,
  setNewTabWallpaper,
  setNewTabWallpaperPosition,
  Settings,
  ShortcutSite,
  StoredImage,
} from "../lib/tauriApi";
import { Focus, focusAfterDrag, focusAfterNudge, focusToCss, Size } from "../lib/imageFocus";
import { Favicon } from "../components/TabCard/Favicon";
import { resolveInput } from "../lib/urlInput";
import { activeSearchEngineId } from "../lib/searchEngine";
import driftLogo from "../assets/drift-logo.png";
import { ThemeScene, useSceneId } from "../components/ThemeScene/ThemeScene";
import styles from "./NewTabPage.module.css";
import { t } from "../i18n";
import { windowLabel } from "../lib/windowLabel";

const SHORTCUT_LIMIT = 6;

function hostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// A shortcut only has to be a URL, not a search query — no "type a plain
// word, get a search engine hit" fallback the way the search pill has.
// Missing scheme is the one thing worth being lenient about, since typing
// "example.com" is the natural way to enter one.
function normalizeShortcutUrl(input: string): string {
  const trimmed = input.trim();
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
}

// Set by create_tab (src-tauri/src/commands/tabs.rs) when this page is
// loaded into an incognito tab — this document has no other way to know.
const isIncognito = new URLSearchParams(window.location.search).get("incognito") === "1";

export function NewTabPage() {
  // Applies data-theme to this page's own <html> and keeps it in sync with
  // the chrome window's selection (shared via localStorage) and, if "auto",
  // the wall clock.
  useTheme();

  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  // Shortcuts are the actual most-visited sites from browsing history, plus
  // anything manually pinned/removed (see commands/newtab.rs) — there's
  // nothing to show until history exists. Incognito tabs never show them at
  // all — that'd defeat the point of not tracking history.
  const [shortcuts, setShortcuts] = useState<ShortcutSite[]>([]);
  // The user's own picture behind all of this, as a data URL — see
  // src-tauri/src/images.rs for why it travels that way rather than as a
  // path this page could load directly.
  const [wallpaper, setWallpaper] = useState<StoredImage | null>(null);
  // Whether the first answer about the wallpaper has arrived and, if there is
  // one, been decoded — the page is not what it means to look like before.
  const [wallpaperSettled, setWallpaperSettled] = useState(false);
  useEffect(() => {
    const load = () =>
      void getNewTabWallpaper()
        .then(async (picked) => {
          // Decoded before it is used, so it is drawn in the same frame the
          // page switches to it rather than a few frames after.
          if (picked && !isIncognito) {
            const image = new Image();
            image.src = picked.url;
            await image.decode().catch(() => undefined);
          }
          setWallpaper(picked);
        })
        .finally(() => setWallpaperSettled(true));
    load();
    // A window usually has more than one New Tab page open, and they all show
    // the same picture: without this, one of them would keep the framing the
    // user just moved away from until it was reloaded.
    const unlisten = listen("newtab-wallpaper-changed", load);
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  // The browser holds the previous tab on screen until this page says it is
  // ready (`data-drift-ready`, see `page_is_ready` in commands/tabs.rs). The
  // wallpaper arrives over IPC after the page is up, and showing the page
  // before it had flashed the bare theme colour between the old page and
  // the picture. Two frames, so the picture has actually been painted.
  useEffect(() => {
    if (!wallpaperSettled) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document.documentElement.dataset.driftReady = "1";
      }),
    );
  }, [wallpaperSettled]);

  // --- Choosing what the picture shows ---------------------------------
  //
  // A photograph is almost never the shape of a window, so most of one is
  // cropped away. The browser used to keep the middle and give no way to say
  // otherwise, which puts the horizon in the wrong place on a landscape and
  // cuts the head off anyone standing to one side.
  //
  // Repositioning happens on the page itself rather than in a dialog with a
  // thumbnail in it: the frame that matters is this window at this size, and
  // dragging the real thing at full size is both the most accurate way to
  // choose and the only one that needs no explaining.
  const [adjusting, setAdjusting] = useState(false);
  const [focus, setFocus] = useState<Focus>({ x: 50, y: 50 });
  // The picture's own dimensions, needed to make a drag move it by exactly
  // the distance the pointer travelled. Read from the loaded data URL, and
  // remembered *with* that URL: a measurement belonging to the picture before
  // last would scale the drag by the wrong amount, which feels like the
  // pointer slipping.
  const [measured, setMeasured] = useState<Size & { url: string }>({
    url: "",
    width: 0,
    height: 0,
  });
  const dragRef = useRef<{ x: number; y: number; from: Focus } | null>(null);
  const adjustRef = useRef<HTMLButtonElement>(null);
  // Whether this positioning session began with a picture being chosen, which
  // is what makes Cancel mean "not this picture" rather than only "not this
  // framing" — see `stopAdjusting`.
  const justPickedRef = useRef(false);

  useEffect(() => {
    if (!wallpaper) return;
    const image = new Image();
    image.onload = () =>
      setMeasured({
        url: wallpaper.url,
        width: image.naturalWidth,
        height: image.naturalHeight,
      });
    image.src = wallpaper.url;
  }, [wallpaper]);

  // Zero until this picture has been measured, which `focusAfterDrag` reads
  // as "nothing to move yet" rather than dividing by it.
  const natural: Size =
    wallpaper && measured.url === wallpaper.url ? measured : { width: 0, height: 0 };

  const frame = () => ({ width: window.innerWidth, height: window.innerHeight });

  function startAdjusting() {
    if (!wallpaper) return;
    justPickedRef.current = false;
    setFocus({ x: wallpaper.x, y: wallpaper.y });
    setAdjusting(true);
  }

  // Applied to the page as it is dragged and only written down on Save, so
  // "Cancel" is a real way out rather than a second drag back to roughly
  // where it was.
  //
  // When the picture itself was chosen a moment ago, Cancel undoes that too:
  // positioning opens straight after picking, so this is the only chance to
  // change one's mind about the photograph, and keeping it while throwing
  // away the drag was the opposite of what the button says.
  const stopAdjusting = useCallback((save: boolean) => {
    setAdjusting(false);
    dragRef.current = null;
    const picked = justPickedRef.current;
    justPickedRef.current = false;
    if (!save) {
      if (picked) void restoreNewTabWallpaper().then(() => getNewTabWallpaper().then(setWallpaper));
      return;
    }
    setFocus((chosen) => {
      void setNewTabWallpaperPosition(chosen.x, chosen.y)
        .then(() => setWallpaper((current) => (current ? { ...current, ...chosen } : current)))
        // The backend refuses to position a picture that is no longer there
        // — the wallpaper can be removed from another New Tab page while
        // this one sits in positioning mode. Re-reading is what makes this
        // page agree with that, rather than keeping a picture on screen that
        // was deleted and reporting nothing.
        .catch(() => void getNewTabWallpaper().then(setWallpaper));
      return chosen;
    });
  }, []);

  useEffect(() => {
    if (!adjusting) return;
    // Focus follows the mode, so the arrow keys below work without the user
    // having to know there is something to click on first.
    adjustRef.current?.focus();
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") stopAdjusting(false);
      else if (e.key === "Enter") stopAdjusting(true);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [adjusting, stopAdjusting]);

  function onAdjustPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    dragRef.current = { x: e.clientX, y: e.clientY, from: focus };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onAdjustPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    setFocus(
      focusAfterDrag(drag.from, e.clientX - drag.x, e.clientY - drag.y, frame(), natural),
    );
  }

  function onAdjustKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    // Held Shift for a coarse sweep, plain for a nudge: a 12-megapixel
    // photograph takes a long time to cross two percent at a time.
    const step = e.shiftKey ? 10 : 2;
    const by: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = by[e.key];
    if (!delta) return;
    e.preventDefault();
    setFocus((current) => focusAfterNudge(current, delta[0], delta[1]));
  }
  const [searchEngine, setSearchEngine] = useState<{
    id: string;
    customUrl: string;
    engines: CustomEngine[];
  }>({ id: "google", customUrl: "", engines: [] });
  const [addingShortcut, setAddingShortcut] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  function refreshShortcuts() {
    if (isIncognito) return;
    void getNewTabShortcuts(SHORTCUT_LIMIT).then(setShortcuts);
  }

  useEffect(refreshShortcuts, []);

  // Also re-read on change, not just on mount: this page is its own webview
  // and settings are edited in a different one, so an already-open New Tab
  // page used to keep searching with the previous engine until it was
  // reloaded.
  useEffect(() => {
    function apply(s: Settings) {
      const id = activeSearchEngineId(s, isIncognito);
      setSearchEngine({ id, customUrl: s.customSearchUrl, engines: s.customEngines });
    }
    void getSettings().then(apply);
    const unlisten = listen<Settings>("settings-changed", (e) => apply(e.payload));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  // A page cannot navigate itself onto one of the browser's own pages — the
  // tab's navigation guard refuses it, so typing `browser://history` here,
  // or a shortcut tile pointing at one, silently did nothing. Those go
  // through the browser, which knows how to open them.
  function go(url: string) {
    if (/^browser:\/\//i.test(url)) {
      void emitTo(windowLabel(), "open-new-tab", { url });
      return;
    }
    window.location.href = url;
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // Not while an input method is composing: that Enter commits the word.
    if (e.key === "Enter" && query.trim() && !e.nativeEvent.isComposing) {
      // One of the browser's own pages, typed out: `resolveInput` treats the
      // scheme as unnavigable and searched the web for it.
      if (/^browser:\/\/\S+$/i.test(query.trim())) {
        go(query.trim().toLowerCase());
        return;
      }
      const { url, httpFallback } = resolveInput(
        query,
        searchEngine.id,
        searchEngine.customUrl,
        searchEngine.engines,
      );
      // Registered before navigating, and a failure to register only costs
      // the fallback — never the navigation itself.
      const ready = httpFallback ? expectHttpFallback(url).catch(() => {}) : Promise.resolve();
      void ready.then(() => go(url));
    }
  }

  function removeShortcut(e: ReactMouseEvent, url: string) {
    e.stopPropagation();
    e.preventDefault();
    // Optimistic: the backend call can't fail in a way the user needs to
    // see, and waiting for the round trip before updating the grid would
    // make the removal feel laggy for no benefit.
    setShortcuts((prev) => prev.filter((s) => s.url !== url));
    void removeNewTabShortcut(url);
  }

  async function submitAddShortcut(e: FormEvent) {
    e.preventDefault();
    if (!newUrl.trim()) return;
    const url = normalizeShortcutUrl(newUrl);
    const label = newLabel.trim() || hostLabel(url);
    try {
      await addNewTabShortcut(url, label);
    } catch (err) {
      setAddError(typeof err === "string" ? err : t("Couldn't add that shortcut"));
      return;
    }
    setNewUrl("");
    setNewLabel("");
    setAddError(null);
    setAddingShortcut(false);
    refreshShortcuts();
  }

  // Both the picture and the treatment the text over it needs hang off this
  // one condition, so they cannot disagree.
  // A theme with a scene is what the person asked for last, so while one is in
  // use its picture replaces their wallpaper; the wallpaper itself is kept and
  // returns when the theme goes.
  const sceneId = useSceneId();
  const showWallpaper = wallpaper !== null && !isIncognito && !sceneId;

  return (
    <div className={styles.page} data-wallpaper={showWallpaper || undefined} data-scene={sceneId ?? undefined}>
      {/* Drawn as its own layer rather than as the page's background-image so
          it can be moved and measured independently of the content over it.
          Shown as the user gave it to us — no veil in between, and no halo
          on the text sitting over it either. Incognito never shows a
          picture at all — that window deliberately looks like nothing in
          particular. */}
      {showWallpaper && (
        <div
          className={styles.wallpaper}
          style={{
            backgroundImage: `url(${wallpaper.url})`,
            backgroundPosition: focusToCss(adjusting ? focus : wallpaper),
          }}
        />
      )}

      {/* An installed theme's picture, under everything else; a private window
          shows nothing of the kind (see ThemeScene). */}
      {!isIncognito && <ThemeScene />}

      {/* The whole window becomes the handle. Nothing smaller would do: the
          thing being positioned *is* the window, and dragging a proxy of it
          in a corner would mean guessing at the result. */}
      {adjusting && wallpaper && (
        <button
          type="button"
          ref={adjustRef}
          className={styles.wallpaperAdjust}
          aria-label={t("Drag the background to choose which part of it shows. Arrow keys move it, Enter keeps it, Escape puts it back.")}
          onPointerDown={onAdjustPointerDown}
          onPointerMove={onAdjustPointerMove}
          onPointerUp={() => (dragRef.current = null)}
          onPointerCancel={() => (dragRef.current = null)}
          onKeyDown={onAdjustKeyDown}
        />
      )}

      {/* Kept out of the way until the pointer is in the corner: this is a
          page people look at all day, and a settings button parked on it
          would be the most-seen and least-used control in the browser. */}
      {!isIncognito && !sceneId && (
        <div className={styles.wallpaperControls}>
          {adjusting ? (
            <>
              {/* Said, not left to be discovered: the page looks the same as
                  ever except that the picture moves, and nothing else would
                  tell someone that dragging is now what a click does. */}
              <span className={styles.wallpaperHint}>
                <Move size={13} strokeWidth={2.25} />
                {t("Drag the picture – or use the arrow keys")}
              </span>
              <button
                type="button"
                className={styles.wallpaperButton}
                onClick={() => stopAdjusting(true)}
              >
                <Check size={13} strokeWidth={2.5} />
                {t("Done")}
              </button>
              <button
                type="button"
                className={styles.wallpaperButton}
                onClick={() => stopAdjusting(false)}
              >
                {t("Cancel")}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={styles.wallpaperButton}
                onClick={() => {
                  void setNewTabWallpaper().then((chosen) => {
                    if (!chosen) return;
                    // Straight into positioning: the moment someone has just
                    // seen their photograph land in the window is exactly
                    // when they know whether it is showing the right part of
                    // itself.
                    void getNewTabWallpaper().then((picked) => {
                      setWallpaper(picked);
                      if (picked) {
                        justPickedRef.current = true;
                        setFocus({ x: picked.x, y: picked.y });
                        setAdjusting(true);
                      }
                    });
                  });
                }}
              >
                <ImageIcon size={13} strokeWidth={2.25} />
                {wallpaper ? t("Change background") : t("Add background")}
              </button>
              {wallpaper && (
                <button type="button" className={styles.wallpaperButton} onClick={startAdjusting}>
                  <Move size={13} strokeWidth={2.25} />
                  {t("Reposition")}
                </button>
              )}
              {wallpaper && (
                <button
                  type="button"
                  className={styles.wallpaperButton}
                  onClick={() => {
                    void clearNewTabWallpaper().then(() => setWallpaper(null));
                  }}
                >
                  {t("Remove")}
                </button>
              )}
            </>
          )}
        </div>
      )}

      <div className={styles.wordmark}>
        {isIncognito ? (
          <IncognitoMask size={30} />
        ) : (
          <img src={driftLogo} alt="" className={styles.logoMark} />
        )}
        <div className={styles.wordmarkText}>{isIncognito ? t("Incognito") : t("Drift")}</div>
      </div>

      <div className={focused ? `${styles.searchPill} ${styles.searchPillFocused}` : styles.searchPill}>
        <Search size={15} strokeWidth={2.25} className={styles.searchIcon} />
        <input
          className={styles.searchInput}
          type="text"
          spellCheck={false}
          placeholder={t("Search or type a URL")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
      </div>

      {!isIncognito && (
        <div className={styles.shortcutGrid}>
          {shortcuts.map((site) => (
            // A `div[role=button]`, not a real `<button>` — the remove
            // control below is a real, separately-focusable `<button>`, and
            // a `<button>` cannot validly contain another interactive
            // element (same reasoning as TabCard's tab row, which uses
            // `div[role=tab]` for exactly this reason).
            <div
              key={site.url}
              className={styles.shortcutTile}
              role="button"
              tabIndex={0}
              onClick={() => go(site.url)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                go(site.url);
              }}
              title={site.label}
            >
              <span className={styles.shortcutIcon}>
                <Favicon url={site.url} size={22} />
                <button
                  className={styles.shortcutRemove}
                  title={t("Remove")}
                  aria-label={t("Remove {0}", { 0: site.label })}
                  onClick={(e) => removeShortcut(e, site.url)}
                >
                  <X size={9} strokeWidth={3} />
                </button>
              </span>
              <span className={styles.shortcutLabel}>{site.label || hostLabel(site.url)}</span>
            </div>
          ))}

          {addingShortcut ? (
            <form className={styles.shortcutAddForm} onSubmit={submitAddShortcut}>
              <input
                className={styles.shortcutAddInput}
                type="text"
                autoFocus
                placeholder="URL"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setAddingShortcut(false);
                }}
              />
              <input
                className={styles.shortcutAddInput}
                type="text"
                placeholder={t("Name (optional)")}
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setAddingShortcut(false);
                }}
              />
              {addError && <span className={styles.shortcutAddError}>{addError}</span>}
              <div className={styles.shortcutAddActions}>
                <button type="submit" className={styles.shortcutAddSubmit}>
                  {t("Add")}
                </button>
                <button type="button" className={styles.shortcutAddCancel} onClick={() => setAddingShortcut(false)}>
                  {t("Cancel")}
                </button>
              </div>
            </form>
          ) : (
            <button
              className={`${styles.shortcutTile} ${styles.shortcutAdd}`}
              onClick={() => setAddingShortcut(true)}
              title={t("Add shortcut")}
            >
              <span className={`${styles.shortcutIcon} ${styles.shortcutIconAdd}`}>
                <Plus size={16} strokeWidth={2.25} />
              </span>
              <span className={styles.shortcutLabel}>{t("Add")}</span>
            </button>
          )}
        </div>
      )}

      <div className={styles.tagline}>
        {isIncognito
          ? t("Pages you view here won't be saved to your history.")
          : t("Drift Browser – a quiet interface that stays out of your way")}
      </div>
    </div>
  );
}
