import { N_ } from "../i18n";

export const WHATS_NEW_PAGE = "whats-new";

export interface ChangelogGroup {
  title: string;
  items: string[];
}

export interface ChangelogEntry {
  id: string;
  date: string;
  groups: ChangelogGroup[];
}

export interface ChangelogDay {
  date: string;
  groups: ChangelogGroup[];
}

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

export const CHANGELOG: ChangelogEntry[] = [
  {
    id: "2026-12-11-floating-video",
    date: "2026-12-11",
    groups: [
      {
        title: N_("Floating video"),
        items: [
          N_("The buttons of a floating video keep working: its tab is no longer put to sleep or slowed down while the video floats."),
          N_("Pausing a floating YouTube video no longer makes it start again by itself."),
        ],
      },
    ],
  },
  {
    id: "2026-12-11-engine-update",
    date: "2026-12-11",
    groups: [
      {
        title: N_("Engine and ad blocking"),
        items: [
          N_("The browser engine is updated with the latest security fixes."),
          N_("Fewer adverts slip through on YouTube when the player fetches its data the old way."),
        ],
      },
    ],
  },
  {
    id: "2026-11-15-licences",
    date: "2026-11-15",
    groups: [
      {
        title: N_("About Drift"),
        items: [N_("The About Drift page lists the open-source software Drift is built on, with the licence of each part.")],
      },
    ],
  },
  {
    id: "2026-10-31-bug-hunt-2",
    date: "2026-10-31",
    groups: [
      {
        title: N_("Privacy"),
        items: [
          N_("In a private tab, \"Open link in new window\" opens a private window, and a link or search from a private pane of a split opens privately."),
          N_("A site can no longer switch off \"Block autoplay with sound\" by itself, or get past it with a key press it faked."),
          N_("The command palette no longer lists the ordinary profile's recent history when opened from a private tab."),
          N_("In a private tab, the site panel clears and counts that tab's own cookies, and its permission choices are not written to the ordinary profile."),
          N_("Downloads made in a private window leave the Downloads list once the last private window is closed, and a paused one's partial file is deleted."),
          N_("Hiding your local network address from WebRTC now covers frames from other sites embedded in a page, not only the page itself."),
          N_("With fingerprint protection on, a drawing app that reads its canvas over and over no longer gets dark dots in the picture."),
          N_("Hiding or showing a private folder changes only the bookmarks in it, not a copy of the same page filed elsewhere."),
          N_("The media panel no longer loads the icon of a site playing in a private window through the ordinary profile."),
        ],
      },
      {
        title: N_("Tabs"),
        items: [
          N_("A row of the media panel for a tab in another window brings that window and tab forward, instead of leaving this window with no tab in front."),
          N_("Clearing the last hour's downloads no longer stops and deletes a download that is still under way."),
          N_("A damaged or older list of installed extensions no longer stops Drift from starting."),
          N_("A tab dragged out into a new window stays pinned, muted or kept awake there, and shows it."),
          N_("A tab a page opens while another is still opening in the background no longer takes that tab's place in the strip."),
          N_("A video a page stopped while it was still loading no longer starts by itself once the page has loaded."),
          N_("A tab whose embedded player was removed while it played is no longer counted as playing for good, so it can go to sleep again."),
        ],
      },
      {
        title: N_("Pages"),
        items: [
          N_("Editing a cookie in Site data changes that cookie, instead of adding a second one for every subdomain, and keeps its cross-site setting."),
          N_("Ctrl+click or a middle click on a bookmarklet in a bookmarks bar folder runs it, whatever case its address is written in."),
          N_("A site opened as an app answers F5, Ctrl+R, Alt+Left and Right, and Ctrl+W."),
          N_("An address typed into the New Tab page's search box without https:// is tried over http when https fails, as in the address bar."),
        ],
      },
    ],
  },
  {
    id: "2026-10-31-bug-hunt",
    date: "2026-10-31",
    groups: [
      {
        title: N_("Pages"),
        items: [
          N_("Links to mail, phone and messenger apps (mailto:, tel:, tg: and the like) open in their program after a question, instead of doing nothing."),
          N_("Drift no longer offers itself for .html files on the computer, which it cannot open."),
          N_("A desktop shortcut on Linux to a page with Cyrillic in its address opens that page."),
          N_("A page that closes itself (\"you can close this window\" after a payment or a sign-in) closes its tab instead of leaving it blank."),
          N_("A two-finger swipe goes Back or Forward in the page that was swiped, not in another tab."),
        ],
      },
      {
        title: N_("Privacy"),
        items: [
          N_("Retrying a download from a private tab goes through the private session, not the ordinary profile with its logins."),
          N_("A woken tab puts its saved form values back only on the page they came from."),
          N_("Sync no longer brings a hidden bookmark out when an ordinary bookmark of the same page exists."),
          N_("Extensions' items in the right-click menu are not offered in private tabs, so a private page's address and text never reach an extension."),
          N_("An extension deleting or renaming a bookmark leaves a hidden bookmark of the same page alone."),
          N_("With \"clear on exit\" on, switching to another profile clears the one being left before the restart, not the next time it is opened."),
          N_("Saving a video from a page no longer hands the site's cookies to another server the stream redirects to or keeps its pieces on, and a redirect cannot point the download into the home network."),
        ],
      },
      {
        title: N_("Tabs"),
        items: [
          N_("When memory runs short, enough background tabs are put to sleep to actually free it."),
          N_("One stuck page (an unanswered alert, a hung script) no longer stops every tab after it from going to sleep."),
          N_("A page's question that was waiting behind another is dropped when its tab is closed, instead of coming up for a tab that is gone."),
          N_("Resume pressed twice on a paused video download starts it once, not twice into the same file."),
        ],
      },
    ],
  },
  {
    id: "2026-10-30-forward-after-link",
    date: "2026-10-30",
    groups: [
      {
        title: N_("Tabs"),
        items: [
          N_("After Back to a site and a click on a link, Forward no longer jumps to the browser page that was left."),
          N_("A sleeping tab sent to another address can go Back to the page it showed, and no longer shows that page's title meanwhile."),
        ],
      },
    ],
  },
  {
    id: "2026-10-26-no-forced-dark",
    date: "2026-10-26",
    groups: [
      {
        title: N_("Pages"),
        items: [
          N_("The forced dark mode for web pages is gone, together with its button in the address bar and its schedule: pages look the way their sites made them."),
          N_("The error page offers the little bird game on every failure to reach a site, not only on a timeout or a lost connection."),
          N_("The block lists now update by themselves once a day, no manual refresh needed."),
          N_("Block lists for sites in Russian and neighbouring languages (RU AdList and the AdGuard Russian filter) are fetched too, so the ads of sites like 4PDA that no international list knows are hidden."),
          N_("On any site, a card with only a picture or an ad frame among the text items of a news feed is hidden as an ad, unless it is built like the items around it."),
          N_("The \"…\" menu is sorted by meaning, and \"About this site\" shows what was blocked on the page, the site's cookies and its connection."),
          N_("Back on a new tab no longer leads to an empty page."),
          N_("A link that turns out to be a file no longer leaves an empty tab behind."),
          N_("The cross on a download in the list removes it again instead of opening the file."),
          N_("Restarting to switch a profile or restore a backup works from a portable copy of Drift too."),
          N_("The little bird game on the error pages also shows in windows that are not very tall."),
          N_("Minimizing and restoring the window with the squeeze effect no longer plays twice or leaves the window unseen when it is brought back quickly."),
          N_("A screenshot of a whole page waits for pictures that load as you scroll, and no longer repeats one part of the page."),
          N_("The \"Make Drift my main browser\" card goes away by itself once the system has been told, and the registration works when Drift is run from its source folder."),
          N_("The address no longer shows twice, shifted, after a click in the address bar."),
          N_("A shortcut to a site opens the installed Drift, not a copy that Windows deletes later; when there is none, it says so instead of making a broken shortcut."),
          N_("Errors of the browser itself are written to logs/drift.log in its data folder, to find the cause of a crash."),
          N_("Middle click closes a tab again, also when the press and the release land a little apart."),
          N_("A disk image such as an operating system installer (.iso) is no longer called a program in the downloads list."),
          N_("Back returns to the History (or another browser page) a site was opened from, and Forward goes on again."),
          N_("Links on the History, Bookmarks and other browser pages open the site again; Ctrl+click and a middle click open it in a new tab."),
          N_("A tab dragged onto the bookmarks bar is saved as a bookmark, as in Chrome. A middle click on a tab closes it again."),
          N_("A tab dragged onto a folder of the bookmarks bar goes into that folder, the hidden bar comes out while a tab is dragged, and the bar says where the page was saved."),
          N_("The stand-in files the ad blocker answers blocked requests with are refreshed by themselves too, together with the block lists."),
          N_("Touchpad swipes now go back and forward: two fingers sideways past the edge of a page, and three fingers on a touchpad set to send Back and Forward. Pinching changes the page zoom."),
        ],
      },
      {
        title: N_("Downloads"),
        items: [
          N_("A finished download opens with a click on its row, and each file shows an icon for its kind: music, video, picture, document, archive, program and more."),
          N_("The \"Program\" badge on a download is amber now instead of alarm red."),
        ],
      },
    ],
  },
  {
    id: "2026-10-21-address-fallback",
    date: "2026-10-21",
    groups: [
      {
        title: N_("Tabs"),
        items: [
          N_("An address typed without http:// opens over plain http again when the site has no https, instead of showing an error."),
          N_("Reopening a closed tab puts it back in its old place again after a New Tab page was closed."),
          N_("On a scaled display (125%, 150%) a tab dragged out of the strip opens its window where you dropped it, not further off toward the screen's edge."),
          N_("On a scaled display the bookmarks bar that slides in at the top, the tab previews and the folded tab column react to the pointer where it really is."),
          N_("Bookmarking a page while the hidden bookmarks are locked always works now, even for an address that is among them."),
          N_("Typing sounds no longer stop or carry on wrongly on pages with frames, and stop when you leave the page."),
          N_("Going to another page stops a translation still running on the last one, instead of it going on with the new page."),
          N_("A desktop shortcut for a site gets the site's own icon also when the site moves you to another address first, and an older shortcut of the same site keeps its icon."),
          N_("A user agent set for a site is now what the site's own scripts see too, not only its server."),
          N_("Search suggestions in Russian and other non-Latin languages no longer come out as garbled characters."),
          N_("The first YouTube video after starting the browser no longer freezes the whole window for two or three seconds with only its sound playing."),
          N_("Zoom belongs to its tab: two tabs of one site no longer grow together, and zooming Settings or the New Tab page no longer enlarges the whole browser and hides the address bar under the page."),
          N_("A screenshot of part of a page in split view takes the part you chose, and a screenshot of a whole page comes out whole on sites that scroll smoothly."),
        ],
      },
      {
        title: N_("Settings"),
        items: [
          N_("New \"About Drift\" page: the browser's version, what it is built on, and a button to check for updates."),
          N_("WebGPU is off for sites unless you allow it in the site's settings (the icon left of the address): YouTube's and Twitch's players probed it in the background and froze the whole window for nearly three seconds."),
        ],
      },
    ],
  },
  {
    id: "2026-10-21-bug-fixes",
    date: "2026-10-21",
    groups: [
      {
        title: N_("Tabs"),
        items: [
          N_("A link opened with Ctrl+click or the middle mouse button opens in a background tab again, and turning off \"Switch to tabs opened from a link\" works once more."),
          N_("A window you close while others stay open no longer comes back with its tabs the next time Drift starts."),
        ],
      },
      {
        title: N_("Pages"),
        items: [
          N_("In split view the right-click menu opens where you clicked, in the right pane."),
          N_("After the browser's interface recovers from a crash, a page no longer stays pushed down under a panel that is gone."),
          N_("A \"Sign in with…\" window a site opens comes up as a small window of its own, as in other browsers, so the sign-in finishes and returns to the site."),
          N_("A site opened as an app can ask \"Are you sure?\" again: its questions are shown instead of being answered \"Cancel\" on their own."),
        ],
      },
      {
        title: N_("Downloads"),
        items: [
          N_("A finished download opens with a click on its row, and each file shows an icon for its kind: music, video, picture, document, archive, program and more."),
          N_("The \"Program\" badge on a download is amber now instead of alarm red."),
        ],
      },
      {
        title: N_("Window"),
        items: [
          N_("Switching profiles with several windows open no longer saves a second window's size and place as the one Drift opens at."),
          N_("\"Update ready\" is asked once for each new version instead of coming back every few hours after \"Later\"."),
          N_("A link opened from another program while Drift is starting or waiting for its launch password is no longer lost: it opens once the browser is ready."),
          N_("The profile button and the profiles list name the first profile in the interface language (\"Profile 1\")."),
          N_("Shortcuts pressed while a page has the keyboard work fully: Ctrl+F lets you type the search at once, Ctrl+L, F6 and Alt+D move the keyboard into the address bar, and Escape closes the find bar, the bookmark box, the command palette and the task manager, handing the keyboard back to the page."),
          N_("The task manager is in the \"…\" menu too (it was reachable only with Shift+Esc)."),
          N_("The \"…\" menu no longer cuts its items short when the translate or dark mode button is not shown."),
          N_("On a site that is dark by its own design, the address bar no longer offers to turn dark mode \"back on\", including after switching tabs."),
          N_("Site Data also measures and clears sites on another port (a local server on :8080) and on a plain address."),
          N_("A page translated on its own no longer flips back to its language and is translated again each time an ad or an embed on it finishes loading."),
        ],
      },
      {
        title: N_("Downloads"),
        items: [N_("Saving a video through yt-dlp is no longer thrown off by a yt-dlp settings file of your own.")],
      },
      {
        title: N_("Security"),
        items: [
          N_("\"Clear cookies, cache & history on exit\" works again, and now clears as Drift closes instead of at the next start."),
          N_("Site Data measures and clears a site's local storage and databases without the site being open in a tab."),
          N_("Websites can no longer tell Drift apart by an old name it used to leave in every page."),
        ],
      },
    ],
  },
  {
    id: "2026-10-20-interface-sounds",
    date: "2026-10-20",
    groups: [
      {
        title: N_("Identity and interface"),
        items: [
          N_("Interface sounds, off until you turn them on: the strike of a typewriter key when a tab opens, the key letting go when it closes, a typewriter bell when a download finishes, with a volume slider, and an optional faint typewriter sound for each key typed in the address bar. They are in the panel behind the pencil on the New Tab page."),
        ],
      },
    ],
  },
  {
    id: "2026-10-19-drag-out-window",
    date: "2026-10-19",
    groups: [
      {
        title: N_("Identity and interface"),
        items: [
          N_("The New Tab page has a panel behind the pencil in its corner, like Chrome's: themes and accent colors, tabs on top or on the side, the bookmarks bar, compact interface, ready-made backgrounds (or a new one each day) with darkening and blur, which parts of the page to show, and the search engine."),
          N_("Ten of Drift's own pictures (Silk, Polar night, Alpine haze, Still sea, Pine fog, Dune glow, Frosted glass, Smoke, Tides, Stardust) are among the ready-made backgrounds of the New Tab page."),
          N_("The theme button is gone from the toolbar: on the New Tab page, the pencil in the corner opens themes and the background together (themes are also in Settings)."),
          N_("Drag a tab up out of the tab bar (or to the left out of the vertical list) to open it in a window of its own. Dragging it toward the page still splits the screen."),
        ],
      },
    ],
  },
  {
    id: "2026-10-18-download-dot",
    date: "2026-10-18",
    groups: [
      {
        title: N_("Identity and interface"),
        items: [
          N_("The downloads dot blinks while something is downloading, and stays still after a download has finished until you open Downloads."),
          N_("The window opens once the page it starts on has loaded, instead of standing still while the restored pages come in."),
          N_("Video and audio on a page wait until the page has loaded, then start."),
          N_("The dot is on the Downloads button only, not on the More button as well."),
          N_("Right-click the New tab button to open a new tab or a new incognito tab."),
          N_("A download that failed or was interrupted puts a red mark on the Downloads button until you open Downloads."),
        ],
      },
    ],
  },
  {
    id: "2026-10-18-dark-sites",
    date: "2026-10-18",
    groups: [
      {
        title: N_("Sites and search"),
        items: [
          N_("Forced dark mode no longer recolours a site that is already dark, and YouTube opens in its own dark theme."),
          N_("The ad blocker catches more mobile ad, telemetry and tracking hosts."),
          N_("Ads that a page puts in after it has loaded are hidden too, not only the ones that were there at the start."),
          N_("When a page asks for the ad blocker to be turned off, a notice offers to turn it off for that site and reload."),
        ],
      },
    ],
  },
  {
    id: "2026-10-16-restore-tabs-awake",
    date: "2026-10-16",
    groups: [
      {
        title: N_("Tabs"),
        items: [
          N_("Restored tabs can load all at once: a new option under Settings, Tabs, On launch."),
        ],
      },
    ],
  },
  {
    id: "2026-10-16-folded-tab-list",
    date: "2026-10-16",
    groups: [
      {
        title: N_("Tabs"),
        items: [
          N_("The vertical tab list can be pulled in to a narrow column of icons: drag its edge past the narrowest width, with a little effort. The address bar and the buttons then go across the top, as in Chrome, with the tools behind the chevron, and drag the edge out again to bring everything back."),
        ],
      },
    ],
  },
  {
    id: "2026-10-15-error-pages",
    date: "2026-10-15",
    groups: [
      {
        title: N_("Pages"),
        items: [
          N_("When a page cannot be opened, Drift now says why in plain words, keeps the address you asked for and offers to try again. A small bird game is there while you have no connection. A certificate that has only expired can be opened anyway, a dropped connection is retried by itself, and a tab whose page crashed shows a screen of its own instead of going blank."),
        ],
      },
      {
        title: N_("Downloads"),
        items: [
          N_("A finished download opens with a click on its row, and each file shows an icon for its kind: music, video, picture, document, archive, program and more."),
          N_("The \"Program\" badge on a download is amber now instead of alarm red."),
        ],
      },
    ],
  },
  {
    id: "2026-10-14-seasonal-mascot",
    date: "2026-10-14",
    groups: [
      {
        title: N_("Settings"),
        items: [
          N_("The bird on the default browser card now changes its outfit with the seasons: a scarf and hat in winter, a flower crown in spring, sunglasses in summer and a scarf with autumn leaves in autumn. You can pin one season in Settings."),
        ],
      },
    ],
  },
  {
    id: "2026-10-14-default-browser-card",
    date: "2026-10-14",
    groups: [
      {
        title: N_("Settings"),
        items: [
          N_("Settings now show whether Drift is your default browser, with a card that has a mascot, and a button that takes you to the Windows page where you make the choice."),
        ],
      },
    ],
  },
  {
    id: "2026-10-14-auto-update",
    date: "2026-10-14",
    groups: [
      {
        title: N_("Updates"),
        items: [
          N_("The browser can now update itself: it looks for a new version every few hours, downloads it in the background and installs it when you close it. It can be switched off in Settings."),
        ],
      },
    ],
  },
  {
    id: "2026-10-14-genie-minimize",
    date: "2026-10-14",
    groups: [
      {
        title: N_("Window"),
        items: [
          N_("The window now squeezes into its taskbar button when you minimize it and grows back out of it when you open it again (the genie effect), whether you use the taskbar or the minimize button. Coming back from the taskbar is also smoother."),
        ],
      },
    ],
  },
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
      {
        title: N_("Downloads"),
        items: [
          N_("A finished download opens with a click on its row, and each file shows an icon for its kind: music, video, picture, document, archive, program and more."),
          N_("The \"Program\" badge on a download is amber now instead of alarm red."),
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
      {
        title: N_("Downloads"),
        items: [
          N_("A finished download opens with a click on its row, and each file shows an icon for its kind: music, video, picture, document, archive, program and more."),
          N_("The \"Program\" badge on a download is amber now instead of alarm red."),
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

export const LATEST_CHANGELOG_ID = CHANGELOG[0].id;
