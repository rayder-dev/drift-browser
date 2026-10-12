# Self-update

The plumbing is in place and inert. Two values have to be supplied before it
does anything, and both are yours rather than the repository's: a signing
keypair, and somewhere to publish to.

Until then `plugins.updater.active` stays `false` in `src-tauri/tauri.conf.json`
and nothing checks anything. The Settings page reports the updater as not
configured rather than failing.

## What is already wired

| Piece | Where |
| --- | --- |
| Plugin registration | `src-tauri/src/lib.rs` |
| `check_for_update`, `install_update` | `src-tauri/src/commands/updates.rs` |
| Config block | `src-tauri/tauri.conf.json` → `plugins.updater` |

`install_update` flushes deferred state through `atomic_file::Persister`
before restarting. Without that, the open tabs — written on a background
thread — would be lost to the restart.

## 1. Generate a signing keypair

```sh
npm run tauri signer generate -- -w %USERPROFILE%\.drift\updater.key
```

Two things about the private key, both of which are easier to get right now
than to repair later:

- **Keep it off this machine's project tree and out of version control.** Anyone
  holding it can sign a build that every installed copy of Drift will accept and
  run.
- **Losing it ends the update channel.** The public key is baked into shipped
  binaries, so a new keypair cannot update the copies already out there. Back it
  up somewhere you would still have after losing this disk.

Give it a password when prompted. The build reads it from
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

## 2. Fill in the config

Put the printed **public** key in `pubkey`, point `endpoints` at wherever the
release manifest will live, and flip `active` to `true`:

```json
"updater": {
  "active": true,
  "endpoints": ["https://<your-host>/drift/{{target}}/{{arch}}/{{current_version}}"],
  "pubkey": "<the public key from step 1>",
  "windows": { "installMode": "passive" }
}
```

GitHub Releases works as a host without a server: point `endpoints` at a
`latest.json` published with each release.

## 3. Build signed bundles

```sh
set TAURI_SIGNING_PRIVATE_KEY=%USERPROFILE%\.drift\updater.key
set TAURI_SIGNING_PRIVATE_KEY_PASSWORD=<password>
npm run tauri build
```

`npm run release` passes `--no-bundle` and so produces no updater artifacts —
use `tauri build` for anything meant to be published.

## Why signature verification is not optional

`tauri-plugin-updater` verifies every bundle against `pubkey` before installing
and offers no way to skip it. That is what makes pointing a browser at a remote
update endpoint reasonable: a compromised, impersonated or simply
misconfigured endpoint cannot deliver a payload, only one that fails
verification and is discarded.

The corollary is the warning in step 1. The signature is the whole of the
trust model, so the private key is the whole of the risk.

## Deliberately not automatic

Nothing checks on a timer, and installing is a second explicit action after the
check. A browser that replaced itself underneath somebody mid-download would be
worse than one that waits to be asked.
