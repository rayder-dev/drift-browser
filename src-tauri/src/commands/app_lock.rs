use tauri::{AppHandle, Emitter, Manager};

use crate::app_lock::AppLockState;

/// Whether a launch password is set, and whether it has been entered since the
/// browser started.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppLockStatus {
    pub enabled: bool,
    pub unlocked: bool,
}

#[tauri::command]
pub fn get_app_lock_status(app: AppHandle) -> AppLockStatus {
    let lock = &app.state::<AppLockState>().0;
    AppLockStatus {
        enabled: lock.is_set(),
        unlocked: lock.is_open(),
    }
}

/// Checks the launch password. `false` is a wrong password, not a failure.
/// On the thread pool for the reason `unlock_hidden_bookmarks` gives: checking
/// derives an Argon2id hash, and a run of wrong guesses sleeps.
#[tauri::command(async)]
pub fn unlock_app(app: AppHandle, password: String) -> bool {
    let ok = app.state::<AppLockState>().0.unlock(&password);
    if ok {
        let _ = app.emit("app-lock-changed", get_app_lock_status(app.clone()));
    }
    ok
}

/// Sets, changes (`current` must match) or clears (`next` empty) the launch
/// password.
#[tauri::command(async)]
pub fn set_app_lock_password(
    app: AppHandle,
    current: Option<String>,
    next: Option<String>,
) -> Result<(), String> {
    app.state::<AppLockState>()
        .0
        .set_password(current.as_deref(), next.as_deref())?;
    let _ = app.emit("app-lock-changed", get_app_lock_status(app.clone()));
    Ok(())
}
