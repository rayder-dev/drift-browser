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
import { emitTo } from "@ipc/event";
import { isProbablyUrl, resolveInput, withDotCom } from "../../lib/urlInput";
import { windowLabel } from "../../lib/windowLabel";
import type { AddressContextAction } from "../../overlay/panels/AddressContextMenuPanel";
import { Globe, Lock, QrCode, Star, TriangleAlert } from "lucide-react";
import { splitAddress, splitFullAddress } from "../../lib/url";
import { activeSearchEngineId, buildSearchUrl } from "../../lib/searchEngine";
import { useBookmarks } from "../../lib/bookmarks";
import { isSameBookmarkTarget } from "../../lib/bookmarkUrl";
import { useTabSystem } from "../../state/useTabSystem";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { SearchEnginePayload, searchEngineMenuHeight } from "../../overlay/panels/SearchEnginePanel";
import {
  addBookmark,
  removeBookmark,
  getSuggestions,
  showOverlay,
  hideOverlay,
  SuggestionsResult,
  removeHistoryEntry,
  readClipboardText,
  isInternalPageUrl,
  expectHttpFallback,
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
} from "../../lib/ipcApi";
import { SearchEngineConfig, suggestionsHeight } from "../../overlay/panels/SuggestionsPanel";
import styles from "./AddressBar.module.css";

import { t } from "../../i18n";

export interface AddressBarHandle {
  focus: () => void;
  toggleBookmark: () => void;
}

interface AddressBarProps {
  value: string;
  onChange: (value: string) => void;
  onEditEnd?: () => void;
  onSubmit: (value: string) => void;
  currentUrl?: string;
  currentTitle?: string;
  handleRef?: RefObject<AddressBarHandle | null>;
  tall?: boolean;
}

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
const ADDRESS_MENU_HEIGHT = 5 * 28 + 13 + 16;

const SEARCH_ENGINE_KIND = "search-engine";
const SEARCH_ENGINE_WIDTH = 200;
const SITE_PERMISSIONS_KIND = "site-permissions";
const SITE_PERMISSIONS_WIDTH = 300;
const SITE_PERMISSIONS_HEIGHT = 300;

const BOOKMARK_ADD_KIND = "bookmark-add";
const BOOKMARK_ADD_WIDTH = 300;
const BOOKMARK_ADD_HEIGHT = 218;

const QR_KIND = "qr-code";
const QR_WIDTH = 200;
const QR_HEIGHT = 232;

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
  const activeIncognito = tabs.some((t) => t.id === activeTabId && t.incognito);
  const engineConfig: SearchEngineConfig = {
    searchEngine: activeSearchEngineId(settings, activeIncognito),
    customSearchUrl: settings.customSearchUrl,
    customEngines: settings.customEngines,
  };
  const bookmarks = useBookmarks();
  const canBookmark =
    !!currentUrl && !UNBOOKMARKABLE_URLS.has(currentUrl) && !isInternalPageUrl(currentUrl);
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
  const suggestionSeqRef = useRef(0);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<SuggestionsResult>(EMPTY_SUGGESTIONS);
  const origin = originOf(currentUrl);
  const qrOpen = useOverlayOpen(QR_KIND);
  const bookmarkAddOpen = useOverlayOpen(BOOKMARK_ADD_KIND);
  const sitePermissionsOpen = useOverlayOpen(SITE_PERMISSIONS_KIND);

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

  const isNewTab = currentUrl === NEW_TAB_URL;
  const searchEngineOpen = useOverlayOpen(SEARCH_ENGINE_KIND);
  function openSearchEngines() {
    if (searchEngineOpen) {
      void hideOverlay();
      return;
    }
    if (!lockRef.current) return;
    const rect = lockRef.current.getBoundingClientRect();
    const payload: SearchEnginePayload = {
      field: activeIncognito ? "incognitoSearchEngine" : "searchEngine",
      current: activeSearchEngineId(settings, activeIncognito),
      custom: settings.customEngines.map((e) => ({ keyword: e.keyword, label: e.label })),
      allowTemplate: !activeIncognito,
    };
    void showOverlay(
      SEARCH_ENGINE_KIND,
      { left: rect.left, top: rect.bottom + OVERLAY_GAP_PX, width: SEARCH_ENGINE_WIDTH, height: searchEngineMenuHeight(payload) },
      payload,
    );
  }
  useEffect(() => {
    if (!searchEngineOpen) return;
    function handleOutsideClick(e: MouseEvent) {
      if (lockRef.current && !lockRef.current.contains(e.target as Node)) void hideOverlay();
    }
    document.addEventListener("click", handleOutsideClick);
    return () => document.removeEventListener("click", handleOutsideClick);
  }, [searchEngineOpen]);

  function openSitePermissions() {
    if (sitePermissionsOpen) {
      void hideOverlay();
      return;
    }
    if (!origin || !lockRef.current) return;
    const rect = lockRef.current.getBoundingClientRect();
    void showOverlay(
      SITE_PERMISSIONS_KIND,
      { left: rect.left, top: rect.bottom + OVERLAY_GAP_PX, width: SITE_PERMISSIONS_WIDTH, height: SITE_PERMISSIONS_HEIGHT },
      { origin, tabId: activeTabId, incognito: activeIncognito },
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
    if (!currentUrl || !canBookmark || activeIncognito) return;
    if (savedBookmark) {
      void removeBookmark(savedBookmark.url);
      return;
    }
    if (bookmarkAddOpen) {
      void hideOverlay();
      return;
    }
    openBookmarkAdd(currentUrl, currentTitle || domain || currentUrl);
  }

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
  }, []);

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
      focus: () => {
        inputRef.current?.focus();
        inputRef.current?.select();
      },
      toggleBookmark,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentUrl, currentTitle, bookmarked, canBookmark, domain, bookmarkAddOpen, activeIncognito, savedBookmark?.url],
  );

  function closeDropdown() {
    setDropdownOpen(false);
    setSelectedIndex(-1);
    suggestionSeqRef.current++;
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    void hideOverlay();
  }

  function fetchSuggestions(query: string) {
    const seq = ++suggestionSeqRef.current;
    void getSuggestions(query, activeTabId)
      .then((result) => {
        if (seq !== suggestionSeqRef.current) return;
        setSuggestions(result);
        setSelectedIndex(-1);
      })
      .catch(() => undefined);
  }

  useEffect(
    () => () => {
      suggestionSeqRef.current++;
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [],
  );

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    dropdownOpen,
    suggestions,
    selectedIndex,
    engineConfig.searchEngine,
    engineConfig.customSearchUrl,
    engineConfig.customEngines,
  ]);

  useEffect(() => {
    const unlisten = listen<{ url: string }>("address-suggestion-picked", (event) => {
      onSubmit(event.payload.url);
      closeDropdown();
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [onSubmit]);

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
    setSelectedIndex(-1);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => fetchSuggestions(next), DEBOUNCE_MS);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    const count = flatCount(suggestions);
    if (e.key === "Delete" && e.shiftKey) {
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
      const input = picked ?? (e.ctrlKey ? withDotCom(e.currentTarget.value) : e.currentTarget.value);
      if (e.altKey) {
        if (input.trim()) {
          if (isInternalPageUrl(input.trim())) {
            void emitTo(windowLabel(), "open-new-tab", { url: input.trim(), incognito: activeIncognito });
          } else {
            const { url, httpFallback } = resolveInput(
              input,
              engineConfig.searchEngine,
              engineConfig.customSearchUrl,
              engineConfig.customEngines,
            );
            const ready = httpFallback ? expectHttpFallback(url).catch(() => undefined) : Promise.resolve();
            void ready.then(() => emitTo(windowLabel(), "open-new-tab", { url, incognito: activeIncognito }));
          }
        }
        e.preventDefault();
        onChange(currentUrl && currentUrl !== NEW_TAB_URL ? currentUrl : "");
      } else {
        onSubmit(input);
      }
      closeDropdown();
      e.currentTarget.blur();
    } else if (e.key === "Escape") {
      onChange(currentUrl && currentUrl !== NEW_TAB_URL ? currentUrl : "");
      closeDropdown();
      e.currentTarget.blur();
    }
  }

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

  const openSiteInfoRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    openSiteInfoRef.current = openSitePermissions;
  });
  useEffect(() => {
    const unlisten = listen("open-site-info", () => window.setTimeout(() => openSiteInfoRef.current(), 80));
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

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
    setSuggestions(EMPTY_SUGGESTIONS);
    setSelectedIndex(-1);
    setDropdownOpen(true);
    fetchSuggestions(value);
  }

  function handleBlur(e: FocusEvent<HTMLInputElement>) {
    e.currentTarget.setSelectionRange(0, 0);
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
        onClick={isNewTab ? openSearchEngines : openSitePermissions}
        title={
          isNewTab
            ? t("Search engine")
            : securityState === "insecure"
              ? t("Not secure – connection isn't encrypted")
              : origin
                ? t("Site permissions")
                : undefined
        }
        style={{ background: "none", border: "none", cursor: origin || isNewTab ? "pointer" : "default", padding: 0 }}
        disabled={!origin && !isNewTab}
      >
        {securityState === "secure" && <Lock size={12} strokeWidth={2.25} />}
        {securityState === "insecure" && <TriangleAlert size={12} strokeWidth={2.25} />}
        {securityState === "neutral" && <Globe size={12} strokeWidth={2.25} />}
      </button>

      <div className={styles.field}>
      {!focused && value && (
        <div className={styles.display} aria-hidden="true">
          {settings.showFullUrl ? (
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
