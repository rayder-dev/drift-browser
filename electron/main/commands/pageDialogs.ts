import type { PageDialogs } from "../dialogs/pageDialogs";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { bool, optStr, record } from "../ipc/validate";

/** answer_page_dialog: the browser's reply to a page's alert, confirm, prompt or sign-in request. */
export function registerPageDialogCommands(engine: BrowserEngine, dialogs: PageDialogs): void {
  engine.commands.register("answer_page_dialog", {
    allow: ["chrome", "overlay"],
    validate: (raw) => {
      const r = record(raw);
      if (typeof r.id !== "number" || !Number.isInteger(r.id)) throw new Error("expected a dialog id");
      return {
        id: r.id,
        accept: bool(r.accept),
        text: optStr(r.text, 100_000),
        username: optStr(r.username, 1000),
        password: optStr(r.password, 1000),
      };
    },
    handler: (a) => dialogs.answer(a.id, { accept: a.accept, text: a.text, username: a.username, password: a.password }),
  });
}
