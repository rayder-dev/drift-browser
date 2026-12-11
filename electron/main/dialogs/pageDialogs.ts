import { app, dialog, type AuthenticationResponseDetails, type AuthInfo, type BaseWindow, type WebContents } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { PageDialog } from "../engine/PageScripts";
import { tr } from "../ui/text";

type Answer = { accept: boolean; text?: string; username?: string; password?: string };

interface Open {
  tabId: string;
  finish: (a: Answer) => void;
}

export class PageDialogs {
  private readonly pending = new Map<number, Open>();
  private nextId = 1;

  constructor(private readonly engine: BrowserEngine) {}

  install(): void {
    this.engine.scripts.onDialog((ctx, dialog, answer) => {
      this.open(ctx.tabId, dialog, (a) => answer(a.accept, a.text));
    });
    app.on("login", (event, wc: WebContents | null, request: AuthenticationResponseDetails, authInfo: AuthInfo, callback) => {
      const tab = wc ? this.engine.tabs.tabOf(wc) : undefined;
      if (!tab) return;
      event.preventDefault();
      const realm = authInfo.realm ? ` "${authInfo.realm}"` : "";
      this.open(
        tab.id,
        { kind: "alert", message: `${authInfo.host}${realm}`, defaultText: "", url: request.url },
        (a) => (a.accept ? callback(a.username ?? "", a.password ?? "") : callback()),
        "auth",
      );
    });
    this.engine.tabs.on("closed", (tabId) => {
      for (const [id, open] of [...this.pending]) if (open.tabId === tabId) this.answer(id, { accept: false });
    });
  }

  nativeParent: (tabId: string) => BaseWindow | undefined = () => undefined;
  russian: () => boolean = () => false;

  private open(tabId: string, dialog: PageDialog, finish: (a: Answer) => void, kind: string = dialog.kind): void {
    const windowId = this.engine.tabs.windowIdOf(tabId);
    const win = this.engine.windows.get(windowId ?? "");
    if (!win) {
      const parent = kind === "auth" || kind === "prompt" ? undefined : this.nativeParent(tabId);
      if (parent) return this.askNatively(parent, dialog, finish);
      return finish({ accept: false });
    }
    const id = this.nextId++;
    this.pending.set(id, { tabId, finish });
    win.send("page-dialog", { id, tabId, kind, message: dialog.message, defaultText: dialog.defaultText, url: dialog.url });
  }

  private askNatively(parent: BaseWindow, d: PageDialog, finish: (a: Answer) => void): void {
    const t = (s: string) => tr(this.russian(), s);
    const leaving = d.kind === "beforeunload";
    const buttons = d.kind === "alert" ? [t("OK")] : leaving ? [t("Leave"), t("Stay")] : [t("OK"), t("Cancel")];
    let host = "";
    try {
      host = new URL(d.url).host;
    } catch {
      void 0;
    }
    void dialog
      .showMessageBox(parent, {
        type: d.kind === "alert" ? "info" : "question",
        title: host,
        message: leaving ? t("Leave this page? Changes you made may not be saved.") : d.message,
        buttons,
        defaultId: 0,
        cancelId: buttons.length - 1,
        noLink: true,
      })
      .then((r) => finish({ accept: d.kind === "alert" || r.response === 0 }))
      .catch(() => finish({ accept: false }));
  }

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
