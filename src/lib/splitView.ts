import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "./events";
import { clearSplitPanes, setSplitPanes, Settings, SplitPane, TabInfo } from "./tauriApi";
import { chromeHeightFor } from "./chromeMetrics";
import { useContentInsets } from "./contentInsets";
import { useResetOnChange } from "../hooks/useResetOnChange";

export type GridLayout = "1x1" | "2col" | "2row" | "2x2" | "1+2" | "1+3";

export interface FractionalRect {
  leftFrac: number;
  topFrac: number;
  widthFrac: number;
  heightFrac: number;
}

/** A draggable line between panes. `orientation: "v"` is a vertical line you
 * drag horizontally (splits left/right); `"h"` is horizontal, dragged
 * vertically (splits top/bottom). `rangeStart`/`rangeEnd` are fractions
 * along the *other* axis — how far the line extends, since e.g. "1+2"'s
 * divider between the two side panes only runs alongside the side column,
 * not the full width. `min`/`max` bound how far `splits[splitIndex]` can be
 * dragged. */
export interface DividerSpec {
  splitIndex: number;
  orientation: "v" | "h";
  rangeStart: number;
  rangeEnd: number;
  min: number;
  max: number;
}

export const GRID_PANE_COUNT: Record<GridLayout, number> = {
  "1x1": 1,
  "2col": 2,
  "2row": 2,
  "2x2": 4,
  "1+2": 3,
  "1+3": 4,
};

// What `splits` means depends on the layout — see computeRects/getDividers.
const DEFAULT_SPLITS: Record<GridLayout, number[]> = {
  "1x1": [],
  "2col": [0.5],
  "2row": [0.5],
  "2x2": [0.5, 0.5],
  "1+2": [0.6, 0.5],
  "1+3": [0.55, 1 / 3, 2 / 3],
};

const MARGIN = 0.08;

// Each occupied pane reserves this fraction of its *own* height for
// SplitPaneHeader.tsx's drag handle / title / unassign button — proportional
// to the pane rather than a fixed pixel amount so it stays sensible however
// large or small a pane ends up. The header itself is plain chrome (no
// clipping trick needed, same as the empty-pane picker), but the *native
// webview* has to be shrunk to leave room for it, hence this separate
// "content rect" the backend actually gets.
export const PANE_HEADER_FRAC = 0.045;

// Beyond the header, every side of a pane's content webview is inset by
// this many *physical-ish* pixels too. Native content webviews always paint
// on top of chrome regardless of CSS z-index, so a divider (or any other
// chrome element) sitting exactly on the pixel boundary between two panes
// can end up fully covered by one or both webviews' edges — Rust rounds
// their position/size to physical pixels while this file works in exact
// fractions, and that rounding direction isn't guaranteed to leave chrome
// any room to paint (or receive pointer events) right at the seam. This
// gutter guarantees a small strip of real chrome on every side so
// SplitDivider.tsx always has something to grab, however the rounding falls.
const PANE_GUTTER_PX = 4;

/** The sub-rect of `rect` a pane's content webview should actually occupy —
 * `rect` itself (unmodified) is what chrome uses to position the header/
 * pickers/dividers. `contentWidth`/`contentHeight` convert the fixed-pixel
 * gutter above into fractions (the axes aren't the same size, so the same
 * pixel amount is a different fraction on each). */
export function contentRectFor(
  rect: FractionalRect,
  contentWidth: number,
  contentHeight: number,
): FractionalRect {
  const gx = contentWidth > 0 ? PANE_GUTTER_PX / contentWidth : 0;
  const gy = contentHeight > 0 ? PANE_GUTTER_PX / contentHeight : 0;
  const top = rect.topFrac + rect.heightFrac * PANE_HEADER_FRAC + gy;
  const left = rect.leftFrac + gx;
  const right = rect.leftFrac + rect.widthFrac - gx;
  const bottom = rect.topFrac + rect.heightFrac - gy;
  return {
    leftFrac: left,
    topFrac: top,
    widthFrac: Math.max(right - left, 0),
    heightFrac: Math.max(bottom - top, 0),
  };
}

function computeRects(layout: GridLayout, splits: number[]): FractionalRect[] {
  switch (layout) {
    case "1x1":
      return [{ leftFrac: 0, topFrac: 0, widthFrac: 1, heightFrac: 1 }];
    case "2col": {
      const [s] = splits;
      return [
        { leftFrac: 0, topFrac: 0, widthFrac: s, heightFrac: 1 },
        { leftFrac: s, topFrac: 0, widthFrac: 1 - s, heightFrac: 1 },
      ];
    }
    case "2row": {
      const [s] = splits;
      return [
        { leftFrac: 0, topFrac: 0, widthFrac: 1, heightFrac: s },
        { leftFrac: 0, topFrac: s, widthFrac: 1, heightFrac: 1 - s },
      ];
    }
    case "2x2": {
      const [c, r] = splits;
      return [
        { leftFrac: 0, topFrac: 0, widthFrac: c, heightFrac: r },
        { leftFrac: c, topFrac: 0, widthFrac: 1 - c, heightFrac: r },
        { leftFrac: 0, topFrac: r, widthFrac: c, heightFrac: 1 - r },
        { leftFrac: c, topFrac: r, widthFrac: 1 - c, heightFrac: 1 - r },
      ];
    }
    case "1+2": {
      const [m, s] = splits;
      return [
        { leftFrac: 0, topFrac: 0, widthFrac: m, heightFrac: 1 },
        { leftFrac: m, topFrac: 0, widthFrac: 1 - m, heightFrac: s },
        { leftFrac: m, topFrac: s, widthFrac: 1 - m, heightFrac: 1 - s },
      ];
    }
    case "1+3": {
      const [m, s1, s2] = splits;
      return [
        { leftFrac: 0, topFrac: 0, widthFrac: m, heightFrac: 1 },
        { leftFrac: m, topFrac: 0, widthFrac: 1 - m, heightFrac: s1 },
        { leftFrac: m, topFrac: s1, widthFrac: 1 - m, heightFrac: s2 - s1 },
        { leftFrac: m, topFrac: s2, widthFrac: 1 - m, heightFrac: 1 - s2 },
      ];
    }
  }
}

function getDividers(layout: GridLayout, splits: number[]): DividerSpec[] {
  switch (layout) {
    case "1x1":
      return [];
    case "2col":
      return [{ splitIndex: 0, orientation: "v", rangeStart: 0, rangeEnd: 1, min: MARGIN, max: 1 - MARGIN }];
    case "2row":
      return [{ splitIndex: 0, orientation: "h", rangeStart: 0, rangeEnd: 1, min: MARGIN, max: 1 - MARGIN }];
    case "2x2":
      return [
        { splitIndex: 0, orientation: "v", rangeStart: 0, rangeEnd: 1, min: MARGIN, max: 1 - MARGIN },
        { splitIndex: 1, orientation: "h", rangeStart: 0, rangeEnd: 1, min: MARGIN, max: 1 - MARGIN },
      ];
    case "1+2": {
      const [m] = splits;
      return [
        { splitIndex: 0, orientation: "v", rangeStart: 0, rangeEnd: 1, min: MARGIN, max: 1 - MARGIN },
        { splitIndex: 1, orientation: "h", rangeStart: m, rangeEnd: 1, min: MARGIN, max: 1 - MARGIN },
      ];
    }
    case "1+3": {
      const [m, s1, s2] = splits;
      return [
        { splitIndex: 0, orientation: "v", rangeStart: 0, rangeEnd: 1, min: MARGIN, max: 1 - MARGIN },
        {
          splitIndex: 1,
          orientation: "h",
          rangeStart: m,
          rangeEnd: 1,
          min: MARGIN / 2,
          max: s2 - MARGIN / 2,
        },
        {
          splitIndex: 2,
          orientation: "h",
          rangeStart: m,
          rangeEnd: 1,
          min: s1 + MARGIN / 2,
          max: 1 - MARGIN / 2,
        },
      ];
    }
  }
}

/**
 * Owns the split-view grid layout, which tab (if any) is assigned to each
 * pane, and each layout's adjustable divider position(s). "1x1" is the
 * normal single-tab view — the existing switch_tab-driven display already
 * handles that, so this hook only ever calls setSplitPanes/clearSplitPanes
 * for anything past it. Panes without an assigned tab just aren't sent to
 * the backend; App.tsx renders a "choose a tab" picker over that rect
 * instead (chrome shows through there since no content webview covers it).
 */
export function useSplitView(tabs: TabInfo[], activeTabId: string | null, settings: Settings) {
  const [layout, setLayoutState] = useState<GridLayout>("1x1");
  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);
  const [paneTabIds, setPaneTabIds] = useState<(string | null)[]>([null]);
  const [splits, setSplits] = useState<number[]>([]);
  // For contentRectFor's pixel gutter — needs the actual window size to
  // convert a fixed pixel amount into fractions, but this hook otherwise
  // only deals in fractions.
  const [windowSize, setWindowSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  useEffect(() => {
    function handleResize() {
      setWindowSize({ width: window.innerWidth, height: window.innerHeight });
    }
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  // Must match App.tsx's own sidebarInset/contentWidth (and, transitively,
  // Rust's layout_metrics in src-tauri/src/state/browser_state.rs) — this
  // used to just be `windowSize.width` with the horizontal-only
  // CHROME_HEIGHT_PX constant for height, which silently assumed there's no
  // vertical sidebar and always a titlebar row. That happened to be correct
  // in horizontal mode (sidebar inset is 0 there) but left every pane
  // fraction sent to Rust computed against the wrong content box in
  // vertical mode, off by exactly the sidebar's width and the titlebar's
  // height.
  //
  // The reading and Insight panels are the other half of the same story:
  // `content_size` in Rust subtracts whichever is open from the width it
  // hands the content webviews, and App.tsx subtracts them from the width it
  // draws the pane chrome against, but this hook did not — so with a panel
  // open the pixel gutter below was converted against a box up to 440px
  // wider than the real one and came out proportionally too small.
  const sidebarInset = settings.tabLayout !== "vertical" ? 0 : settings.sidebarWidth;
  const { right: panelInset, left: leftInset, bottom: bottomInset } = useContentInsets();
  const contentWidth = Math.max(windowSize.width - sidebarInset - leftInset - panelInset, 0);
  const contentHeight = Math.max(windowSize.height - chromeHeightFor(settings.tabLayout, {
      showBookmarksBar: settings.showBookmarksBar,
      compactUi: settings.compactUi,
    }) - bottomInset, 0);

  const setLayout = useCallback(
    (next: GridLayout) => {
      // Picking the layout already in use is not a request to start it over:
      // it used to put every divider the person had dragged back to default.
      if (next === layoutRef.current) return;
      setLayoutState(next);
      setSplits(DEFAULT_SPLITS[next]);
      if (next === "1x1") {
        setPaneTabIds([null]);
        void clearSplitPanes();
        return;
      }
      const count = GRID_PANE_COUNT[next];
      // Prefill from whatever's already assigned/active so switching grids
      // doesn't throw away a layout the user just set up.
      setPaneTabIds((prev) => {
        const filled = [...prev];
        while (filled.length < count) filled.push(null);
        filled.length = count;
        if (!filled[0]) filled[0] = activeTabId;
        return filled;
      });
    },
    [activeTabId],
  );

  // `fromPaneIndex` distinguishes a drag that started on another pane's own
  // header (SplitPaneHeader.tsx) from one that started in the tab bar: for
  // the former, whatever tab currently occupies `index` swaps into
  // `fromPaneIndex` instead of just being displaced out of the split
  // entirely — dragging Wikipedia's pane onto YouTube's pane exchanges them.
  const assignPane = useCallback((index: number, tabId: string, fromPaneIndex?: number) => {
    setPaneTabIds((prev) => {
      const next = [...prev];
      if (fromPaneIndex !== undefined && fromPaneIndex !== index) {
        const displaced = next[index];
        next[index] = tabId;
        next[fromPaneIndex] = displaced;
      } else {
        // A tab already in another pane moves here rather than appearing in
        // two: one webview cannot stand in two places, so one of the panes
        // was left blank. Whatever was here takes its old place.
        const elsewhere = next.indexOf(tabId);
        if (elsewhere !== -1 && elsewhere !== index) next[elsewhere] = next[index];
        next[index] = tabId;
      }
      return next;
    });
  }, []);

  const unassignPane = useCallback((index: number) => {
    setPaneTabIds((prev) => {
      const next = [...prev];
      next[index] = null;
      return next;
    });
  }, []);

  const setSplitValue = useCallback((splitIndex: number, value: number) => {
    setSplits((prev) => {
      const next = [...prev];
      next[splitIndex] = value;
      return next;
    });
  }, []);

  const paneRects = useMemo(() => computeRects(layout, splits), [layout, splits]);
  const dividers = useMemo(() => getDividers(layout, splits), [layout, splits]);

  // Push to the backend whenever the assignment or the pane sizes actually
  // change. Panes still waiting for a tab are simply omitted —
  // set_split_panes hides every tab not named in the list, so an unassigned
  // pane just shows chrome (where App.tsx renders the picker) until one is
  // chosen.
  //
  // Also re-applies whenever `activeTabId` changes even though it's not used
  // in the body: clicking a tab in the tab bar still goes through the normal
  // switch_tab (it has no idea split view exists), which shows only that one
  // tab and hides every other — including the other panes. Reapplying the
  // same panes here immediately after undoes that, so a plain tab click
  // doesn't visually collapse the split back to one pane.
  //
  // Coalesced to at most one `set_split_panes` IPC call per animation frame
  // (rafIdRef), rather than one per render. SplitDivider.tsx calls
  // setSplitValue on every native `pointermove` while dragging, which can
  // fire far more often than the display repaints — firing the (async,
  // native-window-repositioning) IPC call directly on every one of those
  // queued up faster than Rust could apply them, so the actual content
  // webviews visibly lagged behind the divider by however deep that backlog
  // got. Only ever scheduling one pending frame, always with the *latest*
  // pane rects (pendingPanesRef), drops every intermediate position that
  // never would have been visible anyway and keeps the native webviews
  // tracking the pointer at the same rate as the chrome repaints.
  const pendingPanesRef = useRef<SplitPane[] | null>(null);
  const rafIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (layout === "1x1") return;
    const panes: SplitPane[] = paneTabIds
      .map((tabId, i) =>
        tabId ? { tabId, ...contentRectFor(paneRects[i], contentWidth, contentHeight) } : null,
      )
      .filter((p): p is SplitPane => p !== null);

    pendingPanesRef.current = panes;
    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        if (pendingPanesRef.current) void setSplitPanes(pendingPanesRef.current);
      });
    }
  }, [layout, paneTabIds, paneRects, activeTabId, contentWidth, contentHeight]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
    };
  }, []);

  // Drop any pane assignment pointing at a tab that's since been closed.
  //
  // Done as the render notices the tab set changing rather than afterwards: a
  // pane pointing at a tab that no longer exists is asked to position a
  // webview that isn't there, and one frame of that is one too many.
  //
  // Keyed on the ids themselves, not the `tabs` array: that array is rebuilt
  // on every `tab-updated` event — every navigation, title change and
  // loading flicker — and `useResetOnChange` compares by identity, so
  // passing it made this hook (and with it all of App, which calls it)
  // render twice for each of those instead of once. The joined ids change
  // only when a tab actually opens or closes, which is the question being
  // asked here.
  useResetOnChange(tabs.map((t) => t.id).join(","), () => {
    const openIds = new Set(tabs.map((t) => t.id));
    setPaneTabIds((prev) => {
      // `prev` unchanged when nothing was closed: a fresh array here would
      // re-run every consumer of the pane layout on each navigation.
      if (!prev.some((id) => id && !openIds.has(id))) return prev;
      return prev.map((id) => (id && openIds.has(id) ? id : null));
    });
  });

  // A tab brought to the front that is in none of the panes takes the pane
  // the previous one was in — or an empty one — as in other browsers' split screens.
  // Without this it became the active tab (the address bar, back, reload all
  // acted on it) while `set_split_panes` above hid it again straight away,
  // leaving the panes on screen and the tab being driven invisible.
  const [lastActiveId, setLastActiveId] = useState(activeTabId);
  if (lastActiveId !== activeTabId) {
    setLastActiveId(activeTabId);
    if (layout !== "1x1" && activeTabId && !paneTabIds.includes(activeTabId)) {
      setPaneTabIds((prev) => {
        const next = [...prev];
        let index = lastActiveId ? next.indexOf(lastActiveId) : -1;
        if (index === -1) index = next.indexOf(null);
        if (index === -1) index = 0;
        next[index] = activeTabId;
        return next;
      });
    }
  }

  // The grid picker (src/overlay/panels/GridPickerPanel.tsx) lives in the
  // overlay webview and can't call setLayout directly.
  useEffect(() => {
    const unlisten = listen<GridLayout>("set-grid-layout", (event) => setLayout(event.payload));
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [setLayout]);

  return {
    layout,
    paneTabIds,
    paneRects,
    dividers,
    splits,
    setLayout,
    assignPane,
    unassignPane,
    setSplitValue,
  };
}
