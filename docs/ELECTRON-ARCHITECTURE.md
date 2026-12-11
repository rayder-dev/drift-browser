# Drift on Electron: architecture (Phase 2)

Decisions taken by the owner:

- The backend is rewritten in TypeScript (no Rust, no sidecar, no native addon).
- The existing extension system (`src-tauri/src/plugins`) is kept: same format,
  same signing, same management pages. Only the injection layer is re-done.
- Android is out of scope. Chrome Web Store extensions are not needed now, but the
  design must let `electron-chrome-extensions` be added later without a rewrite.

## 1. Layers

```
electron/
  shared/        types and channel names used by every layer (no Electron imports)
  main/          Electron main process (Node). Owns windows, tabs, sessions, storage
    engine/      the only place that touches Electron's window/tab/session APIs
    ipc/         command registry: validation, per-page access control
    commands/    one file per feature area; command names match the old Tauri names
    app-protocol.ts   drift-app:// scheme that serves the built UI (real origin, not file://)
    security.ts       navigation + window.open policy, trusted-sender check
  preload/       contextBridge surface for UI pages (tab pages get NO preload)
  renderer-shim/ drop-in replacements for @tauri-apps/api/{core,event,window,webview}
src/             the existing React UI, unchanged apart from the Vite aliases
```

### Why a shim instead of rewriting the UI calls

The UI reaches Tauri through four modules only (`core`, `event`, `window`,
`webview`; 32 imports in total) and about 213 distinct `invoke` command names.
Vite aliases `@tauri-apps/api/*` to `electron/renderer-shim/*`, so the React code
keeps calling `invoke("create_tab", {...})` and `listen("tabs-changed", ...)`.
The backend registers each command by the same name. A feature is ported by
writing its command handlers; the UI part needs no edits. The old and the new
build can share the same `src/`.

## 2. Engine abstraction

The UI never imports Electron. Inside the main process only `engine/` does.

| Class | Responsibility |
|---|---|
| `WindowManager` | creates `DriftWindow`s (a `BaseWindow`, a chrome view, later an overlay view); tab tear-off moves a view between windows |
| `TabManager` | **the only way** to create, close, move, activate or query tabs. Emits `created / closed / updated / activated`. Exposes the adapter surface `electron-chrome-extensions` needs (`createTab`, `selectTab`, `removeTab`, `getWindowOf`) |
| `SessionManager` | decides which Electron `Session` a tab uses and runs registered session initialisers on each new one |
| `BrowserEngine` | owns the three above; the single object the rest of main talks to |

Rules that keep the extension door open:

1. No feature calls `new WebContentsView` or `win.contentView.addChildView`
   directly. Everything goes through `TabManager`.
2. Everything a feature wants on a session (request filtering, preload scripts,
   downloads, permissions, user agent) is registered once with
   `SessionManager.onSessionCreated(fn)`. A later extension layer is one more
   initialiser.
3. Tabs are identified by string ids that are stable for the life of the tab;
   the `webContents` is looked up from the id, never stored in feature code.

## 3. Sessions and profiles

| Kind | Electron session | Persisted | Shared between tabs |
|---|---|---|---|
| Regular tabs | `persist:drift` | yes | yes, one session for all regular tabs of all windows |
| Profile *P* | `persist:profile-<P>` | yes | all tabs of that profile |
| Private window | `drift-private-<random>` (no `persist:`) | no, memory only, dropped when the window closes | tabs of that window |

Extensions per kind (current decision, revisit in Phase 4):

- Our own extensions are injected by a session initialiser, so they apply to
  every session; each extension's manifest says whether it runs in private
  windows (default: no).
- A future `electron-chrome-extensions` instance is bound to one session. It
  would be created for `persist:drift` first; profiles get their own instance.
  Private sessions get none unless the user opts in.

## 4. Security (mandatory, enforced in code)

- Every `WebContentsView` and window: `contextIsolation: true`,
  `nodeIntegration: false`, `sandbox: true`. Tab pages (web content) have **no
  preload at all**. Only the browser's own UI pages get the preload.
- UI pages are served from `drift-app://` (own origin, no `file://`). A strict
  CSP is sent as a response header for them.
- IPC: one channel, `drift:invoke`. The main process checks, for every call:
  1. the sender is a UI view we created (`senderFrame === sender.mainFrame`,
     origin `drift-app://app`),
  2. the page kind derived from its path (chrome, overlay, a given internal page),
  3. the command exists and lists that page kind in its `allow` set,
  4. the arguments pass the command's validator.
  Anything else is rejected and logged. This is the port of the old two-layer ACL
  (`capabilities/` + `ipc_scope.rs`); the old tables are the source for each
  command's `allow` list (`npm run check:ipc` stays the reference until parity).
- Navigation: tab pages may go to `http(s):` and a short allow-list of
  schemes; `window.open` is routed to `TabManager.create`; UI views can never
  navigate away from `drift-app://`.
- Electron fuses are set at build time (Phase 6): run-as-node off, cookie
  encryption on, asar integrity on.

## 5. Process model and the task manager

Each tab is a separate `WebContentsView`, hence its own renderer process
(Chromium's site-per-process can still add more for iframes). The Phase 1
prototype confirmed `app.getAppMetrics()` plus `webContents.getOSProcessId()`
maps processes to tab titles. Extension background pages will be hidden
`WebContents` created through `TabManager` with a `kind: "extension"` flag so
they show up with their own names.

## 6. Build and run

- UI: Vite, as now, with the aliases above (`vite --mode electron`).
- Main and preload: bundled with esbuild into `dist-electron/`.
- Dev: Vite dev server plus Electron pointing at it; Phase 2 ships only the
  skeleton and a smoke test.

## 7. What Phase 2 contains

Skeleton plus a smoke test, no feature ports: `engine/*`, the command registry
with a handful of tab commands under their old names, `security.ts`,
`app-protocol.ts`, the preload, the four shims, build scripts, and the document
you are reading. Feature porting starts in Phase 3.

## 8. Open items

- Verify every Electron API named here against electronjs.org when it is first
  used (names come from memory plus the Phase 1 prototype).
- `registerPreloadScript` for tab pages interacts with the "tab pages have no
  preload" rule: scripts injected for extensions run in an isolated world and
  talk to main through a per-extension channel, not through `window.drift`.
- Packaging: the translation worker (`dist-electron/assets/translation/translator-worker.cjs`) is started with
  `new Worker(path)`, so a packaged build must keep `assets/translation` outside the asar archive (`asarUnpack`).

## 9. Extensions, translation, media download (ported)

- **Extensions** (`electron/main/plugins`, `commands/plugins.ts`). Same `plugin.json`, `registry.json` and
  per-plugin `storage.json` as the Rust build. Each enabled plugin has a hidden background page: a
  `WebContentsView` that is never put in a window (so it does not keep the app open), in its own partition with
  every request refused except `data:`, `blob:`, `about:`. Its preload (`preload/pluginBg.ts`) exposes one call,
  `window.__DRIFT__.core.invoke`, which goes to its own IPC channel (`drift:plugin-invoke`). The plugin is named by
  the web contents id, never by anything the page says, and every command checks the permission the plugin was
  granted. Content scripts are run in the top frame of a matching tab after load, with a per-navigation nonce that
  a sub-frame cannot hold. A plugin's page is served at `drift-plugin://app/<id>/<file>` into a sandboxed iframe
  under `plugin-page.html`. Catalogue installs are checked against an Ed25519 signature (`signing.ts`).
- **Translation** (`electron/main/translation`, `commands/translation.ts`). bergamot-translator (Marian NMT) in its
  WebAssembly build, the one Firefox uses, in a worker thread. The models are the same Mozilla Remote Settings files
  the native build used, in the same folder layout, so models already on disk are reused. Language detection is
  `tinyld` plus the alphabet rules of the old `detect.rs`. Slower than the native engine (about 12 ms a paragraph
  on a desktop CPU); the engine sits behind `TranslationEngine`, so a native addon could replace it.
- **Media download** (`electron/main/downloads/{mediaSniffer,manifest,jobs,tools,failure}.ts`). Streams are noticed
  from response headers (`RequestPipeline.onHeadersReceived`). A plain file is handed to Electron's own downloader
  with the tab's cookies; HLS and DASH go through ffmpeg, then an own AES-128 segment downloader, then yt-dlp on
  the page. DRM-protected streams are refused. ffmpeg (Windows only) and yt-dlp are fetched once and checked
  against the checksum their release publishes.
