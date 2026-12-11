export const LAUNCH_FLAG = "--app=";

export type LaunchTarget = { kind: "app"; url: string } | { kind: "page"; url: string };

export function isNavigableFromOutside(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname !== "";
  } catch {
    return false;
  }
}

const unquote = (s: string) => s.replace(/^"+|"+$/g, "");

export function parseLaunch(argv: readonly string[]): LaunchTarget | null {
  let page: string | null = null;
  for (const arg of argv.slice(1)) {
    if (arg.startsWith(LAUNCH_FLAG)) {
      const url = unquote(arg.slice(LAUNCH_FLAG.length));
      if (isNavigableFromOutside(url)) return { kind: "app", url };
      console.warn("ignoring --app with an unsupported URL:", url);
      continue;
    }
    if (arg.startsWith("-") || page !== null) continue;
    const candidate = unquote(arg);
    if (isNavigableFromOutside(candidate)) page = candidate;
    else if (candidate !== ".") console.warn("ignoring a command-line argument that is not a web address:", candidate);
  }
  return page === null ? null : { kind: "page", url: page };
}
