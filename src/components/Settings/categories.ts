import {
  AppWindow,
  Download,
  FileText,
  Home,
  Palette,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { N_ } from "../../i18n";

export interface SettingsCategory {
  id: string;
  label: string;
  icon: LucideIcon;
  blurb: string;
}

export const SETTINGS_CATEGORIES: SettingsCategory[] = [
  {
    id: "startup",
    label: N_("Startup"),
    icon: Home,
    blurb: N_("What opens when the browser starts, and where Home goes."),
  },
  {
    id: "search",
    label: N_("Search"),
    icon: Search,
    blurb: N_("The default engine, keyword engines, and what the address bar shows."),
  },
  {
    id: "appearance",
    label: N_("Appearance"),
    icon: Palette,
    blurb: N_("Theme, and which parts of the chrome are on show."),
  },
  {
    id: "tabs",
    label: N_("Tabs"),
    icon: AppWindow,
    blurb: N_("Layout and behaviour, previews, and what happens to tabs left in the background."),
  },
  {
    id: "pages",
    label: N_("Pages"),
    icon: FileText,
    blurb: N_("How pages are rendered, translated, and what runs on them."),
  },
  {
    id: "privacy",
    label: N_("Privacy & security"),
    icon: ShieldCheck,
    blurb: N_("What leaves this machine, what is blocked, and what is stored."),
  },
  {
    id: "downloads",
    label: N_("Downloads"),
    icon: Download,
    blurb: N_("Where files are saved and what happens once they arrive."),
  },
  {
    id: "sync",
    label: N_("Sync & backup"),
    icon: RefreshCw,
    blurb: N_("Carrying this profile between machines, and copies of it."),
  },
];

export const DEFAULT_CATEGORY = SETTINGS_CATEGORIES[0].id;

export function isSettingsCategory(id: string | null | undefined): boolean {
  return !!id && SETTINGS_CATEGORIES.some((category) => category.id === id);
}
