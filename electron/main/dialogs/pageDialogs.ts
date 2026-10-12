import { app, type AuthenticationResponseDetails, type AuthInfo, type WebContents } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { PageDialog } from "../engine/PageScripts";

type Answer = { accept: boolean; text?: string; username?: string; password?: string };

interface Open {
  tabId: string;
  finish: (a: Answer) => void;
}

/**
 * A page's own dialogs (alert, confirm, prompt, "leave this page?") and a site's sign-in request,
 * shown in the browser's UI instead of the system. Port of src-tauri/src/page_dialogs.rs.
 * Each waits for `answer`; the page stays blocked until then.
 */
export class PageDialogs {
  private readonly pending = new Map<number, Open>();
  private nextId = 1;

  constructor(private readonly engine: BrowserEngine) {}

  /** Starts taking over dialogs and sign-in requests. */
  install(): void {
    this.engine.scripts.onDialog((ctx, dialog, answer) => {
      this.open(ctx.tabId, dialog, (a) => answer(a.accept, a.text));
    });
    // A site asks for a user name and password (HTTP authentication).
    app.on("login", (event, wc: WebContents | null, request: AuthenticationResponseDetails, authInfo: AuthInfo, callback) => {
      const tab = wc ? this.engine.tabs.tabOf(wc) : undefined;
      if (!tab) return; // not one of the tabs: leave it to the default (cancel)
      event.preventDefault();
      const realm = authInfo.realm ? ` "${authInfo.realm}"` : "";
      this.open(
        tab.id,
        { kind: "alert", message: `${authInfo.host}${realm}`, defaultText: "", url: request.url },
        (a) => (a.accept ? callback(a.username ?? "", a.password ?? "") : callback()),
        "auth",
      );
    });
    // A tab that closes leaves nobody to answer: its questions are declined.
    this.engine.tabs.on("closed", (tabId) => {
      for (const [id, open] of [...this.pending]) if (open.tabId === tabId) this.answer(id, { accept: false });
    });
  }

  private open(tabId: string, dialog: PageDialog, finish: (a: Answer) => void, kind: string = dialog.kind): void {
    const id = this.nextId++;
    this.pending.set(id, { tabId, finish });
    const windowId = this.engine.tabs.windowIdOf(tabId);
    this.engine.windows.get(windowId ?? "")?.send("page-dialog", { id, tabId, kind, message: dialog.message, defaultText: dialog.defaultText, url: dialog.url });
  }

  /** The person's answer to a dialog. An unknown or already answered id is ignored. */
  answer(id: number, a: Answer): void {
    const open = this.pending.get(id);
    if (!open) return;
    this.pending.delete(id);
    open.finish(a);
  }

  count(): number {
    return this.pending.size;
  }
}
