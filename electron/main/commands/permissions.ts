import type { BrowserEngine } from "../engine/BrowserEngine";
import type { PermissionManager } from "../permissions/manager";
import { isKind, isValue, type PermissionKind, type PermissionsStore, type PermissionValue } from "../permissions/storage";
import { bool, noArgs, record, str } from "../ipc/validate";

function kind(v: unknown): PermissionKind {
  if (!isKind(v)) throw new Error("unknown permission");
  return v;
}

/** What the site permissions panel and the permission prompt call. Port of commands/permissions.rs. */
export function registerPermissionCommands(engine: BrowserEngine, store: PermissionsStore, manager: PermissionManager): void {
  const from = ["chrome", "overlay", "internal"] as const;
  const origin = (raw: unknown) => str(record(raw).origin, 2048);
  const changed = () => engine.broadcast("permissions-changed", null);

  engine.commands.register("get_permission", {
    allow: from,
    validate: (raw) => ({ origin: origin(raw), kind: kind(record(raw).kind) }),
    handler: (a): PermissionValue => store.get(a.origin, a.kind),
  });

  engine.commands.register("set_permission", {
    allow: from,
    validate: (raw) => {
      const value = record(raw).value;
      if (!isValue(value)) throw new Error("unknown permission value");
      return { origin: origin(raw), kind: kind(record(raw).kind), value };
    },
    handler: (a) => {
      store.set(a.origin, a.kind, a.value);
      changed();
    },
  });

  engine.commands.register("list_permissions", { allow: from, validate: (raw) => ({ origin: origin(raw) }), handler: (a) => store.listForOrigin(a.origin) });
  engine.commands.register("list_all_permissions", { allow: from, validate: noArgs, handler: () => store.listAll() });

  engine.commands.register("remove_permission", {
    allow: from,
    validate: (raw) => ({ origin: origin(raw), kind: kind(record(raw).kind) }),
    handler: (a) => {
      store.remove(a.origin, a.kind);
      changed();
    },
  });

  engine.commands.register("remove_all_permissions_for_origin", {
    allow: from,
    validate: (raw) => ({ origin: origin(raw) }),
    handler: (a) => {
      store.removeOrigin(a.origin);
      changed();
    },
  });

  // The prompt panel's answer. "Remember" is ignored for a private tab, which never stores anything.
  engine.commands.register("respond_to_permission", {
    allow: ["overlay", "chrome"],
    validate: (raw) => ({ requestId: str(record(raw).requestId, 32), allow: bool(record(raw).allow), remember: bool(record(raw).remember) }),
    handler: (a) => {
      if (manager.respond(a.requestId, a.allow, a.remember).remembered) changed();
    },
  });

  // "Clear cookies for this site" in the site panel.
  engine.commands.register("clear_site_data", {
    allow: from,
    validate: (raw) => ({ origin: origin(raw) }),
    handler: async (a) => {
      const ses = engine.sessions.get({ kind: "regular" });
      const host = new URL(a.origin).hostname;
      for (const c of await ses.cookies.get({})) {
        const domain = (c.domain ?? "").replace(/^\./, "");
        if (domain !== host && !host.endsWith(`.${domain}`)) continue;
        await ses.cookies.remove(`${c.secure ? "https" : "http"}://${domain}${c.path ?? "/"}`, c.name);
      }
    },
  });
}
