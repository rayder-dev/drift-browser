// Port of src-tauri/src/launch.rs: what this process was asked to open, read off its command line.
//
// Two things arrive this way and mean different things:
//   --app=<url>  a desktop shortcut made by "Open site as an app": the site gets a window of its own
//                and the browser stays out of the way;
//   <url>        the system handing this browser a link somebody clicked in another application, or an
//                .html file they double-clicked (what being the default browser promises the OS).
// The same line is read twice: at startup for a cold launch, and in the second-instance handler for every
// launch after that (the second process exits and hands its arguments to the one already running).

export const LAUNCH_FLAG = "--app=";

export type LaunchTarget = { kind: "app"; url: string } | { kind: "page"; url: string };

/**
 * A web address a command line may name. The arguments come from outside the browser entirely (another
 * application's idea of a link, a shortcut somebody planted) and the value ends up being navigated to, so
 * only http and https pass: no file:, javascript:, data:, and none of the browser's own internal pages.
 */
export function isNavigableFromOutside(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname !== "";
  } catch {
    return false;
  }
}

const unquote = (s: string) => s.replace(/^"+|"+$/g, "");

/** Reads a launch target out of `argv`, which includes the executable path first, as `process.argv` has it. */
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
    else console.warn("ignoring a command-line argument that is not a web address:", candidate);
  }
  return page === null ? null : { kind: "page", url: page };
}
