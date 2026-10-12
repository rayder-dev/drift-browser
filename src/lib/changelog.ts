import { N_ } from "../i18n";

/** The settings page that lists what is new (`browser://settings#whats-new`). */
export const WHATS_NEW_PAGE = "whats-new";

export interface ChangelogGroup {
  /** Heading inside one release. */
  title: string;
  items: string[];
}

export interface ChangelogEntry {
  /** Also what "seen" is compared against, so a new entry lights the dot. */
  id: string;
  /** ISO date, shown in the reader's own language. */
  date: string;
  groups: ChangelogGroup[];
}

/** Everything that came out on one day, however many entries it was written as. */
export interface ChangelogDay {
  date: string;
  groups: ChangelogGroup[];
}

/**
 * The entries as the page shows them: one card per day. Several entries written
 * on the same date (each change is added as its own entry, so as to light the
 * "new" dot) read as one release, and a heading that comes up in more than one
 * of them – "Panel", say – is one list under it, in the order things were
 * written. Days stay in the order their first entry has.
 */
export function groupByDay(entries: ChangelogEntry[]): ChangelogDay[] {
  const days: ChangelogDay[] = [];
  for (const entry of entries) {
    let day = days.find((d) => d.date === entry.date);
    if (!day) {
      day = { date: entry.date, groups: [] };
      days.push(day);
    }
    for (const group of entry.groups) {
      const existing = day.groups.find((g) => g.title === group.title);
      if (existing) {
        existing.items.push(...group.items.filter((item) => !existing.items.includes(item)));
      } else {
        day.groups.push({ title: group.title, items: [...group.items] });
      }
    }
  }
  return days;
}

// Newest first. Written for the person using the browser, in plain words, and
// each line goes through N_ so it is translated like every other string.
export const CHANGELOG: ChangelogEntry[] = [
  {
    id: "2026-10-11-links-and-tabs",
    date: "2026-10-11",
    groups: [
      {
        title: N_("Links"),
        items: [
          N_("A magnet link you click now opens your torrent client, after Drift asks whether to open it. Only mail, phone and magnet links can start another program, and only when you click them."),
        ],
      },
      {
        title: N_("Dark mode"),
        items: [
          N_("A site that is already dark is no longer recoloured. The forced dark mode turned the pale textures of such a site light and left the pale text on them, as in the navigation panel of kinogo.ec; it now leaves a page with light text on a dark ground as it is, and the address bar's button still turns it back on."),
        ],
      },
      {
        title: N_("Ad blocking"),
        items: [
          N_("Ads on a page you reached through a redirect, such as a result from Google, are hidden again. The page's own hiding rules were skipped when another site's rules had already run on it, which is why an ad could stay on screen on Reddit."),
        ],
      },
      {
        title: N_("Bookmarks"),
        items: [
          N_("Right-click on the bookmarks bar now has \"Hidden bookmarks\" next to \"New folder…\", when there are hidden bookmarks. It opens the hidden bookmarks page, which asks for the password if you set one."),
        ],
      },
      {
        title: N_("History"),
        items: [
          N_("History no longer stops at 5000 pages: every page you visit is kept until you clear it. The History page opens at once and loads older visits as you scroll, and its search covers all of them."),
        ],
      },
      {
        title: N_("Tabs"),
        items: [
          N_("When a connection drops while a site is opening, Drift tries again twice, with a short pause, before it shows an error, so a site that did not open the first time usually opens by itself."),
          N_("A new tab puts the cursor in the address bar, so what you type goes there and not into the search box on the page."),
          N_("A tab that is still opening a site shows a spinner and a thin loading bar along its bottom edge."),
          N_("Turning ad blocking on or off, in Settings or from the shield, reloads the page past the cache, like Ctrl+F5, so the change shows at once."),
          N_("Downloading a file from a direct link no longer flashes a \"connection aborted\" page."),
          N_("Searching for text that holds a broken character, left by pasting half an emoji, no longer does nothing."),
        ],
      },
    ],
  },
  {
    id: "2026-10-09-themes",
    date: "2026-10-09",
    groups: [
      {
        title: N_("Themes"),
        items: [
          N_("Themes can now be added from a folder in Extensions, under Themes. A theme brings its colours and a picture for the New Tab page, which can move – fog, stars, waves. A theme with a script or a link to another site in its picture is refused."),
        ],
      },
    ],
  },
  {
    id: "2026-10-09-security-pass",
    date: "2026-10-09",
    groups: [
      {
        title: N_("Security"),
        items: [
          N_("When a page goes full screen, Drift now reminds you for a few seconds that Esc leaves it, so a page cannot pass its own drawing for the browser's tabs and address bar unnoticed."),
          N_("A site can no longer pull the picture out of a video or canvas inside a frame from another site through Picture-in-Picture; only the Picture-in-Picture button you press, or the player's own, opens it."),
          N_("A sync folder, a bookmarks file or a link cannot make Drift open its own pages as a website or run a script from a bookmark."),
        ],
      },
    ],
  },
  {
    id: "2026-10-09-sync-and-fixes",
    date: "2026-10-09",
    groups: [
      {
        title: N_("Sync"),
        items: [
          N_("Hidden bookmarks that are behind a password stay on this computer unless you set a sync passphrase, so a plain sync folder never holds them. Syncing is also much quicker with a long history."),
        ],
      },
      {
        title: N_("Extensions"),
        items: [
          N_("Updating an extension keeps what it saved, and an update that fails no longer leaves a half-installed copy."),
        ],
      },
      {
        title: N_("Bookmarks"),
        items: [
          N_("Importing bookmarks from a file or another browser is much quicker for long lists."),
          N_("An extension's own page can no longer be bookmarked."),
        ],
      },
    ],
  },
  {
    id: "2026-10-08-extension-api",
    date: "2026-10-08",
    groups: [
      {
        title: N_("Extensions"),
        items: [
          N_("Extensions can now work with your bookmarks and history, your downloads, show you short messages and add items to the right-click menu. Each is a permission you confirm when you turn the extension on, and hidden bookmarks are never shared."),
          N_("An extension can have a button at the start of the tabs that opens its page as a tab of its own, or in a panel under the button."),
          N_("Extensions from the list are installed only if their author signed them, so a changed or taken-over download is refused."),
          N_("An extension that needs a newer Drift says so, and one written for a newer Drift is no longer refused for a feature this one does not have yet."),
        ],
      },
    ],
  },
  {
    id: "2026-10-07-plugin-cards",
    date: "2026-10-07",
    groups: [
      {
        title: N_("Extensions"),
        items: [
          N_("Extensions are shown as clearer cards: the name, version and author, whether it is on, and its permissions folded away until you open them. The “Load unpacked” field is gone."),
        ],
      },
    ],
  },
  {
    id: "2026-10-07-stashes-plugin",
    date: "2026-10-07",
    groups: [
      {
        title: N_("Tabs"),
        items: [
          N_("Stashed tabs are no longer built into the browser: they are the Tab Stashes extension now, installed from Add-ons. The sets you saved before are kept and the extension carries them over."),
        ],
      },
    ],
  },
  {
    id: "2026-10-07-plugin-catalogue",
    date: "2026-10-07",
    groups: [
      {
        title: N_("Extensions"),
        items: [
          N_("The Extensions page lists the extensions published on GitHub, with Install and Update buttons."),
        ],
      },
    ],
  },
  {
    id: "2026-10-07-plugin-interface",
    date: "2026-10-07",
    groups: [
      {
        title: N_("Extensions"),
        items: [
          N_("Extensions can now add a button to the toolbar, entries to the command palette (Ctrl+K) and a page of their own, open and close the tabs they have been shown, and read the stashed tabs the browser kept before. Each of these is a permission you confirm when you enable the extension."),
        ],
      },
    ],
  },
  {
    id: "2026-10-07-addons-sidebar",
    date: "2026-10-07",
    groups: [
      {
        title: N_("Extensions"),
        items: [
          N_("The extensions page has a sidebar like Settings, so more kinds of add-ons can live there."),
        ],
      },
    ],
  },
  {
    id: "2026-10-07-game",
    date: "2026-10-07",
    groups: [
      {
        title: N_("Pages"),
        items: [
          N_("The game now has stars to collect between the clouds, a sky that goes from day to dusk to night to rain as the score grows, and optional sound (the speaker in the corner, or M)."),
          N_("The bird flies more smoothly, and you can give it your own look: put a bird.png (one frame, or two side by side) in the app's data folder."),
          N_("Playing on the “no connection” page no longer makes the speaker badge flash on the tab."),
        ],
      },
    ],
  },
  {
    id: "2026-10-06-tabs",
    date: "2026-10-06",
    groups: [
      {
        title: N_("Tabs"),
        items: [
          N_("A new tab opens a little faster, and the tab preview follows the pointer smoothly when you sweep across the strip."),
        ],
      },
      {
        title: N_("Toolbar"),
        items: [
          N_("The video download button is gone from the toolbar."),
        ],
      },
      {
        title: N_("Window"),
        items: [
          N_("The window opens out of its taskbar icon and shrinks back into it, like a genie."),
          N_("Menus and panels fade in without jumping, and everything opens a little quicker."),
        ],
      },
      {
        title: N_("Pages"),
        items: [
          N_("While there is no connection, the page that says so has a small game: a bird flying between clouds. Space, an arrow or a click lifts it, and your best score is kept."),
        ],
      },
    ],
  },
  {
    id: "2026-10-06-privacy",
    date: "2026-10-06",
    groups: [
      {
        title: N_("Security"),
        items: [
          N_("Tells every site not to sell what it learns, removes tracking marks from links, can round your location to a city, warns about look-alike addresses, passwords on insecure pages and risky downloads, deletes old history on a schedule, and can ask for a password when the browser starts. All in Settings › Privacy & Security."),
        ],
      },
    ],
  },
  {
    id: "2026-10-06",
    date: "2026-10-06",
    groups: [
      {
        title: N_("Toolbar"),
        items: [
          N_("A chevron next to the three dots holds split view, stashed tabs, picture-in-picture and tabs with sound. Drag any of them onto the toolbar to keep it there, and back onto the chevron to tuck it away."),
        ],
      },
    ],
  },
  {
    id: "2026-10-05",
    date: "2026-10-05",
    groups: [
      {
        title: N_("Security"),
        items: [
          N_("“Open anyway (unsafe)” now also appears for sites with an unknown or self-signed certificate and for a certificate made out to another address, like the Advanced option in Chrome."),
        ],
      },
    ],
  },
  {
    id: "2026-10-04",
    date: "2026-10-04",
    groups: [
      {
        title: N_("Tabs"),
        items: [
          N_("Ctrl+Shift+A searches your open tabs by title or address, and forgives typos: \"ytb\" finds YouTube. Handy when there are dozens of them."),
        ],
      },
      {
        title: N_("Look and feel"),
        items: [
          N_("The stash buttons (beside the tab strip and on the toolbar) can be switched off in Settings, and the first tab now sits a little nearer the window's edge. The compact interface is properly smaller, the narrowest tab keeps its icon, sound badge and close button inside its edges, and the \"Never\" option for the tab close button is gone."),
          N_("The theme list has been rethought: Nord, Mocha, Plum, Sand, Rose and Lavender are gone, and Ruby, Teal, Ink, Lime, Peach and Lemon are new, so the choice runs from light to dark across more of the colour wheel. The theme menu is now always the same width, instead of changing from one theme to the next."),
          N_("Checkboxes fill in and draw their tick, lists on the History, Downloads and Stashes pages settle in row by row, a new tab drops into place, and a starting download pops its dot. All of it is quiet, and off if your system asks for less motion."),
        ],
      },
      {
        title: N_("Privacy"),
        items: [
          N_("Hovering the shield lists which trackers were blocked on the page, and Tracker Activity groups them by what they are for: ads, analytics, social media."),
        ],
      },
      {
        title: N_("Bookmarks"),
        items: [
          N_("Bookmarks can be renamed: the pencil in each row on the Bookmarks and Hidden pages, and inside the list of a folder or site on the bar."),
          N_("Adding a bookmark now asks for its name and folder first, and a new folder can be made right there."),
          N_("Folders always show on the bookmarks bar, even empty ones. Right-click the bar to make a folder, or a folder to rename or delete it."),
          N_("On the Bookmarks page, drag a bookmark (or a whole site) onto a folder in the left list to file it, or onto All bookmarks to take it out."),
        ],
      },
      {
        title: N_("Sites and search"),
        items: [
          N_("Yandex is now a search engine you can pick, with its own suggestions."),
          N_("Pages behind a bot check (Cloudflare and similar) now load instead of ending on an error page."),
          N_("Sites with their own video players, such as baskino, play again: the ad blocker no longer blocks them by mistake."),
          N_("Links that open in a new tab work again."),
          N_("A site with an expired certificate offers “Open anyway (unsafe)”, for that site until the browser is closed."),
          N_("A connection that drops while a page loads is retried once, automatically."),
          N_("Drag a link onto the empty part of the tab strip to open it in a new tab."),
        ],
      },
      {
        title: N_("Identity and interface"),
        items: [
          N_("The browser now calls itself Drift everywhere sites can see it, from the very first request of a tab, including popups."),
          N_("A long address no longer runs under the buttons at the end of the address bar."),
          N_("Long dashes in labels were replaced with short ones."),
        ],
      },
    ],
  },
];

/** What the newest entry is called, for the "something new" dot. */
export const LATEST_CHANGELOG_ID = CHANGELOG[0].id;
