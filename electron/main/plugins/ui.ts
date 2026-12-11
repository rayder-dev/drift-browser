import type { ButtonAction, ButtonPlacement, UiCommand } from "./manifest";
import type { InstalledPlugin } from "./store";

const MAX_TEXT = 80;
const MAX_PALETTE_ITEMS = 20;
export const TOOLBAR_COMMAND = "@toolbar";
export const CHROME_OWNER = "@chrome";

const MAX_NOTICES = 3;
const NOTICE_WINDOW_MS = 60_000;

export interface PaletteItem {
  id: string;
  label: string;
  sublabel: string;
}

export interface ButtonView {
  command: string;
  placement: ButtonPlacement;
  action: ButtonAction;
  title: string;
  titles: Record<string, string>;
  icon: string | null;
  disabled: boolean;
  hidden: boolean;
}

export interface PluginUi {
  pluginId: string;
  pluginName: string;
  hasPage: boolean;
  button: ButtonView | null;
  extraButtons: ButtonView[];
  commands: UiCommand[];
  paletteItems: PaletteItem[];
}

interface ButtonState {
  title: string | null;
  disabled: boolean;
  hidden: boolean;
}

const clip = (t: string): string => [...t.trim()].slice(0, MAX_TEXT).join("");

export class PluginUiState {
  private readonly buttons = new Map<string, ButtonState>();
  private readonly palette = new Map<string, PaletteItem[]>();
  private readonly snapshotIds = new Map<string, Set<string>>();
  private readonly popups = new Map<string, string>();
  private readonly notices = new Map<string, number[]>();

  setButton(pluginId: string, title: string | null, disabled: boolean | null, visible: boolean | null): void {
    const s = this.buttons.get(pluginId) ?? { title: null, disabled: false, hidden: false };
    if (title !== null) {
      const t = clip(title);
      s.title = t === "" ? null : t;
    }
    if (disabled !== null) s.disabled = disabled;
    if (visible !== null) s.hidden = !visible;
    this.buttons.set(pluginId, s);
  }

  setPalette(pluginId: string, items: PaletteItem[]): void {
    const kept = items
      .filter((i) => i.id !== "" && i.id.length <= 64 && i.label.trim() !== "")
      .slice(0, MAX_PALETTE_ITEMS)
      .map((i) => ({ id: i.id, label: clip(i.label), sublabel: clip(i.sublabel ?? "") }));
    this.palette.set(pluginId, kept);
  }

  hasPaletteItem(pluginId: string, itemId: string): boolean {
    return this.palette.get(pluginId)?.some((i) => i.id === itemId) ?? false;
  }

  rememberSnapshot(pluginId: string, ids: Iterable<string>): void {
    const held = this.snapshotIds.get(pluginId) ?? new Set<string>();
    for (const id of ids) held.add(id);
    this.snapshotIds.set(pluginId, held);
  }

  forgetTab(tabId: string): void {
    for (const held of this.snapshotIds.values()) held.delete(tabId);
  }

  takeSnapshotIds(pluginId: string, ids: string[]): string[] {
    const held = this.snapshotIds.get(pluginId);
    return held ? ids.filter((id) => held.delete(id)) : [];
  }

  allowNotice(pluginId: string, now: number): boolean {
    const recent = (this.notices.get(pluginId) ?? []).filter((t) => now - t < NOTICE_WINDOW_MS);
    if (recent.length >= MAX_NOTICES) {
      this.notices.set(pluginId, recent);
      return false;
    }
    recent.push(now);
    this.notices.set(pluginId, recent);
    return true;
  }

  openPopup(window: string, pluginId: string): void {
    this.popups.set(window, pluginId);
  }

  closePopup(window: string): void {
    this.popups.delete(window);
  }

  popupPlugin(window: string): string | undefined {
    return this.popups.get(window);
  }

  forget(pluginId: string): void {
    for (const [window, open] of this.popups) if (open === pluginId) this.popups.delete(window);
    this.buttons.delete(pluginId);
    this.palette.delete(pluginId);
    this.snapshotIds.delete(pluginId);
    this.notices.delete(pluginId);
  }

  contributions(plugins: InstalledPlugin[]): PluginUi[] {
    const out: PluginUi[] = [];
    for (const p of plugins) {
      if (!p.enabled || !p.grantedPermissions.includes("ui") || !p.manifest.ui) continue;
      const ui = p.manifest.ui;
      const state = this.buttons.get(p.manifest.id) ?? { title: null, disabled: false, hidden: false };
      out.push({
        pluginId: p.manifest.id,
        pluginName: p.manifest.name,
        hasPage: !!ui.page,
        button: ui.toolbarButton
          ? {
              command: TOOLBAR_COMMAND,
              placement: "toolbar",
              action: "command",
              title: state.title ?? ui.toolbarButton.title,
              titles: state.title ? {} : ui.toolbarButton.titles,
              icon: ui.toolbarButton.icon ?? null,
              disabled: state.disabled,
              hidden: state.hidden,
            }
          : null,
        extraButtons: ui.extraButtons.map((b) => ({
          command: b.command,
          placement: b.placement,
          action: b.action,
          title: b.title,
          titles: b.titles,
          icon: b.icon ?? null,
          disabled: state.disabled,
          hidden: state.hidden,
        })),
        commands: ui.commands,
        paletteItems: this.palette.get(p.manifest.id) ?? [],
      });
    }
    return out;
  }
}

export function declaresCommand(plugin: InstalledPlugin, commandId: string): boolean {
  const ui = plugin.manifest.ui;
  if (!ui) return false;
  if (commandId === TOOLBAR_COMMAND) return !!ui.toolbarButton;
  return ui.commands.some((c) => c.id === commandId);
}
