import { useCallback, useEffect, useRef, useState } from "react";
import { emitTo } from "@tauri-apps/api/event";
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
} from "../lib/tauriApi";
import { resolveInput } from "../lib/urlInput";
import { CustomEngine } from "../lib/tauriApi";
import { windowLabel } from "../lib/windowLabel";

// `browser://…` sentinels are only meaningful to `create_tab`, which maps
// them to bundled assets. Handing one to `navigate_to` makes the webview
// try to resolve a scheme it doesn't know and land on an error page, so
// these are routed through tab creation instead. Reachable from a bookmark
// saved before internal pages were excluded from bookmarking, and from
// typing one into the address bar directly.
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
  // Were missing, so typing one of these landed on an error page.
  SAVED_ARTICLES_URL,
  LEGACY_STASHES_URL,
  HIDDEN_URL,
]);

/** A plugin's own page (`browser://plugin/<id>`): an internal address too, but
 * one per plugin, so it cannot sit in the fixed set above. Rust checks the id
 * and falls back to the New Tab page for one that is not usable. */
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
  // Whether the box holds something the person typed and has not submitted.
  const [editing, setEditing] = useState(false);
  const [synced, setSynced] = useState({ tabId: activeTabId, url: activeUrl });

  // The box shows the page it is on — and empties itself on New Tab, where
  // there is no address worth showing. Done as the render notices the change
  // rather than after it, so the previous page's URL is never painted under
  // the new one.
  //
  // Except over an edit in progress. A page that changes its own address
  // (a redirect finishing, a single-page app's pushState, YouTube moving on
  // to the next video) used to replace whatever was being typed mid-word.
  // A different tab is a different box, though: switching tabs always shows
  // the new tab's address, where this used to carry one tab's half-typed
  // text over to another tab on the same URL (two New Tab pages, say).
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

  // Leaving the box ends the edit: the next change of address shows again.
  const endAddressEdit = useCallback(() => setEditing(false), []);

  // Read by `navigate` without making it change on every navigation — it is
  // what the address bar's suggestion listener is keyed on.
  const activeUrlRef = useRef(activeUrl);
  useEffect(() => {
    activeUrlRef.current = activeUrl;
  }, [activeUrl]);

  const navigate = useCallback(
    (input: string) => {
      if (!activeTabId) return;
      const trimmed = input.trim();
      // Enter on an emptied box is not a search for nothing: it went to the
      // engine's results page for an empty query. The page's own address
      // comes back instead, as Escape does.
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

  // Used by the Home button — navigates the CURRENT tab to the homepage
  // instead of opening a new one. For browser://newtab, uses a Rust command
  // that directly navigates the webview to the bundled asset.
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
