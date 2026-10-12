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

/** The pages the settings sidebar offers, in the order it lists them.
 *
 * The settings used to be one wall of cards — every group in the browser
 * visible at once, which meant reading the whole page to find one switch and
 * gave the eye nothing to hold on to. These are the headings that wall gets
 * split under; each id is claimed by one or more `<Group id="…">` wrappers
 * in TabSettings.tsx, and only the selected one renders.
 *
 * A group may appear in more than one place in that file: the ids are what
 * decides where a section belongs, not where it happens to sit in the JSX,
 * so a section can be filed under Pages without having to be moved next to
 * the other Pages sections.
 */
export interface SettingsCategory {
  id: string;
  label: string;
  icon: LucideIcon;
  /** One line under the heading, saying what is on this page. */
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

/** Whether `id` names a page that exists — guards a stale remembered
 * selection or a hand-typed `browser://settings#whatever`, either of which
 * would otherwise leave the page showing nothing at all. */
export function isSettingsCategory(id: string | null | undefined): boolean {
  return !!id && SETTINGS_CATEGORIES.some((category) => category.id === id);
}
