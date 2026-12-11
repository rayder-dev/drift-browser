import { describe, expect, it } from "vitest";
import { errorPageTarget, errorPageUrl } from "../../shared/internalPages";
import { describeNetError, isDroppedConnection, isProceedableCert, isProceedableCertEvent, offersGame, showsGameAlways } from "./describe";
import { renderErrorPage } from "./render";
import { tr } from "./text";

const options = (over: Partial<Parameters<typeof renderErrorPage>[0]> = {}) => ({
  url: "https://example.com/a?b=1",
  failure: describeNetError("ERR_NAME_NOT_RESOLVED"),
  code: "ERR_NAME_NOT_RESOLVED",
  russian: false,
  best: 0,
  sound: false,
  palette: null,
  nonce: "abc",
  logo: "",
  ...over,
});

describe("the words for a failure", () => {
  it("name the common failures plainly", () => {
    expect(describeNetError("ERR_NAME_NOT_RESOLVED").title).toBe("This site can't be found");
    expect(describeNetError("ERR_INTERNET_DISCONNECTED").icon).toBe("offline");
    expect(describeNetError("ERR_CONNECTION_TIMED_OUT").icon).toBe("timeout");
    expect(describeNetError("ERR_CERT_DATE_INVALID").icon).toBe("certificate");
  });

  it("fall back to a general page for a code that is not known, and to the right family for a prefix", () => {
    expect(describeNetError("ERR_SOMETHING_NEW").title).toBe("This page didn't load");
    expect(describeNetError("ERR_SSL_VERSION_OR_CIPHER_MISMATCH").title).toBe("This site can't provide a secure connection");
    expect(describeNetError("ERR_CERT_WEAK_KEY").title).toBe("This site's security certificate isn't valid");
  });

  it("offer 'open anyway' for an expired, unknown or mismatched certificate and never for a revoked one", () => {
    expect(isProceedableCert("ERR_CERT_DATE_INVALID")).toBe(true);
    expect(isProceedableCert("ERR_CERT_AUTHORITY_INVALID")).toBe(true);
    expect(isProceedableCert("ERR_CERT_COMMON_NAME_INVALID")).toBe(true);
    expect(isProceedableCert("ERR_CERT_REVOKED")).toBe(false);
    expect(isProceedableCertEvent("net::ERR_CERT_DATE_INVALID")).toBe(true);
    expect(isProceedableCertEvent("net::ERR_CERT_REVOKED")).toBe(false);
  });

  it("put the game on every failure to reach a site, and not on a certificate warning or a crash", () => {
    expect(offersGame("offline") && showsGameAlways("offline")).toBe(true);
    expect(offersGame("notFound")).toBe(true);
    expect(showsGameAlways("notFound")).toBe(true);
    expect(offersGame("certificate")).toBe(false);
    expect(offersGame("crashed")).toBe(false);
  });

  it("retry a reset or aborted connection and nothing else", () => {
    expect(isDroppedConnection("ERR_CONNECTION_RESET")).toBe(true);
    expect(isDroppedConnection("ERR_CONNECTION_ABORTED")).toBe(true);
    expect(isDroppedConnection("ERR_NAME_NOT_RESOLVED")).toBe(false);
  });
});

describe("the Russian wording", () => {
  it("is there for every sentence of every failure", () => {
    for (const code of ["ERR_NAME_NOT_RESOLVED", "ERR_INTERNET_DISCONNECTED", "ERR_CERT_DATE_INVALID", "ERR_TOO_MANY_REDIRECTS", "ERR_UNSAFE_PORT", "ERR_EMPTY_RESPONSE", "ERR_X"]) {
      const f = describeNetError(code);
      for (const en of [f.title, f.detail, f.label]) expect(tr(true, en), `${code}: ${en}`).not.toBe(en);
    }
    expect(tr(true, "Try again")).toBe("Попробовать снова");
    expect(tr(false, "Try again")).toBe("Try again");
  });
});

describe("the error page", () => {
  it("shows the failure, the address and the two buttons", () => {
    const html = renderErrorPage(options());
    expect(html).toContain("This site can&#39;t be found");
    expect(html).toContain("https://example.com/a?b=1");
    expect(html).toContain('id="retry"');
    expect(html).toContain('id="back"');
    expect(html).toContain("ERR_NAME_NOT_RESOLVED");
  });

  it("is in Russian when asked", () => {
    const html = renderErrorPage(options({ russian: true }));
    expect(html).toContain("Сайт не найден");
    expect(html).toContain("Попробовать снова");
  });

  it("cannot be broken out of by the address it is for", () => {
    const html = renderErrorPage(options({ url: 'https://x.test/</script><script>alert(1)</script>"><img src=x onerror=alert(2)>' }));
    expect(html).not.toContain("</script><script>alert(1)");
    expect(html).not.toContain("<img src=x onerror");
    expect(html).toContain("\\u003c/script>");
  });

  it("carries the nonce on every script and has the game only where it belongs", () => {
    const offline = renderErrorPage(options({ failure: describeNetError("ERR_INTERNET_DISCONNECTED"), code: "ERR_INTERNET_DISCONNECTED", best: 7, sound: true }));
    expect(offline).toContain('<canvas id="game"');
    expect(offline).toContain('data-saved-best="7"');
    expect(offline).toContain('data-sound="1"');
    expect((offline.match(/<script/g) ?? []).length).toBe((offline.match(/<script nonce="abc"/g) ?? []).length);
    expect(renderErrorPage(options({ failure: describeNetError("ERR_CERT_REVOKED"), code: "ERR_CERT_REVOKED" }))).not.toContain('id="game"');
  });

  it("offers 'open anyway' only for the certificate problems that allow it", () => {
    const expired = renderErrorPage(options({ failure: describeNetError("ERR_CERT_DATE_INVALID"), code: "ERR_CERT_DATE_INVALID" }));
    const revoked = renderErrorPage(options({ failure: describeNetError("ERR_CERT_REVOKED"), code: "ERR_CERT_REVOKED" }));
    expect(expired).toContain('id="proceed"');
    expect(revoked).not.toContain('id="proceed"');
  });
});

describe("the error page's address", () => {
  it("carries the failed address, and gives it back", () => {
    const url = errorPageUrl("https://example.com/a b?x=1&y=2", "ERR_NAME_NOT_RESOLVED");
    expect(errorPageTarget(url)).toEqual({ url: "https://example.com/a b?x=1&y=2", code: "ERR_NAME_NOT_RESOLVED", kind: "net" });
    expect(errorPageTarget(errorPageUrl("https://example.com/", "", "crash"))?.kind).toBe("crash");
  });

  it("is not made of anything but a web address and a plain error name", () => {
    expect(errorPageTarget("drift-app://app/error.html?u=javascript:alert(1)")).toBeNull();
    expect(errorPageTarget("drift-app://app/error.html")).toBeNull();
    expect(errorPageTarget("drift-app://app/settings.html?u=https://example.com")).toBeNull();
    expect(errorPageTarget(errorPageUrl("https://example.com/", "bad code<script>"))?.code).toBe("");
  });
});
