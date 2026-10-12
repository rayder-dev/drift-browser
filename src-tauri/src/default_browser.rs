//! "Make Drift the default browser".
//!
//! Two separate things, and it matters that they are separate:
//!
//! 1. **Registration.** Windows only lists an application in its
//!    default-apps UI if it has registered itself as capable of handling
//!    `http`/`https` — a set of keys under `HKCU\Software\Clients\
//!    StartMenuInternet`, a ProgID with a shell open command, and an entry
//!    in `RegisteredApplications`. Without them Drift simply does not appear
//!    as an option, no matter what the user clicks. That's what this module
//!    writes.
//!
//! 2. **Selection.** Actually *becoming* the default is deliberately not
//!    programmable on Windows 8 and later: the association is protected, and
//!    an app that tries to set it is at best ignored. Every browser, Chrome
//!    and Firefox included, therefore registers itself and then opens the
//!    Settings page for the user to confirm. So does this.
//!
//! Everything is written under `HKCU` — per-user, no elevation, and
//! reversible by the user from the same Settings page. Nothing is written to
//! `HKLM` or to any other application's keys.

#![cfg(windows)]

use tauri::AppHandle;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
    REG_OPTION_NON_VOLATILE, REG_SZ,
};

/// Name Windows shows for this application, and the key it lives under.
const APP_NAME: &str = "Drift";
/// ProgID for pages this browser opens — must be unique to this app.
const PROG_ID: &str = "DriftHTML";

/// Writes one `REG_SZ` value, creating the key path if needed.
fn write_string(path: &str, name: Option<&str>, value: &str) -> Result<(), String> {
    unsafe {
        let mut key = HKEY::default();
        let status = RegCreateKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(path),
            Some(0),
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            None,
            &mut key,
            None,
        );
        if status.is_err() {
            return Err(format!("could not create HKCU\\{path}: {status:?}"));
        }

        let wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes = std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
        let value_name = name.map(HSTRING::from);
        let status = RegSetValueExW(
            key,
            value_name
                .as_ref()
                .map(|n| PCWSTR(n.as_ptr()))
                .unwrap_or(PCWSTR::null()),
            Some(0),
            REG_SZ,
            Some(bytes),
        );
        let _ = RegCloseKey(key);
        if status.is_err() {
            return Err(format!("could not write HKCU\\{path}: {status:?}"));
        }
    }
    Ok(())
}

/// Registers this executable with Windows as a browser.
///
/// Idempotent: every value is overwritten with the same content on a repeat
/// run, and the paths are keyed by `APP_NAME`, so this can safely run again
/// after the executable moves (which is exactly when it must, since the
/// stored command line embeds its path).
pub fn register() -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("could not locate this executable: {e}"))?
        .to_string_lossy()
        .to_string();
    let open_command = format!("\"{exe}\" \"%1\"");
    let icon = format!("{exe},0");

    let client = format!(r"Software\Clients\StartMenuInternet\{APP_NAME}");
    write_string(&client, None, APP_NAME)?;
    write_string(&format!(r"{client}\DefaultIcon"), None, &icon)?;
    write_string(
        &format!(r"{client}\shell\open\command"),
        None,
        &format!("\"{exe}\""),
    )?;

    let caps = format!(r"{client}\Capabilities");
    write_string(&caps, Some("ApplicationName"), APP_NAME)?;
    write_string(&caps, Some("ApplicationDescription"), "Drift browser")?;
    for scheme in ["http", "https"] {
        write_string(&format!(r"{caps}\URLAssociations"), Some(scheme), PROG_ID)?;
    }
    for ext in [".htm", ".html"] {
        write_string(&format!(r"{caps}\FileAssociations"), Some(ext), PROG_ID)?;
    }

    let prog = format!(r"Software\Classes\{PROG_ID}");
    write_string(&prog, None, "Drift HTML Document")?;
    write_string(&format!(r"{prog}\DefaultIcon"), None, &icon)?;
    write_string(&format!(r"{prog}\shell\open\command"), None, &open_command)?;

    write_string(
        r"Software\RegisteredApplications",
        Some(APP_NAME),
        &format!(r"Software\Clients\StartMenuInternet\{APP_NAME}\Capabilities"),
    )?;

    Ok(())
}

/// Registers, then opens the Windows "Default apps" page so the user can
/// pick Drift. Returns once the page has been asked to open.
///
/// The two halves are reported separately on purpose: if registration fails
/// the Settings page would open without Drift in the list, and "nothing
/// happened" is the least useful thing to show someone.
#[tauri::command]
pub fn make_default_browser(app: AppHandle) -> Result<(), String> {
    register()?;

    use tauri_plugin_opener::OpenerExt;
    let target = format!("ms-settings:defaultapps?registeredAppUser={APP_NAME}");
    app.opener()
        .open_url(target, None::<&str>)
        .map_err(|e| format!("could not open Windows settings: {e}"))
}
