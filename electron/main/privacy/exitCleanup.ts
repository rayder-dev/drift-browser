import type { Cookie, Session } from "electron";
import fs from "node:fs";
import path from "node:path";
import { hostMatchesList } from "../lib/urlPolicy";

const PENDING_MARKER = "exit-sweep-pending";
const QUIT_WAIT_MS = 5000;

export function cookiesToRemove<C extends Pick<Cookie, "domain">>(cookies: C[], keep: readonly string[]): C[] {
  return cookies.filter((c) => !hostMatchesList(keep, (c.domain ?? "").replace(/^\.+/, "")));
}

function addressOf(c: Cookie): string {
  return `${c.secure ? "https" : "http"}://${(c.domain ?? "").replace(/^\.+/, "")}${c.path || "/"}`;
}

export interface SweepTargets {
  session: () => Session;
  history: { clearExceptHosts(keep: string[]): void; all(): { url: string }[] };
  pageIndex: { retainUrls(urls: Set<string>): void };
  settings: () => { clearDataOnExit: boolean; clearDataWhitelist: string[] };
}

export async function sweepBrowsingData(t: SweepTargets): Promise<void> {
  const keep = t.settings().clearDataWhitelist;
  const ses = t.session();
  t.history.clearExceptHosts(keep);
  t.pageIndex.retainUrls(new Set(t.history.all().map((e) => e.url)));
  if (keep.length === 0) {
    await ses.clearData({ dataTypes: ["cookies"] });
  } else {
    const doomed = cookiesToRemove(await ses.cookies.get({}), keep);
    await Promise.all(doomed.map((c) => ses.cookies.remove(addressOf(c), c.name).catch(() => undefined)));
  }
  await ses.clearCache();
  await ses.clearData({ dataTypes: ["cache"] });
}

export function installExitCleanup(
  t: SweepTargets,
  dataDir: string,
  onQuit: (listener: (event: { preventDefault(): void }) => void) => void,
  quit: () => void,
): Promise<void> {
  const marker = path.join(dataDir, PENDING_MARKER);
  const owed = fs.existsSync(marker);
  const mark = (on: boolean) => {
    try {
      if (on) fs.writeFileSync(marker, "");
      else fs.rmSync(marker, { force: true });
    } catch {
      void 0;
    }
  };
  const catchUp = owed && t.settings().clearDataOnExit ? sweepBrowsingData(t).catch((e) => console.warn("could not catch up on the exit sweep:", e)) : Promise.resolve();
  if (owed && !t.settings().clearDataOnExit) mark(false);

  let swept = false;
  let sweeping = false;
  onQuit((event) => {
    if (swept || !t.settings().clearDataOnExit) return;
    event.preventDefault();
    if (sweeping) return;
    sweeping = true;
    mark(true);
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, QUIT_WAIT_MS).unref());
    const sweep = sweepBrowsingData(t).then(
      () => mark(false),
      (e) => console.warn("the exit sweep failed; it runs again at the next start:", e),
    );
    void Promise.race([sweep, timeout]).then(() => {
      swept = true;
      quit();
    });
  });
  return catchUp.then(() => {
    if (t.settings().clearDataOnExit) mark(true);
  });
}
