//! Optional password on the hidden-bookmarks page.
//!
//! # What this is, and what it is not
//!
//! It keeps hidden bookmarks off the screen until a password is typed: the
//! hidden page won't list them, the bookmarks manager won't reveal them, and
//! the address bar won't suggest them. That is a lock on the *browser's own
//! views*, and it is worth being exact about what that does and does not
//! protect against.
//!
//! It does **not** encrypt anything. The bookmarks stay in `bookmarks.json`
//! in the profile directory in plain text, exactly as before, and anyone who
//! can read that file — or run any other program as this user — can read
//! them without ever meeting this password. Encrypting them would mean
//! holding a key derived from the password for the whole session and
//! rewriting the store on every change, which is a different and much larger
//! feature; this is the small one, and it is honest about its size.
//!
//! So: good for keeping a page off a shoulder-surfer's screen, or off the
//! screen of someone borrowing the machine for five minutes. Not a safe.
//!
//! # How the password is stored
//!
//! Never in the clear, and never recoverably. A random 16-byte salt is
//! generated when the password is set, and the stored value is Argon2id over
//! `salt || password` — the deliberately expensive answer to the obvious
//! attack, which is running a word list against the stored hash.
//! Verification repeats the computation and compares in constant time, so a
//! wrong guess leaks nothing through timing.
//!
//! Argon2id rather than the iterated SHA-256 this used to use, and the
//! reason is worth stating because the old choice looked adequate: 200,000
//! rounds sounds like a lot, but SHA-256 is built to be cheap and parallel,
//! so a GPU runs a wordlist against it in minutes. Argon2id costs 64 MiB per
//! guess as well as time, which is what actually removes the attacker's
//! hardware advantage. Which function produced a stored hash is recorded in
//! the file (see `Kdf`), so a lock written by an older build still opens —
//! and is silently upgraded the first time it does.
//!
//! Losing the password therefore means the bookmarks can only be reached by
//! clearing the lock file (or reading the JSON directly) — there is nothing
//! to recover it from, which is the point of storing a hash rather than the
//! password.

use parking_lot::Mutex;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Rounds of SHA-256 applied to `salt || password` by [`Kdf::LegacySha256`].
///
/// Kept only to verify a password stored by an older build — see [`Kdf`].
const ITERATIONS: u32 = 200_000;

const SALT_LEN: usize = 16;

/// Argon2id cost. 64 MiB and three passes is the same shape
/// `backup::crypto` uses; the point of both is that the memory, not just the
/// time, is what an attacker has to spend per guess.
const M_COST_KIB: u32 = 64 * 1024;
const T_COST: u32 = 3;
const P_COST: u32 = 1;

/// Which function turned the password into the stored hash.
///
/// Stored in the file rather than assumed, so the answer can change without
/// locking anybody out of bookmarks they still know the password to.
///
/// The original was 200,000 rounds of SHA-256, and the problem with it is
/// what SHA-256 is *for*: it is cheap and parallel, which is exactly the
/// property a password hash must not have. Commodity GPUs compute it by the
/// billion per second, so the iteration count bought far less than it looked
/// like — a wordlist run against a stolen `hidden_lock.json` finishes in
/// minutes. Argon2id is memory-hard, so each guess costs 64 MiB as well as
/// time, and a GPU's thousands of cores stop being an advantage.
///
/// This lock has always been honest about its scope (see the module doc: it
/// hides a page, it does not encrypt the bookmarks). Within that scope the
/// stored hash is still the one artifact worth attacking, because people
/// reuse passwords — so it is worth hashing properly.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default, Debug)]
enum Kdf {
    /// Iterated SHA-256. Only ever read, never written: a password that
    /// verifies against one of these is immediately re-hashed with
    /// `Argon2id` (see `HiddenLockState::unlock`).
    #[default]
    #[serde(rename = "sha256-iter")]
    LegacySha256,
    #[serde(rename = "argon2id")]
    Argon2id,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LockData {
    /// Hex-encoded salt and hash. Absent together — no password set.
    salt: Option<String>,
    hash: Option<String>,
    /// Absent in a file written before the lock had more than one KDF, which
    /// is exactly when it was the legacy one — so the `Default` is correct
    /// rather than merely convenient.
    #[serde(default)]
    kdf: Kdf,
}

/// Consecutive wrong answers tolerated before `unlock` starts making the
/// caller wait. Three is enough to cover ordinary mistyping.
const FREE_ATTEMPTS: u32 = 3;

/// Ceiling on the backoff, so a locked-out session recovers in a minute
/// rather than becoming permanently unusable after a child mashes the
/// keyboard.
const MAX_BACKOFF: std::time::Duration = std::time::Duration::from_secs(8);

pub struct HiddenLockState {
    data: Mutex<LockData>,
    file_path: PathBuf,
    /// Whether the password has been entered since the browser started.
    ///
    /// Deliberately in memory only: a lock that stays open across restarts
    /// is not a lock, and this is the one piece of state that must not
    /// outlive the session.
    unlocked: Mutex<bool>,
    /// Consecutive failed attempts, for the backoff in `unlock`.
    ///
    /// In memory rather than on disk, deliberately: persisting it would let
    /// a wrong guess outlive the session that made it, which turns a
    /// mistyped password into a lock-out. The attack this exists against —
    /// grinding guesses through the IPC command in one sitting — happens
    /// inside a session anyway.
    failed_attempts: Mutex<u32>,
    /// Held for the whole of `unlock`'s backoff-check-verify-record
    /// sequence, so concurrent calls actually queue one behind another
    /// instead of racing.
    ///
    /// `unlock_hidden_bookmarks` is registered `async` precisely so it runs
    /// off the main thread, which means nothing stops several calls from
    /// being in flight at once (any document on the app's own origin can
    /// invoke it — there is no per-command ACL). Without this, each call
    /// read `failed_attempts` for itself, slept the resulting delay
    /// *without holding that lock*, and only recorded its own result
    /// afterwards — so N concurrent calls all saw the same attempt count,
    /// all slept the same one delay together, and all verified in
    /// parallel, multiplying the effective guess rate by N instead of
    /// serializing to one guess per delay as the backoff intends.
    unlock_gate: Mutex<()>,
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

fn derive(kdf: Kdf, salt: &[u8], password: &str) -> Vec<u8> {
    match kdf {
        Kdf::Argon2id => {
            let params = argon2::Params::new(M_COST_KIB, T_COST, P_COST, Some(32))
                .expect("Argon2 parameters are constants and are valid");
            let argon =
                argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
            let mut key = vec![0u8; 32];
            argon
                .hash_password_into(password.as_bytes(), salt, &mut key)
                .expect("hashing into a correctly-sized buffer cannot fail");
            key
        }
        Kdf::LegacySha256 => {
            let mut current = Sha256::new();
            current.update(salt);
            current.update(password.as_bytes());
            let mut digest = current.finalize();
            for _ in 1..ITERATIONS {
                let mut next = Sha256::new();
                next.update(salt);
                next.update(digest);
                digest = next.finalize();
            }
            digest.to_vec()
        }
    }
}

/// Compares without an early exit, so the time taken says nothing about how
/// much of a wrong password was right.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

impl HiddenLockState {
    pub fn load(data_dir: PathBuf) -> Self {
        Self::load_named(data_dir, "hidden_lock.json")
    }

    /// The same lock kept in another file – the password on launch
    /// (`crate::app_lock`) is this very mechanism with its own password.
    pub fn load_named(data_dir: PathBuf, file_name: &str) -> Self {
        let file_path = data_dir.join(file_name);
        let data: LockData = crate::atomic_file::read_json_or_default(&file_path);
        HiddenLockState {
            data: Mutex::new(data),
            file_path,
            unlocked: Mutex::new(false),
            failed_attempts: Mutex::new(0),
            unlock_gate: Mutex::new(()),
        }
    }

    /// True once a password exists. Everything downstream keys off this:
    /// with no password there is nothing to unlock and no reason to ask.
    pub fn is_set(&self) -> bool {
        let data = self.data.lock();
        data.salt.is_some() && data.hash.is_some()
    }

    /// True when hidden bookmarks may be shown: either no password was ever
    /// set, or one was set and has been entered this session.
    pub fn is_open(&self) -> bool {
        !self.is_set() || *self.unlocked.lock()
    }

    /// Checks a password and, if it is right, opens the lock for the rest of
    /// the session. Returns whether it was right — a wrong password is an
    /// ordinary answer here, not an error.
    pub fn unlock(&self, password: &str) -> bool {
        // Held until this call is fully resolved — see `unlock_gate`'s doc
        // comment. A second call arriving while this one sleeps or verifies
        // simply blocks here until it finishes, so it sees this call's
        // (possibly incremented) `failed_attempts` and waits out the delay
        // that actually earns, rather than racing it on stale state.
        let _gate = self.unlock_gate.lock();
        self.wait_out_backoff();

        let (salt, expected, kdf) = {
            let data = self.data.lock();
            match (data.salt.as_ref(), data.hash.as_ref()) {
                (Some(salt), Some(hash)) => (from_hex(salt), from_hex(hash), data.kdf),
                _ => return true,
            }
        };
        let (Some(salt), Some(expected)) = (salt, expected) else {
            return false;
        };
        let ok = constant_time_eq(&derive(kdf, &salt, password), &expected);
        if !ok {
            *self.failed_attempts.lock() += 1;
            return false;
        }
        *self.failed_attempts.lock() = 0;
        {
            *self.unlocked.lock() = true;
            if kdf != Kdf::Argon2id {
                self.rehash_with_argon2(password);
            }
        }
        ok
    }

    /// Sleeps for as long as the run of failures so far has earned.
    ///
    /// Doubling from a quarter of a second after `FREE_ATTEMPTS`, capped at
    /// `MAX_BACKOFF`. Blocking rather than returning an error on purpose:
    /// the caller is a Tauri command running on the runtime's thread pool,
    /// not the UI thread, and an error would simply be retried immediately —
    /// the delay *is* the mechanism. A person who mistyped waits a moment on
    /// their fourth try; a wordlist runs at eight seconds a guess.
    fn wait_out_backoff(&self) {
        let failures = *self.failed_attempts.lock();
        if failures < FREE_ATTEMPTS {
            return;
        }
        let steps = failures - FREE_ATTEMPTS;
        let delay = std::time::Duration::from_millis(250)
            .saturating_mul(1u32.checked_shl(steps.min(16)).unwrap_or(u32::MAX))
            .min(MAX_BACKOFF);
        std::thread::sleep(delay);
    }

    /// Re-derives an already-verified password under `Kdf::Argon2id` and
    /// writes it back, with a fresh salt.
    fn rehash_with_argon2(&self, password: &str) {
        let mut salt = [0u8; SALT_LEN];
        if getrandom::getrandom(&mut salt).is_err() {
            log::warn!("no system randomness; leaving the hidden-bookmarks lock on the old hash");
            return;
        }
        let hash = derive(Kdf::Argon2id, &salt, password);
        let mut data = self.data.lock();
        data.salt = Some(to_hex(&salt));
        data.hash = Some(to_hex(&hash));
        data.kdf = Kdf::Argon2id;
        crate::atomic_file::write_json_atomic(&self.file_path, &*data);
        log::info!("hidden-bookmarks lock upgraded to Argon2id");
    }

    /// Closes the lock again without changing the password — the "lock now"
    /// the page offers once it is open.
    pub fn lock(&self) {
        *self.unlocked.lock() = false;
    }

    /// Sets, changes or clears the password.
    ///
    /// `current` must match whenever one is already set: without that check
    /// an unlocked page could be silently re-locked with a password its user
    /// doesn't know, or the lock lifted by someone who never knew it.
    /// Clearing (`next` empty) leaves the lock open, since the person doing
    /// it has just proved they may see the bookmarks.
    pub fn set_password(&self, current: Option<&str>, next: Option<&str>) -> Result<(), String> {
        if self.is_set() {
            let current = current.unwrap_or_default();
            if !self.verify_without_opening(current) {
                return Err("That isn't the current password.".into());
            }
        }

        match next {
            Some(password) if !password.is_empty() => {
                let mut salt = [0u8; SALT_LEN];
                getrandom::getrandom(&mut salt).map_err(|e| e.to_string())?;
                let hash = derive(Kdf::Argon2id, &salt, password);
                let mut data = self.data.lock();
                data.salt = Some(to_hex(&salt));
                data.hash = Some(to_hex(&hash));
                data.kdf = Kdf::Argon2id;
                crate::atomic_file::write_json_atomic(&self.file_path, &*data);
                *self.unlocked.lock() = true;
            }
            _ => {
                let mut data = self.data.lock();
                data.salt = None;
                data.hash = None;
                data.kdf = Kdf::default();
                crate::atomic_file::write_json_atomic(&self.file_path, &*data);
                *self.unlocked.lock() = true;
            }
        }
        Ok(())
    }

    /// Drops the password without asking for it. Only for
    /// `reset_hidden_bookmarks`, which deletes everything the password was
    /// keeping out of sight first -- so forgetting it reveals nothing.
    pub fn forget(&self) {
        let mut data = self.data.lock();
        data.salt = None;
        data.hash = None;
        data.kdf = Kdf::default();
        crate::atomic_file::write_json_atomic(&self.file_path, &*data);
        *self.unlocked.lock() = true;
    }

    /// `unlock` without the side effect, for checking the *current* password
    /// while changing it.
    fn verify_without_opening(&self, password: &str) -> bool {
        let data = self.data.lock();
        let (Some(salt), Some(hash)) = (data.salt.as_ref(), data.hash.as_ref()) else {
            return true;
        };
        let (Some(salt), Some(expected)) = (from_hex(salt), from_hex(hash)) else {
            return false;
        };
        let kdf = data.kdf;
        drop(data);
        constant_time_eq(&derive(kdf, &salt, password), &expected)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> (tempfile::TempDir, HiddenLockState) {
        let dir = tempfile::tempdir().unwrap();
        let state = HiddenLockState::load(dir.path().to_path_buf());
        (dir, state)
    }

    #[test]
    fn a_profile_with_no_password_is_open() {
        let (_dir, state) = state();
        assert!(!state.is_set());
        assert!(state.is_open());
    }

    #[test]
    fn setting_a_password_locks_it_for_the_next_session() {
        let dir = tempfile::tempdir().unwrap();
        let state = HiddenLockState::load(dir.path().to_path_buf());
        state.set_password(None, Some("hunter2")).unwrap();
        assert!(state.is_set());
        assert!(state.is_open());

        let reloaded = HiddenLockState::load(dir.path().to_path_buf());
        assert!(reloaded.is_set());
        assert!(!reloaded.is_open());
        assert!(!reloaded.unlock("wrong"));
        assert!(!reloaded.is_open());
        assert!(reloaded.unlock("hunter2"));
        assert!(reloaded.is_open());
    }

    #[test]
    fn the_password_is_never_stored_in_the_clear() {
        let dir = tempfile::tempdir().unwrap();
        let state = HiddenLockState::load(dir.path().to_path_buf());
        state.set_password(None, Some("hunter2")).unwrap();
        let written = std::fs::read_to_string(dir.path().join("hidden_lock.json")).unwrap();
        assert!(
            !written.contains("hunter2"),
            "lock file leaked the password"
        );
    }

    /// Two profiles with the same password must not produce the same stored
    /// hash — that is what the salt is for.
    #[test]
    fn each_password_gets_its_own_salt() {
        let (_a_dir, a) = state();
        let (_b_dir, b) = state();
        a.set_password(None, Some("same")).unwrap();
        b.set_password(None, Some("same")).unwrap();
        assert_ne!(a.data.lock().hash, b.data.lock().hash);
    }

    #[test]
    fn changing_the_password_requires_the_old_one() {
        let (_dir, state) = state();
        state.set_password(None, Some("first")).unwrap();
        assert!(state.set_password(Some("wrong"), Some("second")).is_err());
        assert!(state.unlock("first"));
        state.set_password(Some("first"), Some("second")).unwrap();
        assert!(state.unlock("second"));
    }

    #[test]
    fn clearing_the_password_removes_the_lock_entirely() {
        let dir = tempfile::tempdir().unwrap();
        let state = HiddenLockState::load(dir.path().to_path_buf());
        state.set_password(None, Some("first")).unwrap();
        state.set_password(Some("first"), None).unwrap();
        assert!(!state.is_set());
        let reloaded = HiddenLockState::load(dir.path().to_path_buf());
        assert!(reloaded.is_open(), "a cleared lock came back on restart");
    }

    #[test]
    fn locking_again_closes_it_without_forgetting_the_password() {
        let (_dir, state) = state();
        state.set_password(None, Some("hunter2")).unwrap();
        state.lock();
        assert!(!state.is_open());
        assert!(state.unlock("hunter2"));
    }
}
