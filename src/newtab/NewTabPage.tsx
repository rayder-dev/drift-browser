import {
  FormEvent,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { invoke } from "@ipc/core";
import { emitTo } from "@ipc/event";
import { listen } from "../lib/events";
import { Check, Move, Pencil, Plus, Search, X } from "lucide-react";
import { CustomizePanel } from "./CustomizePanel";
import { Collapse } from "../components/Collapse/Collapse";
import { activeGradient, backdropFilter, setPrefs, useNewTabPrefs } from "./newTabPrefs";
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
} from "../lib/ipcApi";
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

function normalizeShortcutUrl(input: string): string {
  const trimmed = input.trim();
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
}

const isIncognito = new URLSearchParams(window.location.search).get("incognito") === "1";

export function NewTabPage() {
  const theme = useTheme();

  const [editOpen, setEditOpen] = useState(false);
  const editRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!editOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setEditOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editOpen]);

  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [shortcuts, setShortcuts] = useState<ShortcutSite[]>([]);
  const [wallpaper, setWallpaper] = useState<StoredImage | null>(null);
  const [wallpaperSettled, setWallpaperSettled] = useState(false);
  useEffect(() => {
    let latest = 0;
    let gone = false;
    const load = () => {
      const mine = ++latest;
      void getNewTabWallpaper()
        .then(async (picked) => {
          if (picked && !isIncognito) {
            const image = new Image();
            image.src = picked.url;
            await image.decode().catch(() => undefined);
          }
          if (mine === latest && !gone) setWallpaper(picked);
        })
        .catch(() => undefined)
        .finally(() => {
          if (!gone) setWallpaperSettled(true);
        });
    };
    load();
    const unlisten = listen("newtab-wallpaper-changed", load);
    return () => {
      gone = true;
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!wallpaperSettled) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document.documentElement.dataset.driftReady = "1";
      }),
    );
  }, [wallpaperSettled]);

  const [adjusting, setAdjusting] = useState(false);
  const [focus, setFocus] = useState<Focus>({ x: 50, y: 50 });
  const [measured, setMeasured] = useState<Size & { url: string }>({
    url: "",
    width: 0,
    height: 0,
  });
  const dragRef = useRef<{ x: number; y: number; from: Focus } | null>(null);
  const adjustRef = useRef<HTMLButtonElement>(null);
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

  const natural: Size =
    wallpaper && measured.url === wallpaper.url ? measured : { width: 0, height: 0 };

  const frame = () => ({ width: window.innerWidth, height: window.innerHeight });

  function startAdjusting() {
    if (!wallpaper) return;
    justPickedRef.current = false;
    setFocus({ x: wallpaper.x, y: wallpaper.y });
    setAdjusting(true);
  }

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
        .catch(() => void getNewTabWallpaper().then(setWallpaper));
      return chosen;
    });
  }, []);

  useEffect(() => {
    if (!adjusting) return;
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
  const [tabLayout, setTabLayout] = useState<Settings["tabLayout"]>("horizontal");
  const [addingShortcut, setAddingShortcut] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  function refreshShortcuts() {
    if (isIncognito) return;
    void getNewTabShortcuts(SHORTCUT_LIMIT).then(setShortcuts);
  }

  useEffect(refreshShortcuts, []);

  useEffect(() => {
    function apply(s: Settings) {
      setTabLayout(s.tabLayout);
      const id = activeSearchEngineId(s, isIncognito);
      setSearchEngine({ id, customUrl: s.customSearchUrl, engines: s.customEngines });
    }
    void getSettings().then(apply);
    const unlisten = listen<Settings>("settings-changed", (e) => apply(e.payload));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  function go(url: string) {
    if (/^browser:\/\//i.test(url)) {
      void emitTo(windowLabel(), "open-new-tab", { url });
      return;
    }
    void invoke("navigate_own_tab", { url });
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && query.trim() && !e.nativeEvent.isComposing) {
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
      const ready = httpFallback ? expectHttpFallback(url).catch(() => {}) : Promise.resolve();
      void ready.then(() => go(url));
    }
  }

  function removeShortcut(e: ReactMouseEvent, url: string) {
    e.stopPropagation();
    e.preventDefault();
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

  const sceneId = useSceneId();
  const prefs = useNewTabPrefs();
  useEffect(() => {
    if (!prefs.showSearch) setFocused(false);
  }, [prefs.showSearch]);
  const gradient = isIncognito || sceneId ? null : activeGradient(prefs, new Date());
  const showWallpaper = wallpaper !== null && !isIncognito && !sceneId && !gradient;
  const hasBackdrop = showWallpaper || gradient !== null;
  const backdropStyle = adjusting ? {} : backdropFilter(prefs.dim, prefs.blur);

  return (
    <div
      className={styles.page}
      data-wallpaper={hasBackdrop || undefined}
      data-scene={sceneId ?? undefined}
      data-panel={editOpen && !isIncognito ? "open" : undefined}
      data-layout={tabLayout}
    >
      {showWallpaper && (
        <div
          className={styles.wallpaper}
          style={{
            backgroundImage: `url(${wallpaper.url})`,
            backgroundPosition: focusToCss(adjusting ? focus : wallpaper),
            ...backdropStyle,
          }}
        />
      )}
      {gradient && <div className={styles.wallpaper} style={{ background: gradient.css, ...backdropStyle }} />}

      {!isIncognito && <ThemeScene />}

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

      {!isIncognito && (
        <div className={styles.wallpaperControls} ref={editRef}>
          {adjusting ? (
            <>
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
                className={styles.editButton}
                aria-label={t("Customize")}
                aria-expanded={editOpen}
                title={t("Customize")}
                onClick={() => setEditOpen((open) => !open)}
              >
                <Pencil size={14} strokeWidth={2.25} />
              </button>
              <CustomizePanel
                  open={editOpen}
                  theme={theme}
                  wallpaper={wallpaper}
                  hasScene={sceneId !== null}
                  onClose={() => setEditOpen(false)}
                  onReposition={() => {
                    setPrefs({ gradient: null, rotateDaily: false });
                    setEditOpen(false);
                    startAdjusting();
                  }}
                  onRemovePhoto={() => {
                    void clearNewTabWallpaper().then(() => setWallpaper(null));
                  }}
                  onPickPhoto={() => {
                    void setNewTabWallpaper().then((chosen) => {
                      if (!chosen) return;
                      setPrefs({ gradient: null, rotateDaily: false });
                      void getNewTabWallpaper().then((picked) => {
                        setWallpaper(picked);
                        if (picked) {
                          justPickedRef.current = true;
                          setFocus({ x: picked.x, y: picked.y });
                          setEditOpen(false);
                          setAdjusting(true);
                        }
                      });
                    });
                  }}
                />
            </>
          )}
        </div>
      )}

      <Collapse center open={prefs.showLogo || isIncognito}>
        <div className={styles.wordmark}>
          {isIncognito ? (
            <IncognitoMask size={30} />
          ) : (
            <img src={driftLogo} alt="" className={styles.logoMark} />
          )}
          <div className={styles.wordmarkText}>{isIncognito ? t("Incognito") : t("Drift")}</div>
        </div>
      </Collapse>

      <Collapse center open={prefs.showSearch || isIncognito}>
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
      </Collapse>


      {!isIncognito && (
        <Collapse center open={prefs.showShortcuts}>
        <div className={styles.shortcutGrid}>
          {shortcuts.map((site) => (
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
        </Collapse>
      )}

      <div
        className={styles.tagline}
        aria-hidden={!(prefs.showLogo || isIncognito) || undefined}
        style={{ opacity: prefs.showLogo || isIncognito ? 1 : 0, transition: "opacity var(--duration-slow) var(--ease-out)" }}
      >
        {isIncognito
          ? t("Pages you view here won't be saved to your history.")
          : t("Drift Browser – a quiet interface that stays out of your way")}
      </div>
    </div>
  );
}
