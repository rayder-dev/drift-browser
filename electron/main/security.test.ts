import { describe, expect, it } from "vitest";
import type { WebContents } from "electron";
import { lockTabNavigation, lockUiNavigation, requestFromWebPage } from "./security";
import { externalScheme } from "./lib/externalLinks";

const req = (headers: Record<string, string>, referrer = "") => ({ headers: new Headers(headers), referrer });

describe("requestFromWebPage", () => {
  it("is a web page when its referrer or its origin is an http(s) address", () => {
    expect(requestFromWebPage(req({}, "https://evil.example/page"))).toBe(true);
    expect(requestFromWebPage(req({ referer: "http://evil.example/" }))).toBe(true);
    expect(requestFromWebPage(req({ origin: "https://evil.example" }))).toBe(true);
  });

  it("is not one for the browser's own pages, or when nothing is said", () => {
    expect(requestFromWebPage(req({}, "drift-app://app/settings.html"))).toBe(false);
    expect(requestFromWebPage(req({ origin: "drift-app://app" }))).toBe(false);
    expect(requestFromWebPage(req({}))).toBe(false);
    expect(requestFromWebPage(req({ origin: "null" }))).toBe(false);
  });

  it("does not trip over an address it cannot read", () => {
    expect(requestFromWebPage(req({ referer: "not a url" }, "also not"))).toBe(false);
  });
});

describe("lockTabNavigation", () => {
  type OpenHandler = (d: { url: string; disposition: string; features: string }) => { action: string };
  const tabWith = (popup?: { icon?: string }) => {
    let handler: OpenHandler = () => ({ action: "allow" });
    const wc = { on: () => wc, setWindowOpenHandler: (h: OpenHandler) => void (handler = h) } as unknown as WebContents;
    const opened: { url: string; background: boolean }[] = [];
    lockTabNavigation(wc, (url, background) => opened.push({ url, background }), popup);
    return { open: (url: string, disposition: string, features = "") => handler({ url, disposition, features }), opened };
  };

  it("lets a window the page sized itself open as a popup that keeps its opener, and Shift+click stay a tab", () => {
    const tab = tabWith({});
    expect(tab.open("https://accounts.example/signin", "new-window", "width=500,height=600").action).toBe("allow");
    expect(tab.open("https://b.example/", "new-window").action).toBe("deny");
    expect(tab.opened).toEqual([{ url: "https://b.example/", background: false }]);
    const plain = tabWith();
    expect(plain.open("https://accounts.example/signin", "new-window", "width=500").action).toBe("deny");
    expect(plain.opened).toHaveLength(1);
  });

  it("opens a link the person sent behind the current tab in the background, the rest in front", () => {
    const tab = tabWith();
    expect(tab.open("https://a.example/", "background-tab").action).toBe("deny");
    tab.open("https://b.example/", "foreground-tab");
    tab.open("https://c.example/", "new-window");
    expect(tab.opened).toEqual([
      { url: "https://a.example/", background: true },
      { url: "https://b.example/", background: false },
      { url: "https://c.example/", background: false },
    ]);
  });

  it("opens nothing a tab may not show", () => {
    const tab = tabWith();
    tab.open("file:///C:/Windows/win.ini", "foreground-tab");
    tab.open("javascript:alert(1)", "background-tab");
    expect(tab.opened).toEqual([]);
  });

  it("offers a mail or messenger link to another program, never a scheme that runs things", () => {
    const external: string[] = [];
    let navigate: (e: { preventDefault(): void }, url: string) => void = () => undefined;
    let handler: OpenHandler = () => ({ action: "allow" });
    const wc = {
      on: (name: string, fn: typeof navigate) => {
        if (name === "will-navigate") navigate = fn;
        return wc;
      },
      setWindowOpenHandler: (h: OpenHandler) => void (handler = h),
    } as unknown as WebContents;
    lockTabNavigation(wc, () => undefined, { external: (u) => external.push(u) });
    let prevented = 0;
    const event = { preventDefault: () => void prevented++ };
    navigate(event, "mailto:hi@example.com");
    navigate(event, "ms-msdt:/id PCWDiagnostic");
    navigate(event, "javascript:alert(1)");
    expect(handler({ url: "tg://resolve?domain=x", disposition: "foreground-tab", features: "" }).action).toBe("deny");
    expect(handler({ url: "search-ms:query=x", disposition: "foreground-tab", features: "" }).action).toBe("deny");
    expect(prevented).toBe(3);
    expect(external).toEqual(["mailto:hi@example.com", "tg://resolve?domain=x"]);
  });
});

describe("externalScheme", () => {
  it("knows mail, phone and messenger links, in any case, and nothing else", () => {
    expect(externalScheme("MAILTO:a@b.c")).toBe("mailto");
    expect(externalScheme("magnet:?xt=urn:btih:x")).toBe("magnet");
    for (const bad of ["ms-msdt:x", "search-ms:x", "steam://run/1", "file:///C:/x", "javascript:1", "vbscript:x", "https://a.test", "not a url"]) expect(externalScheme(bad), bad).toBeNull();
  });
});

describe("lockUiNavigation", () => {
  type Navigate = (e: { preventDefault(): void }, url: string) => void;
  type OpenHandler = (d: { url: string; disposition: string }) => { action: string };
  const page = (url: string, withWeb: boolean) => {
    let navigate: Navigate = () => undefined;
    let open: OpenHandler = () => ({ action: "allow" });
    const wc = {
      on: (event: string, fn: Navigate) => {
        if (event === "will-navigate") navigate = fn;
        return wc;
      },
      getURL: () => url,
      setWindowOpenHandler: (fn: OpenHandler) => void (open = fn),
    } as unknown as WebContents;
    const went: string[] = [];
    const tabs: { url: string; background: boolean }[] = [];
    lockUiNavigation(wc, withWeb ? { open: (u) => went.push(u), openInTab: (u, background) => tabs.push({ url: u, background }) } : undefined);
    const go = (target: string) => {
      let refused = false;
      navigate({ preventDefault: () => void (refused = true) }, target);
      return refused;
    };
    return { go, open, went, tabs };
  };

  it("hands a link to a website on to the tab, and still refuses it for the page itself", () => {
    const p = page("drift-app://app/history.html", true);
    expect(p.go("https://example.com/a")).toBe(true);
    expect(p.went).toEqual(["https://example.com/a"]);
    expect(p.open({ url: "https://example.com/b", disposition: "background-tab" })).toEqual({ action: "deny" });
    expect(p.tabs).toEqual([{ url: "https://example.com/b", background: true }]);
  });

  it("passes on nothing that is not a website", () => {
    const p = page("drift-app://app/history.html", true);
    for (const url of ["javascript:alert(1)", "file:///C:/x", "about:gpu", "drift-app://app/other.html"]) expect(p.go(url)).toBe(true);
    p.open({ url: "javascript:alert(1)", disposition: "foreground-tab" });
    expect(p.went).toEqual([]);
    expect(p.tabs).toEqual([]);
  });

  it("without a tab to hand to (the window's own interface) leaves every outside address refused", () => {
    const p = page("drift-app://app/index.html", false);
    expect(p.go("https://example.com/")).toBe(true);
    p.open({ url: "https://example.com/", disposition: "foreground-tab" });
    expect(p.tabs).toEqual([]);
  });
});
