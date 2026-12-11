import { useCallback, useEffect, useRef, useState } from "react";
import { emitTo } from "@ipc/event";
import {
  goBack as apiGoBack,
  goForward as apiGoForward,
  navigateTo,
  resetTabToNewtab,
  NEW_TAB_URL,
  HISTORY_URL,
  BOOKMARKS_URL,
  DOWNLOADS_URL,
  PLUGINS_URL,
  ADBLOCK_STATS_URL,
  SCREENSHOT_URL,
  PERMISSIONS_URL,
  SETTINGS_URL,
  SAVED_ARTICLES_URL,
  LEGACY_STASHES_URL,
  HIDDEN_URL,
  reloadPage,
  stopPage,
} from "../lib/ipcApi";
import { resolveInput } from "../lib/urlInput";
import { CustomEngine } from "../lib/ipcApi";
import { windowLabel } from "../lib/windowLabel";

const INTERNAL_URLS = new Set([
  NEW_TAB_URL,
  HISTORY_URL,
  BOOKMARKS_URL,
  DOWNLOADS_URL,
  PLUGINS_URL,
  ADBLOCK_STATS_URL,
  SCREENSHOT_URL,
  PERMISSIONS_URL,
  SETTINGS_URL,
  SAVED_ARTICLES_URL,
  LEGACY_STASHES_URL,
  HIDDEN_URL,
]);

const PLUGIN_PAGE_RE = /^browser:\/\/plugin\/[A-Za-z0-9_-]{1,64}$/;

function isInternalAddress(address: string): boolean {
  return INTERNAL_URLS.has(address) || PLUGIN_PAGE_RE.test(address);
}

export function useNavigation(
  activeTabId: string | null,
  activeUrl: string | undefined,
  searchEngine: string,
  customSearchUrl: string,
  customEngines: CustomEngine[],
) {
  const [addressInput, setAddressInput] = useState("");
  const [editing, setEditing] = useState(false);
  const [synced, setSynced] = useState({ tabId: activeTabId, url: activeUrl });

  if (synced.tabId !== activeTabId || synced.url !== activeUrl) {
    const tabChanged = synced.tabId !== activeTabId;
    setSynced({ tabId: activeTabId, url: activeUrl });
    if (tabChanged || !editing) {
      setEditing(false);
      setAddressInput(activeUrl && activeUrl !== NEW_TAB_URL ? activeUrl : "");
    }
  }

  const editAddress = useCallback((value: string) => {
    setEditing(true);
    setAddressInput(value);
  }, []);

  const endAddressEdit = useCallback(() => setEditing(false), []);

  const activeUrlRef = useRef(activeUrl);
  useEffect(() => {
    activeUrlRef.current = activeUrl;
  }, [activeUrl]);

  const navigate = useCallback(
    (input: string) => {
      if (!activeTabId) return;
      const trimmed = input.trim();
      if (!trimmed) {
        const url = activeUrlRef.current;
        setEditing(false);
        setAddressInput(url && url !== NEW_TAB_URL ? url : "");
        return;
      }
      if (isInternalAddress(trimmed)) {
        void emitTo(windowLabel(), "open-new-tab", { url: trimmed });
        return;
      }
      setEditing(false);
      setAddressInput(input);
      const { url, httpFallback } = resolveInput(input, searchEngine, customSearchUrl, customEngines);
      void navigateTo(activeTabId, url, httpFallback);
    },
    [activeTabId, searchEngine, customSearchUrl, customEngines],
  );

  const goHome = useCallback(
    (homepage: string) => {
      if (!activeTabId) return;
      const trimmed = homepage.trim();
      if (trimmed === NEW_TAB_URL) {
        void resetTabToNewtab(activeTabId);
        return;
      }
      if (isInternalAddress(trimmed)) {
        void emitTo(windowLabel(), "open-new-tab", { url: trimmed });
        return;
      }
      setEditing(false);
      setAddressInput(homepage);
      const { url, httpFallback } = resolveInput(homepage, searchEngine, customSearchUrl, customEngines);
      void navigateTo(activeTabId, url, httpFallback);
    },
    [activeTabId, searchEngine, customSearchUrl, customEngines],
  );

  const goBack = useCallback(() => {
    if (activeTabId) void apiGoBack(activeTabId);
  }, [activeTabId]);

  const goForward = useCallback(() => {
    if (activeTabId) void apiGoForward(activeTabId);
  }, [activeTabId]);

  const reload = useCallback(() => {
    if (activeTabId) void reloadPage(activeTabId);
  }, [activeTabId]);

  const stop = useCallback(() => {
    if (activeTabId) void stopPage(activeTabId);
  }, [activeTabId]);

  return {
    addressInput,
    setAddressInput: editAddress,
    endAddressEdit,
    navigate,
    goHome,
    goBack,
    goForward,
    reload,
    stop,
  };
}
