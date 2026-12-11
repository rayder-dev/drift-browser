import { dialog, shell, type BaseWindow } from "electron";
import { tr } from "../ui/text";

const EXTERNAL_SCHEMES = new Set([
  "mailto", "tel", "sms", "callto", "sip", "tg", "magnet", "webcal", "zoommtg", "zoomus", "msteams", "slack", "discord",
  "spotify", "skype", "whatsapp", "viber", "xmpp", "irc", "ircs", "bitcoin", "geo",
]);

const MAX_URL_LEN = 8192;
const QUIET_AFTER_NO_MS = 10_000;

export function externalScheme(url: string): string | null {
  if (url.length > MAX_URL_LEN) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  return scheme && EXTERNAL_SCHEMES.has(scheme) ? scheme : null;
}

const asking = new WeakSet<object>();
const quietUntil = new WeakMap<object, number>();

export async function offerExternal(url: string, owner: object, parent: BaseWindow | undefined, russian: boolean): Promise<void> {
  if (!externalScheme(url) || asking.has(owner) || (quietUntil.get(owner) ?? 0) > Date.now()) return;
  asking.add(owner);
  try {
    const options = {
      type: "question" as const,
      buttons: [tr(russian, "Open"), tr(russian, "Cancel")],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      message: tr(russian, "Open this link in another program?"),
      detail: url.length > 300 ? `${url.slice(0, 300)}…` : url,
    };
    const { response } = parent && !parent.isDestroyed() ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    if (response === 0) await shell.openExternal(url);
    else quietUntil.set(owner, Date.now() + QUIET_AFTER_NO_MS);
  } catch (e) {
    console.warn("could not open the link in another program:", e);
  } finally {
    asking.delete(owner);
  }
}
