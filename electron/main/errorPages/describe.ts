export type Icon = "notFound" | "offline" | "refused" | "timeout" | "interrupted" | "certificate" | "redirects" | "proxy" | "crashed" | "generic";

export interface Failure {
  title: string;
  detail: string;
  label: string;
  icon: Icon;
}

const NOT_FOUND: Failure = {
  title: "This site can't be found",
  detail: "No server answers to that address. Check the spelling, or the site may no longer exist.",
  label: "Address not found",
  icon: "notFound",
};
const REFUSED: Failure = {
  title: "This site can't be reached",
  detail: "The server refused the connection. It may be down, or something on your network is blocking it.",
  label: "Connection refused",
  icon: "refused",
};
const UNREACHABLE: Failure = {
  title: "This site can't be reached",
  detail: "There was no route to the server at all. It may be down, or the address leads nowhere from your network.",
  label: "Server unreachable",
  icon: "refused",
};
const TIMED_OUT: Failure = {
  title: "This site took too long to answer",
  detail: "The connection was open but nothing came back in time. The server may be overloaded.",
  label: "Timed out",
  icon: "timeout",
};
const OFFLINE: Failure = {
  title: "You appear to be offline",
  detail: "There's no working network connection right now. Check your Wi-Fi or cable and try again.",
  label: "No connection",
  icon: "offline",
};
const RESET: Failure = {
  title: "The connection was interrupted",
  detail: "The server closed the connection before the page finished loading.",
  label: "Connection reset",
  icon: "interrupted",
};
const ABORTED: Failure = {
  title: "The connection was cut off",
  detail: "Something stopped the connection partway through – often a firewall, an antivirus or a VPN.",
  label: "Connection aborted",
  icon: "interrupted",
};
const CERT_INVALID: Failure = {
  title: "This site's security certificate isn't valid",
  detail: "Drift couldn't verify that this is the real site, so the connection was stopped before any data was sent. If this is the site of a Russian bank or of Gosuslugi, it may need the Ministry of Digital Development's root certificate – it is installed in Windows from the Gosuslugi portal.",
  label: "Certificate not trusted",
  icon: "certificate",
};
const CERT_EXPIRED: Failure = {
  title: "This site's security certificate has expired",
  detail: "It was only valid until a date that has passed, so Drift can't confirm this is the real site. If your computer's clock is wrong, correct it and try again.",
  label: "Certificate expired",
  icon: "certificate",
};
const CERT_REVOKED: Failure = {
  title: "This site's security certificate was revoked",
  detail: "The authority that issued it has withdrawn it, so it can no longer be trusted. Nothing was sent.",
  label: "Certificate revoked",
  icon: "certificate",
};
const CERT_WRONG_NAME: Failure = {
  title: "This certificate belongs to a different site",
  detail: "The site presented a certificate made out to another address. Someone may be pretending to be it, so the connection was stopped.",
  label: "Wrong certificate",
  icon: "certificate",
};
const SSL: Failure = {
  title: "This site can't provide a secure connection",
  detail: "It uses encryption that is outdated or broken, so Drift couldn't set up a safe connection to it. Nothing was sent.",
  label: "Secure connection failed",
  icon: "certificate",
};
const EMPTY: Failure = {
  title: "This site sent nothing back",
  detail: "The server accepted the connection, then closed it without sending a page. The problem is most likely on the site's side.",
  label: "Empty response",
  icon: "interrupted",
};
const BROKEN: Failure = {
  title: "The site sent a broken response",
  detail: "What came back couldn't be read as a page. This is most likely a fault on the site's side.",
  label: "Invalid response",
  icon: "generic",
};
const REDIRECTS: Failure = {
  title: "This site redirected too many times",
  detail: "The address kept pointing somewhere else without ever arriving. Clearing this site's cookies often fixes it.",
  label: "Redirect loop",
  icon: "redirects",
};
const PROXY_SIGN_IN: Failure = {
  title: "Your proxy needs a sign-in",
  detail: "The network proxy asked for credentials before letting this request through.",
  label: "Proxy sign-in required",
  icon: "proxy",
};
const PROXY_DOWN: Failure = {
  title: "Can't connect through your proxy or VPN",
  detail: "The proxy or VPN set up on this computer isn't answering. Check that it's running, or switch it off and try again.",
  label: "Proxy unavailable",
  icon: "proxy",
};
const NETWORK_CHANGED: Failure = {
  title: "Your network changed",
  detail: "The connection switched networks while the page was loading. Trying again usually works.",
  label: "Network changed",
  icon: "offline",
};
const SIGN_IN: Failure = {
  title: "This site needs you to sign in",
  detail: "It asked for a username and password before it would show the page.",
  label: "Sign-in required",
  icon: "proxy",
};
const UNEXPECTED: Failure = {
  title: "Something unexpected went wrong",
  detail: "The page stopped loading for a reason the engine didn't explain. Trying again often works.",
  label: "Unexpected error",
  icon: "generic",
};
const GENERIC: Failure = {
  title: "This page didn't load",
  detail: "Something went wrong on the way to this site. Trying again often works.",
  label: "Load failed",
  icon: "generic",
};
const BAD_ADDRESS: Failure = {
  title: "This address isn't valid",
  detail: "It isn't written the way a web address should be. Check it for typos.",
  label: "Invalid address",
  icon: "notFound",
};
const NO_ACCESS: Failure = {
  title: "Drift can't open this file",
  detail: "Windows didn't allow access to it.",
  label: "Access denied",
  icon: "proxy",
};

export const CRASHED: Failure = {
  title: "This page stopped running",
  detail: "The process drawing this tab exited unexpectedly, so the page is gone. Reloading usually brings it straight back.",
  label: "Renderer stopped",
  icon: "crashed",
};

const BY_CODE: Record<string, Failure> = {
  ERR_NAME_NOT_RESOLVED: NOT_FOUND,
  ERR_NAME_RESOLUTION_FAILED: NOT_FOUND,
  ERR_CONNECTION_REFUSED: REFUSED,
  ERR_CONNECTION_FAILED: UNREACHABLE,
  ERR_CONNECTION_TIMED_OUT: TIMED_OUT,
  ERR_TIMED_OUT: TIMED_OUT,
  ERR_INTERNET_DISCONNECTED: OFFLINE,
  ERR_CONNECTION_RESET: RESET,
  ERR_CONNECTION_CLOSED: RESET,
  ERR_CONNECTION_ABORTED: ABORTED,
  ERR_CERT_DATE_INVALID: CERT_EXPIRED,
  ERR_CERT_REVOKED: CERT_REVOKED,
  ERR_CERT_COMMON_NAME_INVALID: CERT_WRONG_NAME,
  ERR_BAD_SSL_CLIENT_AUTH_CERT: SSL,
  ERR_EMPTY_RESPONSE: EMPTY,
  ERR_TOO_MANY_REDIRECTS: REDIRECTS,
  ERR_PROXY_AUTH_REQUESTED: PROXY_SIGN_IN,
  ERR_TUNNEL_CONNECTION_FAILED: PROXY_DOWN,
  ERR_NETWORK_CHANGED: NETWORK_CHANGED,
  ERR_NETWORK_IO_SUSPENDED: NETWORK_CHANGED,
  ERR_INVALID_AUTH_CREDENTIALS: SIGN_IN,
  ERR_UNEXPECTED: UNEXPECTED,
  ERR_ADDRESS_INVALID: BAD_ADDRESS,
  ERR_INVALID_URL: BAD_ADDRESS,
  ERR_DISALLOWED_URL_SCHEME: BAD_ADDRESS,
  ERR_ACCESS_DENIED: NO_ACCESS,
  ERR_FILE_ACCESS_DENIED: NO_ACCESS,
  ERR_UNSAFE_PORT: {
    title: "This port is blocked",
    detail: "Drift doesn't open addresses on this port: it's reserved for other kinds of services, and letting pages reach it could be misused.",
    label: "Port not allowed",
    icon: "proxy",
  },
  ERR_FILE_NOT_FOUND: {
    title: "This file can't be found",
    detail: "There's no file at that location. It may have been moved, renamed or deleted.",
    label: "File not found",
    icon: "notFound",
  },
  ERR_BLOCKED_BY_ADMINISTRATOR: {
    title: "Your administrator has blocked this page",
    detail: "A policy set on this computer or network doesn't allow opening it.",
    label: "Blocked by policy",
    icon: "proxy",
  },
  ERR_BLOCKED_BY_RESPONSE: {
    title: "This page refused to open here",
    detail: "The site asked browsers not to show this page this way, so Drift didn't.",
    label: "Refused by the site",
    icon: "generic",
  },
  ERR_CACHE_MISS: {
    title: "This page needs your form sent again",
    detail: "It came from a form you submitted, and Drift does not keep what was sent. Trying again opens the address without it, so the page may come up empty. To send the form again, go back to it.",
    label: "Form resubmission",
    icon: "redirects",
  },
  ERR_ADDRESS_UNREACHABLE: {
    title: "This address can't be reached",
    detail: "Nothing on your network leads to it. Check your connection, or whether the address is right.",
    label: "Address unreachable",
    icon: "refused",
  },
};

const BROKEN_RESPONSE = new Set([
  "ERR_INVALID_RESPONSE",
  "ERR_INVALID_HTTP_RESPONSE",
  "ERR_CONTENT_DECODING_FAILED",
  "ERR_CONTENT_LENGTH_MISMATCH",
  "ERR_INCOMPLETE_CHUNKED_ENCODING",
  "ERR_HTTP2_PROTOCOL_ERROR",
  "ERR_QUIC_PROTOCOL_ERROR",
  "ERR_RESPONSE_HEADERS_TOO_BIG",
  "ERR_RESPONSE_HEADERS_MULTIPLE_CONTENT_LENGTH",
  "ERR_RESPONSE_HEADERS_MULTIPLE_LOCATION",
]);

export function describeNetError(code: string): Failure {
  const known = BY_CODE[code];
  if (known) return known;
  if (BROKEN_RESPONSE.has(code)) return BROKEN;
  if (code.startsWith("ERR_SSL_")) return SSL;
  if (code.startsWith("ERR_CERT_")) return CERT_INVALID;
  if (code.startsWith("ERR_PROXY_")) return PROXY_DOWN;
  return GENERIC;
}

export function isProceedableCert(code: string): boolean {
  return code === "ERR_CERT_DATE_INVALID" || code === "ERR_CERT_AUTHORITY_INVALID" || code === "ERR_CERT_COMMON_NAME_INVALID";
}

export function isProceedableCertEvent(error: string): boolean {
  return isProceedableCert(error.replace(/^net::/, ""));
}

export const isDanger = (icon: Icon): boolean => icon === "certificate" || icon === "crashed";

export const offersGame = (icon: Icon): boolean => ["offline", "notFound", "refused", "timeout", "interrupted", "proxy", "generic"].includes(icon);

export const showsGameAlways = (icon: Icon): boolean => ["offline", "notFound", "refused", "interrupted", "timeout", "proxy", "generic"].includes(icon);

export const isDroppedConnection = (code: string): boolean => code === "ERR_CONNECTION_RESET" || code === "ERR_CONNECTION_ABORTED";
