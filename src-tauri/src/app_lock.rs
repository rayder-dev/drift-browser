//! A password asked for when the browser starts.
//!
//! The same mechanism as the hidden-bookmarks lock (`bookmarks::lock`): an
//! Argon2id hash in a file of its own, a delay after repeated wrong answers,
//! and an "unlocked" flag that lives in memory only. And the same honesty
//! about what it is: it keeps the browser's window closed to whoever sits down
//! at the machine, until the password is typed. It does not encrypt the profile
//! on disk – anyone who can read the profile folder, or run a program as this
//! user, reads history and bookmarks without it.
//!
//! While the lock is closed the browser's window shows only the password
//! prompt: no tab is created, no session is restored, so nothing a person was
//! reading is on the screen behind it.

use crate::bookmarks::lock::HiddenLockState;

/// Its own type, so it can be managed next to the hidden-bookmarks lock –
/// Tauri keeps one state per type.
pub struct AppLockState(pub HiddenLockState);

impl AppLockState {
    pub fn load(data_dir: std::path::PathBuf) -> Self {
        AppLockState(HiddenLockState::load_named(data_dir, "app_lock.json"))
    }
}
