# Drift

A desktop web browser built on Electron (Chromium), React and TypeScript. Interface in English and Russian.

*Браузер на Electron с интерфейсом на русском и английском. Сборка описана ниже.*

## Features

- **Tabs:** horizontal or vertical strip, pinned tabs and groups, split view, tearing a tab off into its own window,
  sleeping of idle tabs, private tabs.
- **Ad and tracker blocking:** [adblock-rust](https://github.com/brave/adblock-rust) with EasyList, EasyPrivacy and
  uBlock Origin resources.
- **Privacy:** HTTPS-only mode, removal of tracking parameters, third-party cookie and referrer controls, WebRTC and
  fingerprinting protections, per-site permissions.
- **Translation** of pages on your own computer ([Bergamot](https://github.com/browsermt/bergamot-translator));
  language models are downloaded when first needed.
- **Bookmarks and history:** folders, a password-locked hidden section, import and export, search of page text.
- **Downloads,** including video through yt-dlp, which is downloaded when first needed.
- Reading mode, screenshots, developer tools panel, themes, plugins, encrypted backup and sync between devices.

## Status

An early version made for everyday use on **Windows**, which is the only platform it is tested on. The build
configuration also describes Linux and macOS packages, but they have not been tried. Installers are not code-signed
yet, so Windows warns before running one.

## Building from source

You need:

- [Node.js](https://nodejs.org/) 24
- [Rust](https://rustup.rs/): the ad-blocking engine is compiled from source during `npm ci`
- on Windows, the C++ build tools of Visual Studio

```sh
npm ci
npm run electron:smoke   # build and start
npm run dist             # build an installer into release/
```

## Checks

```sh
npm run electron:check   # types of the main process
npx tsc --noEmit         # types of the interface
npm test                 # interface tests
npm run electron:test    # main process tests
npm run lint
```

## Layout

| Folder | Contents |
| --- | --- |
| `electron/main` | main process: tabs, windows, blocking, storage, commands |
| `electron/preload` | the bridge between pages of the browser and the main process |
| `electron/assets` | filter lists, translation engine, icons, licence texts |
| `src` | interface (React) |
| `scripts` | build helpers |

More on the design: [docs/ELECTRON-ARCHITECTURE.md](docs/ELECTRON-ARCHITECTURE.md). Releases and updates:
[docs/UPDATER.md](docs/UPDATER.md).

## Licence

Drift is free software under the [GNU General Public License, version 3](LICENSE) or (at your option) any later
version. It comes with no warranty.

It includes work by other people under their own licences, among them uBlock Origin resources (GPL-3.0-or-later),
EasyList and EasyPrivacy (CC BY-SA 3.0), and bergamot-translator and adblock-rust (MPL-2.0). The full list is in
[THIRD-PARTY-NOTICES.txt](electron/assets/licenses/THIRD-PARTY-NOTICES.txt).
