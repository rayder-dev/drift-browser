import { useCallback, useEffect, useRef, useState } from "react";
import { emit } from "@ipc/event";
import { invoke } from "@ipc/core";
import { listen } from "../lib/events";
import { getCurrentWebview } from "@ipc/webview";
import {
  colorSchemeFor,
  CustomColors,
  CUSTOM_STORAGE_KEY,
  getInitialCustomColors,
  getInitialOwnColors,
  getInitialSelection,
  isThemePalette,
  matchPreset,
  migrateSelection,
  OWN_STORAGE_KEY,
  parseCustomColors,
  STORAGE_KEY,
  ThemeSelection,
} from "../lib/theme";
import { getActiveProfile } from "../lib/ipcApi";
import { accentAt, onThemesChanged, startThemeRegistry, themeForColors } from "../lib/themePacks";
import { isChromeLabel } from "../lib/windowLabel";

const PRIVATE_PAGE = new URLSearchParams(window.location.search).get("incognito") === "1";

function isChromeDocument(): boolean {
  try {
    return isChromeLabel(getCurrentWebview().label);
  } catch {
    return false;
  }
}

function applyCustomColorVars(colors: CustomColors) {
  const root = document.documentElement.style;
  root.setProperty("--custom-color-scheme", colorSchemeFor(colors.panel));
  root.setProperty("--custom-panel", colors.panel);
  root.setProperty("--custom-text", colors.text);
  if (colors.accent) root.setProperty("--custom-accent", colors.accent);
  else root.removeProperty("--custom-accent");
}

export function useTheme() {
  const [selection, setSelectionState] = useState<ThemeSelection>(() => {
    const initial = getInitialSelection();
    document.documentElement.setAttribute("data-theme", PRIVATE_PAGE ? "dark" : initial);
    return initial;
  });
  const [customColors, setCustomColorsState] = useState<CustomColors>(() => {
    const initial = getInitialCustomColors();
    applyCustomColorVars(initial);
    return initial;
  });

  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const customColorsRef = useRef(customColors);
  customColorsRef.current = customColors;
  const fromRemoteSelectionRef = useRef(false);
  const fromRemoteCustomRef = useRef(false);
  const storageKeyRef = useRef(STORAGE_KEY);
  const customStorageKeyRef = useRef(CUSTOM_STORAGE_KEY);
  const firstRunRef = useRef(true);
  const firstCustomRunRef = useRef(true);
  const [ownColors, setOwnColorsState] = useState<CustomColors>(() => getInitialOwnColors());
  const ownStorageKeyRef = useRef(OWN_STORAGE_KEY);
  const listenersReadyRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    getActiveProfile().then((id) => {
      const profileKey = `${STORAGE_KEY}-${id}`;
      const profileCustomKey = `${CUSTOM_STORAGE_KEY}-${id}`;
      const profileSelection = migrateSelection(localStorage.getItem(profileKey));
      const profileCustom = parseCustomColors(localStorage.getItem(profileCustomKey));
      const profileOwnKey = `${OWN_STORAGE_KEY}-${id}`;
      const profileOwn = parseCustomColors(localStorage.getItem(profileOwnKey));
      storageKeyRef.current = profileKey;
      customStorageKeyRef.current = profileCustomKey;
      ownStorageKeyRef.current = profileOwnKey;
      if (profileOwn) setOwnColorsState(profileOwn);

      if (profileSelection) {
        localStorage.setItem(profileKey, profileSelection);
        applySelection(profileSelection);
      } else if (!isChromeDocument()) {
        void (listenersReadyRef.current ?? Promise.resolve()).then(() =>
          emit("theme-sync-request"),
        );
      } else {
        localStorage.setItem(profileKey, selectionRef.current);
      }

      if (profileCustom) {
        localStorage.setItem(profileCustomKey, JSON.stringify(profileCustom));
        applyCustomColors(profileCustom);
      } else {
        localStorage.setItem(profileCustomKey, JSON.stringify(customColorsRef.current));
      }
    });
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", selection);
    if (firstRunRef.current) {
      firstRunRef.current = false;
      return;
    }
    localStorage.setItem(storageKeyRef.current, selection);
    if (fromRemoteSelectionRef.current) {
      fromRemoteSelectionRef.current = false;
    } else {
      void emit("theme-changed", selection);
    }
  }, [selection]);

  const [privateFront, setPrivateFront] = useState(PRIVATE_PAGE);
  useEffect(() => {
    let label = "";
    try {
      label = getCurrentWebview().label;
    } catch {
      return;
    }
    if (!isChromeLabel(label) && !label.includes("overlay")) return;
    let live = true;
    void invoke<boolean>("get_private_mode")
      .then((on) => live && setPrivateFront(on === true))
      .catch(() => {});
    const unlisten = listen<boolean>("private-mode", (event) => setPrivateFront(event.payload === true));
    return () => {
      live = false;
      unlisten.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", privateFront ? "dark" : selectionRef.current);
  }, [privateFront, selection]);

  useEffect(() => {
    applyCustomColorVars(customColors);
    if (firstCustomRunRef.current) {
      firstCustomRunRef.current = false;
      return;
    }
    if (fromRemoteCustomRef.current) {
      const own = parseCustomColors(localStorage.getItem(ownStorageKeyRef.current));
      if (own) setOwnColorsState(own);
    } else if (!matchPreset(customColors) && !isThemePalette(customColors)) {
      setOwnColorsState(customColors);
      localStorage.setItem(ownStorageKeyRef.current, JSON.stringify(customColors));
    }
    localStorage.setItem(customStorageKeyRef.current, JSON.stringify(customColors));
    if (fromRemoteCustomRef.current) {
      fromRemoteCustomRef.current = false;
    } else {
      void emit("theme-custom-changed", customColors);
    }
  }, [customColors]);

  function applySelection(next: ThemeSelection) {
    if (selectionRef.current === next) {
      localStorage.setItem(storageKeyRef.current, next);
      return;
    }
    fromRemoteSelectionRef.current = true;
    setSelectionState(next);
    document.documentElement.setAttribute("data-theme", next);
  }

  function applyCustomColors(next: CustomColors) {
    const current = customColorsRef.current;
    if (current.panel === next.panel && current.text === next.text && current.accent === next.accent) {
      localStorage.setItem(customStorageKeyRef.current, JSON.stringify(next));
      return;
    }
    fromRemoteCustomRef.current = true;
    setCustomColorsState(next);
    applyCustomColorVars(next);
  }

  useEffect(() => {
    const unlistenSelection = listen<ThemeSelection>("theme-changed", (event) => {
      applySelection(event.payload);
    });
    const unlistenCustom = listen<CustomColors>("theme-custom-changed", (event) => {
      applyCustomColors(event.payload);
    });
    const unlistenSync = listen("theme-sync-request", () => {
      if (!isChromeDocument()) return;
      void emit("theme-changed", selectionRef.current);
      void emit("theme-custom-changed", customColorsRef.current);
    });
    listenersReadyRef.current = Promise.all([unlistenSelection, unlistenCustom]).then(() => {});
    return () => {
      unlistenSelection.then((fn) => fn());
      unlistenCustom.then((fn) => fn());
      unlistenSync.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    startThemeRegistry();
    const mark = () => {
      const theme = themeForColors(selection, customColors);
      if (theme?.hasScene) document.documentElement.dataset.scene = theme.id;
      else delete document.documentElement.dataset.scene;
    };
    mark();
    return onThemesChanged(mark);
  }, [selection, customColors]);

  useEffect(() => {
    if (!isChromeDocument()) return;
    const tick = () => {
      const theme = themeForColors(selectionRef.current, customColorsRef.current);
      if (!theme || theme.accentByTime.length === 0) return;
      const accent = accentAt(theme, new Date());
      if (accent.toLowerCase() !== (customColorsRef.current.accent ?? "").toLowerCase()) {
        setCustomColorsState((current) => ({ ...current, accent }));
      }
    };
    tick();
    const timer = window.setInterval(tick, 60_000);
    const stop = onThemesChanged(tick);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, []);

  const setSelection = useCallback((next: ThemeSelection) => {
    setSelectionState(next);
  }, []);

  const setCustomColors = useCallback((next: Partial<CustomColors>) => {
    setCustomColorsState((current) => ({ ...current, ...next }));
  }, []);

  return { selection, setSelection, customColors, setCustomColors, ownColors };
}
