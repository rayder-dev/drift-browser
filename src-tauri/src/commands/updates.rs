//! Checking for, and installing, a new version of the browser.
//!
//! The plugin does the work; this is the surface the chrome talks to, so the
//! frontend never has to reason about the updater's own types.
//!
//! # What makes this safe to point at the internet
//!
//! Every bundle is signed, and `tauri-plugin-updater` verifies that signature
//! against `plugins.updater.pubkey` in `tauri.conf.json` before it installs
//! anything. There is no flag to skip it. So an endpoint that is compromised,
//! impersonated, or simply wrong cannot deliver a payload — the worst it can
//! do is offer one that fails verification and is discarded.
//!
//! Nothing here runs on its own. The check is started by the Settings page,
//! and installing is a second, separate act by the user: a browser that
//! replaced itself underneath somebody mid-download is worse than one that
//! waits to be asked.

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

/// What a check found, in the shape the Settings page renders.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub available: bool,
    /// The offered version, when there is one.
    pub version: Option<String>,
    /// Release notes, when the endpoint supplied them.
    pub notes: Option<String>,
    /// The version currently running, so the page can say "you are on X".
    pub current_version: String,
}

/// Asks the update endpoint whether there is anything newer.
///
/// `async` because it makes a network request; a plain `#[tauri::command]`
/// would run this on the main thread and freeze every tab for the duration
/// of a round trip to a server that may not answer.
#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> Result<UpdateStatus, String> {
    let current_version = app.package_info().version.to_string();

    let updater = app
        .updater()
        .map_err(|e| format!("the updater is not configured: {e}"))?;

    match updater.check().await {
        Ok(Some(update)) if !is_genuine_upgrade(&current_version, &update.version, &update.signature) => {
            log::warn!(
                "update {} refused: not newer than {current_version}, or not the version its signature names",
                update.version
            );
            Ok(UpdateStatus {
                available: false,
                version: None,
                notes: None,
                current_version,
            })
        }
        Ok(Some(update)) => Ok(UpdateStatus {
            available: true,
            version: Some(update.version.clone()),
            notes: update.body.clone(),
            current_version,
        }),
        Ok(None) => Ok(UpdateStatus {
            available: false,
            version: None,
            notes: None,
            current_version,
        }),
        Err(e) => Err(format!("could not check for updates: {e}")),
    }
}

/// Downloads and installs the offered update, then restarts into it.
///
/// Re-checks rather than trusting a handle held since `check_for_update`:
/// the two are separate user actions with a person's reading time between
/// them, and the endpoint may have moved on. Checking again costs one
/// request and removes a stale-state case entirely.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    let updater = app
        .updater()
        .map_err(|e| format!("the updater is not configured: {e}"))?;

    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("could not check for updates: {e}"))?
    else {
        return Err("there is no update to install".to_string());
    };
    let current_version = app.package_info().version.to_string();
    if !is_genuine_upgrade(&current_version, &update.version, &update.signature) {
        return Err("the offered update does not match its signature".to_string());
    }

    update
        .download_and_install(|_chunk, _total| {}, || {})
        .await
        .map_err(|e| format!("could not install the update: {e}"))?;

    // Deferred state (session, settings, downloads) is written on a
    // background thread — see `atomic_file::Persister`. Restarting without
    // flushing would lose whatever had not reached disk yet, which on a
    // browser is the open tabs.
    crate::atomic_file::Persister::global().flush();
    app.restart();
}

/// Whether `offered` is really a newer release, as the signature itself says.
///
/// The signature proves the bytes were published by us, not *which* release
/// they are: a compromised update server could offer an old, genuinely
/// signed build with a vulnerability in it under a new version number, and
/// the signature check alone would pass it. The minisign signature carries a
/// signed "trusted comment" naming the file it was made for
/// (`file:Drift_0.2.0_x64-setup.nsis.zip`), and that name includes the
/// version. So the offer must be newer than what is running *and* be the
/// version its own signature names -- the server can no longer pick the
/// number independently of the bytes.
fn is_genuine_upgrade(current: &str, offered: &str, signature: &str) -> bool {
    let newer = match (parse_version(offered), parse_version(current)) {
        (Some(o), Some(c)) => o > c,
        _ => false,
    };
    newer && signed_file_name(signature).is_some_and(|file| file.contains(&format!("_{offered}_")))
}

/// "1.2.3" -> [1, 2, 3]; anything else is not a version.
fn parse_version(v: &str) -> Option<Vec<u64>> {
    let core = v.trim().trim_start_matches('v').split(['-', '+']).next()?;
    core.split('.').map(|p| p.parse().ok()).collect()
}

/// The `file:` in the signature's trusted comment. The updater's signature
/// string is the base64 of a minisign `.sig` file.
fn signed_file_name(signature: &str) -> Option<String> {
    use base64::Engine;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(signature.trim())
        .ok()?;
    let text = String::from_utf8(raw).ok()?;
    let comment = text
        .lines()
        .find_map(|l| l.strip_prefix("trusted comment:"))?;
    comment
        .split_whitespace()
        .find_map(|part| part.strip_prefix("file:"))
        .map(str::to_string)
}

#[cfg(test)]
mod downgrade_tests {
    use super::*;
    use base64::Engine;

    fn sig_for(file: &str) -> String {
        let text = format!(
            "untrusted comment: signature from tauri secret key
RUQ...
trusted comment: timestamp:1700000000	file:{file}
abc==
"
        );
        base64::engine::general_purpose::STANDARD.encode(text)
    }

    #[test]
    fn a_newer_version_named_by_its_signature_is_accepted() {
        assert!(is_genuine_upgrade("0.1.0", "0.2.0", &sig_for("Drift_0.2.0_x64-setup.nsis.zip")));
    }

    /// An old, genuinely signed build offered under a new number.
    #[test]
    fn an_old_build_under_a_new_number_is_refused() {
        assert!(!is_genuine_upgrade("0.1.0", "0.9.0", &sig_for("Drift_0.0.5_x64-setup.nsis.zip")));
    }

    #[test]
    fn the_same_or_an_older_version_is_refused() {
        assert!(!is_genuine_upgrade("0.2.0", "0.2.0", &sig_for("Drift_0.2.0_x64-setup.nsis.zip")));
        assert!(!is_genuine_upgrade("0.2.0", "0.1.0", &sig_for("Drift_0.1.0_x64-setup.nsis.zip")));
    }

    #[test]
    fn a_signature_without_a_file_name_is_refused() {
        assert!(!is_genuine_upgrade("0.1.0", "0.2.0", "not base64 at all"));
    }
}
