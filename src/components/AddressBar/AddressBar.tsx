import {
  FocusEvent,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  RefObject,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { listen } from "../../lib/events";
import { emitTo } from "@tauri-apps/api/event";
import { isProbablyUrl, resolveInput, withDotCom } from "../../lib/urlInput";
import { windowLabel } from "../../lib/windowLabel";
import type { AddressContextAction } from "../../overlay/panels/AddressContextMenuPanel";
import { Globe, Lock, Moon, QrCode, Star, Sun, TriangleAlert } from "lucide-react";
import { splitAddress, splitFullAddress } from "../../lib/url";
import { activeSearchEngineId, buildSearchUrl } from "../../lib/searchEngine";
import { useBookmarks } from "../../lib/bookmarks";
import { isSameBookmarkTarget } from "../../lib/bookmarkUrl";
import { useTabSystem } from "../../state/useTabSystem";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import {
  addBookmark,
  removeBookmark,
  getSuggestions,
  showOverlay,
  hideOverlay,
  toggleSiteForceDark,
  requestSiteForceDarkState,
  SuggestionsResult,
  removeHistoryEntry,
  readClipboardText,
  isInternalPageUrl,
  NEW_TAB_URL,
  HISTORY_URL,
  BOOKMARKS_URL,
  DOWNLOADS_URL,
  PLUGINS_URL,
  ADBLOCK_STATS_URL,
  SCREENSHOT_URL,
  PERMISSIONS_URL,
  SAVED_ARTICLES_URL,
  SETTINGS_URL,
  HIDDEN_URL,
} from "../../lib/tauriApi";
import { SearchEngineConfig, suggestionsHeight } from "../../overlay/panels/SuggestionsPanel";
import styles from "./AddressBar.module.css";

import { t } from "../../i18n";

/** Imperative surface used by the Ctrl+L and Ctrl+D shortcuts.
 *
 * Both act on state that only lives inside this component (the input's DOM
 * focus, and whether the current URL is already bookmarked), so the
 * alternative was threading two more callbacks plus a bookmark lookup up
 * through Toolbar into App. A handle keeps that knowledge here and gives
 * the shortcut layer one narrow entry point. */
export interface AddressBarHandle {
  /** Focuses and selects the URL input, as Ctrl+L does in any browser. */
  focus: () => void;
  /** Adds or removes the current page's bookmark (Ctrl+D). No-op on pages
   * that can't be bookmarked — see `UNBOOKMARKABLE_URLS`. */
  toggleBookmark: () => void;
}

interface AddressBarProps {
  value: string;
  onChange: (value: string) => void;
  /** Focus left the box, whether or not anything was submitted. */
  onEditEnd?: () => void;
  onSubmit: (value: string) => void;
  currentUrl?: string;
  currentTitle?: string;
  handleRef?: RefObject<AddressBarHandle | null>;
  /** Four rows tall (three lines of address, then the lock and the buttons):
   * the vertical layout's sidebar version. */
  tall?: boolean;
}

// Internal `browser://` pages have no real navigable destination: they're
// sentinels that only `create_tab` knows how to turn into a bundled asset
// (see attach_tab_webview in src-tauri/src/commands/tabs.rs). Bookmarking
// one produced an entry that, when clicked, went through `navigate_to` —
// which hands the raw `browser://…` string to the webview and lands on a
// "can't resolve this scheme" error page. Downloads/bookmarks/plugins were
// missing from this list, so all three were bookmarkable and all three were
// broken when opened from the bookmarks bar.
const UNBOOKMARKABLE_URLS = new Set([
  NEW_TAB_URL,
  HISTORY_URL,
  BOOKMARKS_URL,
  DOWNLOADS_URL,
  PLUGINS_URL,
  ADBLOCK_STATS_URL,
  SCREENSHOT_URL,
  PERMISSIONS_URL,
  SAVED_ARTICLES_URL,
  SETTINGS_URL,
  HIDDEN_URL,
]);

const SUGGESTIONS_KIND = "address-suggestions";
const DEBOUNCE_MS = 150;
const EMPTY_SUGGESTIONS: SuggestionsResult = { history: [], bookmarks: [], search: [] };

const ADDRESS_MENU_KIND = "address-context";
const ADDRESS_MENU_WIDTH = 220;
/** Five rows, the divider and the menu's padding. */
const ADDRESS_MENU_HEIGHT = 5 * 28 + 13 + 16;

const SITE_PERMISSIONS_KIND = "site-permissions";
// Wide enough for the Russian labels ("Автовоспроизведение со звуком") beside
// their menus. The height is only where it opens: the panel then sizes the
// window to its own content (see SitePermissionsPanel), because a fixed 232px
// cut off the adblock row and the clear-cookies button entirely.
const SITE_PERMISSIONS_WIDTH = 300;
const SITE_PERMISSIONS_HEIGHT = 300;

const BOOKMARK_ADD_KIND = "bookmark-add";
const BOOKMARK_ADD_WIDTH = 300;
const BOOKMARK_ADD_HEIGHT = 218;

const QR_KIND = "qr-code";
const QR_WIDTH = 200;
const QR_HEIGHT = 232;

/** The origin the site-permissions panel acts on, or null when there is no
 * such thing. Restricted to http(s) because everything the panel offers
 * (camera, location, per-site ad blocking) is stored and enforced per web
 * origin: on `browser://settings` it opened anyway and offered permissions
 * for an origin that can never ask for any. */
function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

type SecurityState = "secure" | "insecure" | "neutral";

/** "secure" for https:, "insecure" for a real http: page (the case worth
 * warning about — plaintext, spoofable), "neutral" for anything else
 * (browser:// internal pages, file:, etc.) where "secure/insecure" doesn't
 * really apply. */
function securityStateOf(url: string | undefined): SecurityState {
  if (!url) return "neutral";
  try {
    const scheme = new URL(url).protocol;
    if (scheme === "https:") return "secure";
    if (scheme === "http:") return "insecure";
    return "neutral";
  } catch {
    return "neutral";
  }
}

function flatCount(s: SuggestionsResult): number {
  return s.history.length + s.bookmarks.length + s.search.length;
}

/** The URL behind the highlighted row, `null` past the end of the list.
 *
 * Takes the whole engine configuration rather than just an id: a search row
 * has to resolve exactly as typing the same text and pressing Enter does
 * (`lib/urlInput.ts`), and dropping `customEngines` here silently sent
 * anyone whose default is one of their own engines to Google instead. */
function urlAt(
  s: SuggestionsResult,
  index: number,
  engine: SearchEngineConfig,
): string | null {
  if (index < s.history.length) return s.history[index].url;
  index -= s.history.length;
  if (index < s.bookmarks.length) return s.bookmarks[index].url;
  index -= s.bookmarks.length;
  if (index < s.search.length) {
    return buildSearchUrl(s.search[index], engine.searchEngine, engine.customSearchUrl, engine.customEngines);
  }
  return null;
}

export function AddressBar({
  value,
  onChange,
  onEditEnd,
  onSubmit,
  currentUrl,
  currentTitle,
  handleRef,
  tall = false,
}: AddressBarProps) {
  const [focused, setFocused] = useState(false);
  const { domain, path } = splitAddress(value);
  const { settings, activeTabId, tabs } = useTabSystem();
  // Resolved here, once, and handed to both places that turn a suggestion
  // into a URL — the keyboard path below and the overlay panel, which is a
  // separate webview and can only know what it is told.
  const activeIncognito = tabs.some((t) => t.id === activeTabId && t.incognito);
  const engineConfig: SearchEngineConfig = {
    searchEngine: activeSearchEngineId(settings, activeIncognito),
    customSearchUrl: settings.customSearchUrl,
    customEngines: settings.customEngines,
  };
  const bookmarks = useBookmarks();
  const [siteDarkDisabled, setSiteDarkDisabled] = useState(false);
  // Any `browser://` address, not only the fixed pages listed above: a
  // plugin's page is `browser://plugin/<id>`, one address per plugin.
  const canBookmark =
    !!currentUrl && !UNBOOKMARKABLE_URLS.has(currentUrl) && !isInternalPageUrl(currentUrl);
  // Matched on the canonical form, not the raw string: the star used to go
  // dark the moment a site rewrote a parameter it doesn't navigate by (a
  // playlist position, a tracking tag), and clicking it then filed a second
  // copy of the same page. See lib/bookmarkUrl.ts.
  const savedBookmark =
    canBookmark && currentUrl
      ? bookmarks.find((b) => isSameBookmarkTarget(b.url, currentUrl))
      : undefined;
  const bookmarked = Boolean(savedBookmark);
  const securityState = securityStateOf(currentUrl);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const lockRef = useRef<HTMLButtonElement>(null);
  const qrTriggerRef = useRef<HTMLButtonElement>(null);
  const starRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monotonic stamp on each suggestions request, so only the newest one's
  // answer is allowed to land — see `fetchSuggestions`.
  const suggestionSeqRef = useRef(0);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<SuggestionsResult>(EMPTY_SUGGESTIONS);
  const origin = originOf(currentUrl);
  const qrOpen = useOverlayOpen(QR_KIND);
  const bookmarkAddOpen = useOverlayOpen(BOOKMARK_ADD_KIND);
  const sitePermissionsOpen = useOverlayOpen(SITE_PERMISSIONS_KIND);

  // Whether the site dark mode toggle button is relevant for this URL.
  const canToggleSiteDark =
    settings.forceDarkWebContent &&
    !!currentUrl &&
    (currentUrl.startsWith("http://") || currentUrl.startsWith("https://"));

  // Listen for per-site state reports from tab dark_mode scripts. Every open
  // tab reports on load, so reports carry the reporting tab's id and
  // anything but the active tab's is ignored — otherwise a background tab
  // finishing a load would flip this button to *its* state.
  useEffect(() => {
    const unlisten = listen<{ id: string; disabled: boolean }>("site-force-dark-state", (e) => {
      if (e.payload.id !== activeTabId) return;
      setSiteDarkDisabled(e.payload.disabled);
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [activeTabId]);

  // When the active tab or URL changes, poll the tab for its current state.
  // Cleared first rather than left showing the previous page's state until
  // the reply lands — the exception is per-origin, so it rarely carries over.
  useResetOnChange(`${activeTabId ?? ""}\u0000${currentUrl}\u0000${canToggleSiteDark}`, () =>
    setSiteDarkDisabled(false),
  );

  useEffect(() => {
    if (!activeTabId || !canToggleSiteDark) return;
    void requestSiteForceDarkState(activeTabId);
  }, [activeTabId, currentUrl, canToggleSiteDark]);

  function toggleSiteDark() {
    if (!activeTabId || !canToggleSiteDark) return;
    void toggleSiteForceDark(activeTabId);
  }

  // A click anywhere but the lock closes the panel; the lock itself is the
  // toggle (see `openSitePermissions`), so a click on it must not also close
  // it here and then have the toggle open it straight back.
  useEffect(() => {
    if (!sitePermissionsOpen) return;
    function handleOutsideClick(e: MouseEvent) {
      if (lockRef.current && !lockRef.current.contains(e.target as Node)) {
        void hideOverlay();
      }
    }
    document.addEventListener("click", handleOutsideClick);
    return () => document.removeEventListener("click", handleOutsideClick);
  }, [sitePermissionsOpen]);

  function openSitePermissions() {
    // The lock again closes what it opened, like the other buttons here.
    if (sitePermissionsOpen) {
      void hideOverlay();
      return;
    }
    if (!origin || !lockRef.current) return;
    const rect = lockRef.current.getBoundingClientRect();
    void showOverlay(
      SITE_PERMISSIONS_KIND,
      { left: rect.left, top: rect.bottom + OVERLAY_GAP_PX, width: SITE_PERMISSIONS_WIDTH, height: SITE_PERMISSIONS_HEIGHT },
      // The tab id travels with the origin so the panel can reload the page
      // after an ad-blocking change — the new setting only reaches a tab on
      // its next navigation, so without this the toggle appears to do nothing.
      { origin, tabId: activeTabId },
    );
  }

  useEffect(() => {
    if (!qrOpen) return;
    function handleOutsideClick(e: MouseEvent) {
      if (qrTriggerRef.current && !qrTriggerRef.current.contains(e.target as Node)) {
        void hideOverlay();
      }
    }
    document.addEventListener("click", handleOutsideClick);
    return () => document.removeEventListener("click", handleOutsideClick);
  }, [qrOpen]);

  function toggleQrCode() {
    if (qrOpen) {
      void hideOverlay();
      return;
    }
    if (!currentUrl || !qrTriggerRef.current) return;
    const rect = qrTriggerRef.current.getBoundingClientRect();
    void showOverlay(
      QR_KIND,
      { left: rect.right - QR_WIDTH, top: rect.bottom + OVERLAY_GAP_PX, width: QR_WIDTH, height: QR_HEIGHT },
      { url: currentUrl },
    );
  }
  const [selectedIndex, setSelectedIndex] = useState(-1);

  function toggleBookmark() {
    // No bookmarks from a private tab (the star is hidden there too), so
    // Ctrl+D does not file one either.
    if (!currentUrl || !canBookmark || activeIncognito) return;
    // Removal targets the URL as it was *saved* — the current one may differ
    // in a parameter that doesn't change which page this is.
    if (savedBookmark) {
      void removeBookmark(savedBookmark.url);
      return;
    }
    // Asks for the name first and saves from the panel, so a bookmark can be
    // called what the person wants before it exists. The star, Ctrl+D and the
    // menu all come through here.
    if (bookmarkAddOpen) {
      void hideOverlay();
      return;
    }
    openBookmarkAdd(currentUrl, currentTitle || domain || currentUrl);
  }

  // The name panel, under the star: for the star and Ctrl+D (above) and for
  // "Add bookmark" in a tab's context menu, which asks for it by event.
  function openBookmarkAdd(url: string, title: string) {
    const anchor = starRef.current?.getBoundingClientRect() ?? wrapperRef.current?.getBoundingClientRect();
    if (!anchor) {
      void addBookmark(url, title);
      return;
    }
    void showOverlay(
      BOOKMARK_ADD_KIND,
      {
        left: Math.max(8, anchor.right - BOOKMARK_ADD_WIDTH),
        top: anchor.bottom + OVERLAY_GAP_PX,
        width: BOOKMARK_ADD_WIDTH,
        height: BOOKMARK_ADD_HEIGHT,
      },
      { url, title },
    );
  }

  useEffect(() => {
    const unlisten = listen<{ url: string; title: string }>("bookmark-add-requested", (event) => {
      openBookmarkAdd(event.payload.url, event.payload.title);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
    // Reads only refs and module-level calls, so the one listener stays valid.
  }, []);

  // Drives the star's "pop" animation on the false→true edge specifically
  // (a ref, not just `bookmarked`, so it doesn't replay on every render
  // while bookmarked stays true) — watching `bookmarked` itself rather than
  // wrapping the click handler catches every way a bookmark gets added
  // (the star, Ctrl+D via `toggleBookmark` above, or the bookmarks manager
  // adding one for the page already open in this tab).
  const wasBookmarkedRef = useRef(bookmarked);
  const [justBookmarked, setJustBookmarked] = useState(false);
  useEffect(() => {
    const wasBookmarked = wasBookmarkedRef.current;
    wasBookmarkedRef.current = bookmarked;
    if (!bookmarked || wasBookmarked) return;
    setJustBookmarked(true);
    const timer = setTimeout(() => setJustBookmarked(false), 480);
    return () => clearTimeout(timer);
  }, [bookmarked]);

  useImperativeHandle(
    handleRef,
    () => ({
      // Selected whatever `selectUrlOnClick` says: that setting is about a
      // click landing in the box, and Ctrl+L selects in every browser.
      focus: () => {
        inputRef.current?.focus();
        inputRef.current?.select();
      },
      toggleBookmark,
    }),
    // `toggleBookmark` closes over the current URL/title and whether it is
    // already bookmarked, so the handle has to be rebuilt when those change
    // or Ctrl+D would act on a stale page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentUrl, currentTitle, bookmarked, canBookmark, domain, bookmarkAddOpen],
  );

  function closeDropdown() {
    setDropdownOpen(false);
    setSelectedIndex(-1);
    // Any reply still travelling is no longer wanted: bumping the stamp
    // without issuing a request makes every outstanding one stale, so an
    // answer arriving after the dropdown closed can't repopulate the list
    // behind it. Written out rather than calling a shared helper — a helper
    // would be a second local function in this one's body, which is enough
    // to stop the hooks lint proving `closeDropdown` stable and turn every
    // effect that uses it into a dependency warning.
    suggestionSeqRef.current++;
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    void hideOverlay();
  }

  function fetchSuggestions(query: string) {
    // Answers are only accepted in the order they were asked for. Part of
    // this call goes to a remote suggest endpoint, so its latency is the
    // network's, not the machine's — and the debounce in `handleChange` only
    // spaces requests out, it does not stop two being in flight (type, pause past
    // the debounce, type again while the first is still travelling). The
    // earlier, slower answer then arrived last and replaced the list for
    // what had *just* been typed with the list for what had been typed
    // before it. Worse, every answer resets the keyboard selection, so a
    // straggler landing while the user was already arrowing down the list
    // moved the highlight out from under them.
    const seq = ++suggestionSeqRef.current;
    // The active tab id goes along so the backend can skip the remote
    // suggest lookup for an incognito tab — otherwise every keystroke typed
    // there still reached a third party, the one thing about an incognito
    // tab that left the machine.
    void getSuggestions(query, activeTabId).then((result) => {
      if (seq !== suggestionSeqRef.current) return;
      setSuggestions(result);
      setSelectedIndex(-1);
    });
  }

  // The debounce timer outlives this component if the address bar unmounts
  // between a keystroke and its fetch — a profile switch or a window close
  // is enough — and it would fire an IPC call into a torn-down tree.
  useEffect(
    () => () => {
      suggestionSeqRef.current++;
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [],
  );

  // Syncs whatever's currently known to the overlay webview (a genuinely
  // separate native surface — see lib/tauriApi.ts's showOverlay) every time
  // the query results or keyboard selection change, so SuggestionsPanel.tsx
  // there can stay a pure renderer instead of fetching/tracking anything
  // itself.
  useEffect(() => {
    if (!dropdownOpen || !wrapperRef.current) return;
    const rect = wrapperRef.current.getBoundingClientRect();
    void showOverlay(
      SUGGESTIONS_KIND,
      { left: rect.left, top: rect.bottom + OVERLAY_GAP_PX, width: Math.max(rect.width, 320), height: suggestionsHeight(suggestions) },
      {
        ...suggestions,
        selectedIndex,
        ...engineConfig,
      },
    );
    // `engineConfig` is rebuilt every render, so its own identity would make
    // this effect fire on all of them — the fields it is made of are what
    // actually has to change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    dropdownOpen,
    suggestions,
    selectedIndex,
    engineConfig.searchEngine,
    engineConfig.customSearchUrl,
    engineConfig.customEngines,
  ]);

  // The suggestions dropdown's own click handling lives in the overlay
  // webview (SuggestionsPanel.tsx) — same reason as "open-settings" in
  // App.tsx — so it emits this instead of navigating directly.
  useEffect(() => {
    const unlisten = listen<{ url: string }>("address-suggestion-picked", (event) => {
      onSubmit(event.payload.url);
      closeDropdown();
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [onSubmit]);

  // A suggestion the user deleted, from the dropdown's own × button. The
  // list is held here, so the row has to be dropped here too — otherwise the
  // next keystroke re-renders the panel with the line back on screen.
  useEffect(() => {
    const unlisten = listen<{ url: string }>("address-suggestion-removed", (event) => {
      setSuggestions((prev) => ({
        ...prev,
        history: prev.history.filter((h) => h.url !== event.payload.url),
      }));
      setSelectedIndex(-1);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  /** Forgets the highlighted suggestion, if it is one that can be forgotten.
   *
   * Shift+Delete is the shortcut every browser uses for this, and it is
   * worth having because the mouse path means aiming at a small × in a list
   * that moves as you type. Only history rows qualify: they come first in
   * the flattened list, so an index inside that range is one of them. */
  function forgetSelected() {
    if (selectedIndex < 0 || selectedIndex >= suggestions.history.length) return false;
    const url = suggestions.history[selectedIndex].url;
    void removeHistoryEntry(url);
    setSuggestions((prev) => ({
      ...prev,
      history: prev.history.filter((h) => h.url !== url),
    }));
    setSelectedIndex(-1);
    return true;
  }

  function handleChange(next: string) {
    onChange(next);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => fetchSuggestions(next), DEBOUNCE_MS);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // An input method (Japanese, Chinese, Korean…) still composing: Enter
    // there commits the composition, and arrows move through its candidates.
    // Acting on them navigated away with a half-typed word.
    if (e.nativeEvent.isComposing) return;
    const count = flatCount(suggestions);
    if (e.key === "Delete" && e.shiftKey) {
      // Only swallowed when it actually removed something, so Shift+Delete
      // still edits text when no suggestion is highlighted.
      if (forgetSelected()) e.preventDefault();
    } else if (e.key === "ArrowDown" && count > 0) {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(i + 1, count - 1));
    } else if (e.key === "ArrowUp" && count > 0) {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(i - 1, -1));
    } else if (e.key === "Enter") {
      const picked =
        selectedIndex >= 0
          ? urlAt(suggestions, selectedIndex, engineConfig)
          : null;
      // Ctrl+Enter: `drift` goes to www.drift.com.
      const input = picked ?? (e.ctrlKey ? withDotCom(e.currentTarget.value) : e.currentTarget.value);
      if (e.altKey) {
        // Alt+Enter: the same place, in a new tab, and this tab's own
        // address back in the box.
        if (input.trim()) {
          const { url } = resolveInput(
            input,
            engineConfig.searchEngine,
            engineConfig.customSearchUrl,
            engineConfig.customEngines,
          );
          void emitTo(windowLabel(), "open-new-tab", { url, incognito: activeIncognito });
        }
        e.preventDefault();
        onChange(currentUrl && currentUrl !== NEW_TAB_URL ? currentUrl : "");
      } else {
        onSubmit(input);
      }
      closeDropdown();
      e.currentTarget.blur();
    } else if (e.key === "Escape") {
      // Puts back the page's own address, as in every browser: Escape is how
      // a half-typed edit is abandoned.
      onChange(currentUrl && currentUrl !== NEW_TAB_URL ? currentUrl : "");
      closeDropdown();
      e.currentTarget.blur();
    }
  }

  // The right-click menu (AddressContextMenuPanel): which part of the box
  // was selected when it opened, and what it does when an item is picked.
  // The listener reads the latest props through a ref, so it is subscribed
  // once rather than on every keystroke.
  const menuSelectionRef = useRef({ start: 0, end: 0 });
  const menuActionRef = useRef<(action: AddressContextAction) => void>(() => {});
  const addressMenuOpen = useOverlayOpen(ADDRESS_MENU_KIND);

  useEffect(() => {
    menuActionRef.current = (action) => {
      const input = inputRef.current;
      if (!input) return;
      const { start, end } = menuSelectionRef.current;
      const refocus = (next: string, caret: number) => {
        input.focus();
        handleChange(next);
        requestAnimationFrame(() => input.setSelectionRange(caret, caret));
      };
      switch (action) {
        case "cut":
          refocus(value.slice(0, start) + value.slice(end), start);
          break;
        case "copy":
          break;
        case "select-all":
          input.focus();
          requestAnimationFrame(() => input.select());
          break;
        case "paste":
        case "paste-and-go":
          void readClipboardText().then((text) => {
            if (!text?.trim()) return;
            if (action === "paste-and-go") onSubmit(text.trim());
            else refocus(value.slice(0, start) + text + value.slice(end), start + text.length);
          });
          break;
      }
    };
  });

  useEffect(() => {
    const unlisten = listen<{ action: AddressContextAction }>("address-context-action", (e) => {
      menuActionRef.current(e.payload.action);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Closed by a click anywhere else in the chrome, as the other menus are.
  useEffect(() => {
    if (!addressMenuOpen) return;
    const close = () => void hideOverlay();
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [addressMenuOpen]);

  function handleContextMenu(e: ReactMouseEvent<HTMLInputElement>) {
    e.preventDefault();
    const input = e.currentTarget;
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? start;
    menuSelectionRef.current = { start, end };
    const selection = input.value.slice(start, end);
    // The suggestions list gives way to the menu: stopped without hiding
    // the overlay, which the menu is about to take over.
    setDropdownOpen(false);
    setSelectedIndex(-1);
    suggestionSeqRef.current++;
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    const bar = wrapperRef.current?.getBoundingClientRect();
    const left = Math.min(e.clientX, window.innerWidth - ADDRESS_MENU_WIDTH - 8);
    const top = (bar?.bottom ?? e.clientY) + OVERLAY_GAP_PX;
    void readClipboardText()
      .catch(() => null)
      .then((clipboard) =>
        showOverlay(
          ADDRESS_MENU_KIND,
          { left, top, width: ADDRESS_MENU_WIDTH, height: ADDRESS_MENU_HEIGHT },
          { selection, clipboard, clipboardIsUrl: clipboard ? isProbablyUrl(clipboard.trim()) : false },
        ),
      );
  }

  function handleFocus(e: FocusEvent<HTMLInputElement>) {
    setFocused(true);
    if (settings.selectUrlOnClick) e.currentTarget.select();
    setDropdownOpen(true);
    fetchSuggestions(value);
  }

  function handleBlur() {
    setFocused(false);
    closeDropdown();
    onEditEnd?.();
  }

  return (
    <div
      ref={wrapperRef}
      data-drop-target="address"
      className={[styles.wrapper, focused && styles.wrapperFocused, tall && styles.wrapperTall]
        .filter(Boolean)
        .join(" ")}
    >
      <button
        ref={lockRef}
        className={
          securityState === "insecure"
            ? `${styles.leadingIcon} ${styles.leadingIconWarning}`
            : styles.leadingIcon
        }
        onClick={openSitePermissions}
        title={
          securityState === "insecure"
            ? t("Not secure – connection isn't encrypted")
            : origin
              ? t("Site permissions")
              : undefined
        }
        style={{ background: "none", border: "none", cursor: origin ? "pointer" : "default", padding: 0 }}
        disabled={!origin}
      >
        {securityState === "secure" && <Lock size={12} strokeWidth={2.25} />}
        {securityState === "insecure" && <TriangleAlert size={12} strokeWidth={2.25} />}
        {securityState === "neutral" && <Globe size={12} strokeWidth={2.25} />}
      </button>

      <div className={styles.field}>
      {!focused && value && (
        <div className={styles.display} aria-hidden="true">
          {settings.showFullUrl ? (
            // `Settings::show_full_url` — the address exactly as it is,
            // instead of the domain-emphasised split below, but the host is
            // still the only part shown bold: rendering the whole string
            // (userinfo included) as one flat span let
            // `https://real-site.com@evil.com/` read as "real-site.com" at a
            // glance, since `@evil.com/` trails off unremarked-on the same
            // as the rest — the userinfo-confusion pattern browsers stopped
            // rendering plainly for exactly this reason. See
            // `splitFullAddress`.
            (() => {
              const { prefix, host, suffix } = splitFullAddress(value);
              return (
                <>
                  {prefix && <span className={styles.path}>{prefix}</span>}
                  <span className={styles.domain}>{host}</span>
                  {suffix && <span className={styles.path}>{suffix}</span>}
                </>
              );
            })()
          ) : (
            <>
              <span className={styles.domain}>{domain}</span>
              <span className={styles.path}>{path}</span>
            </>
          )}
        </div>
      )}
      {!focused && !value && <span className={styles.placeholder}>{t("Search or type a URL")}</span>}

      <input
        ref={inputRef}
        aria-label={t("Address and search bar")}
        className={focused ? styles.input : `${styles.input} ${styles.inputHidden}`}
        type="text"
        value={value}
        spellCheck={false}
        placeholder={t("Search or type a URL")}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
        onFocus={handleFocus}
        onBlur={handleBlur}
      />
      </div>

      {canToggleSiteDark && (
        <button
          className={siteDarkDisabled ? `${styles.iconButton} ${styles.iconButtonActive}` : styles.iconButton}
          onClick={toggleSiteDark}
          title={siteDarkDisabled ? t("Re-enable dark mode for this site") : t("Disable dark mode for this site")}
        >
          {siteDarkDisabled ? <Sun size={13} strokeWidth={2.25} /> : <Moon size={13} strokeWidth={2.25} />}
        </button>
      )}
      {canBookmark && !activeIncognito && (
        <button
          ref={starRef}
          className={bookmarked ? `${styles.iconButton} ${styles.iconButtonActive}` : styles.iconButton}
          onClick={toggleBookmark}
          title={bookmarked ? t("Remove bookmark") : t("Bookmark this page")}
        >
          <Star
            size={13}
            strokeWidth={2.25}
            fill={bookmarked ? "currentColor" : "none"}
            className={justBookmarked ? styles.bookmarkPop : undefined}
          />
        </button>
      )}
      {canBookmark && (
        <button
          ref={qrTriggerRef}
          className={qrOpen ? `${styles.iconButton} ${styles.iconButtonActive}` : styles.iconButton}
          onClick={toggleQrCode}
          title={t("Show QR code for this page")}
          aria-haspopup="dialog"
          aria-expanded={qrOpen}
        >
          <QrCode size={13} strokeWidth={2.25} />
        </button>
      )}
    </div>
  );
}
