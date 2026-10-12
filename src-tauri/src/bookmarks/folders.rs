//! User-made bookmark folders.
//!
//! Bookmarks have always been grouped by the site they point at — derived,
//! never filed, so nothing to maintain and nothing to get wrong (see
//! `lib/bookmarkGroups.ts`). That answers "everything I saved on YouTube"
//! and nothing else: the six music videos and the five that aren't are one
//! undifferentiated `youtube.com` pile. Folders are the other axis, the one
//! only a person can supply — a name they chose, holding whatever they
//! decided belongs together.
//!
//! The two coexist rather than replace each other. A bookmark in a folder is
//! shown under that folder; one that was never filed keeps being grouped by
//! its site, which is what every existing profile's bookmarks are on the day
//! this arrives.
//!
//! A folder can also be *private* (`Folder::hidden`): it belongs to the
//! hidden-bookmarks page, is never listed anywhere else, and everything filed
//! into it is hidden by the same act. That is the folder-shaped version of
//! what hiding a single bookmark already did — "put this out of the way" —
//! and it is what makes the hidden page sortable rather than one long list.
//!
//! Kept in its own file (`bookmark_folders.json`) rather than added to
//! `bookmarks.json`: that file is a bare JSON array of bookmarks, and giving
//! it an object shape would mean a migration for every existing profile to
//! store a list that is perfectly happy on its own.

use parking_lot::Mutex;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    /// A private folder: it lives on the hidden-bookmarks page and nowhere
    /// else — not in the manager's sidebar, not on the bookmarks bar, and
    /// not in any "move to…" list outside that page. With a password set it
    /// is withheld in Rust along with the hidden bookmarks, so a page that
    /// shouldn't see it is never handed it.
    ///
    /// Everything filed here is hidden too, and that invariant is kept by
    /// the commands rather than hoped for: see
    /// `commands::bookmarks::set_bookmark_folder`. A private folder whose
    /// contents showed up on the bar would be private in name only.
    ///
    /// Defaulted, so folders made before this existed load as ordinary ones.
    #[serde(default)]
    pub hidden: bool,
    /// When this folder was last renamed or hidden — see the same field on
    /// `storage::Bookmark` for why `crate::sync` needs it and why `None` is
    /// a valid state rather than a missing one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
}

impl Folder {
    /// The instant used to order two copies of this folder against each
    /// other, falling back to creation for folders never edited since this
    /// field existed.
    pub fn changed_at(&self) -> i64 {
        self.updated_at.unwrap_or(self.created_at)
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Monotonic within the process, so an id is never reused — same reasoning
/// as `storage::next_id`, and for the same reason: these are React keys.
static NEXT_SUFFIX: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn next_id() -> String {
    let suffix = NEXT_SUFFIX.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("f{}-{}", now_ms(), suffix)
}

pub struct BookmarkFoldersState {
    folders: Mutex<Vec<Folder>>,
    file_path: PathBuf,
}

impl BookmarkFoldersState {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("bookmark_folders.json");
        let folders = crate::atomic_file::read_json_or_default(&file_path);
        BookmarkFoldersState {
            folders: Mutex::new(folders),
            file_path,
        }
    }

    fn save(&self, folders: &[Folder]) {
        crate::atomic_file::write_json_atomic(&self.file_path, &folders);
    }

    /// In the order they were made — the order they are shown in, so a new
    /// folder appears at the bottom of the list rather than jumping around
    /// the ones already there.
    /// Replaces the whole list with a merged view of it — see `crate::sync`.
    /// Wholesale, for the same reason `storage::BookmarksState::replace_all`
    /// is: a folder deleted elsewhere has to disappear here.
    pub fn replace_all(&self, merged: Vec<Folder>) {
        let mut folders = self.folders.lock();
        *folders = merged;
        self.save(&folders);
    }

    pub fn list(&self) -> Vec<Folder> {
        self.folders.lock().clone()
    }

    /// Two folders of the same kind may not share a name: the name is the
    /// only thing the user has to tell them apart with, so allowing "Music"
    /// twice would make the "move to…" menu unusable. Returns the existing
    /// folder in that case rather than erroring — asking for a folder that
    /// already exists is satisfied by the one that exists.
    ///
    /// Private and ordinary folders are checked separately, and deliberately:
    /// if a private "Music" matched an ordinary one, making a private folder
    /// while an ordinary one shares its name would hand back the *visible*
    /// folder, and everything filed into it in the belief that it was private
    /// would land on the bookmarks bar.
    pub fn create(&self, name: &str, hidden: bool) -> Result<Folder, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("A folder needs a name.".into());
        }
        let mut folders = self.folders.lock();
        if let Some(existing) = folders
            .iter()
            .find(|f| f.hidden == hidden && f.name.eq_ignore_ascii_case(name))
        {
            return Ok(existing.clone());
        }
        let folder = Folder {
            id: next_id(),
            name: name.to_string(),
            created_at: now_ms(),
            hidden,
            updated_at: Some(now_ms()),
        };
        folders.push(folder.clone());
        self.save(&folders);
        Ok(folder)
    }

    pub fn rename(&self, id: &str, name: &str) -> Result<(), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("A folder needs a name.".into());
        }
        let mut folders = self.folders.lock();
        let Some(hidden) = folders.iter().find(|f| f.id == id).map(|f| f.hidden) else {
            return Err("That folder no longer exists.".into());
        };
        if folders
            .iter()
            .any(|f| f.id != id && f.hidden == hidden && f.name.eq_ignore_ascii_case(name))
        {
            return Err(format!("There is already a folder called “{name}”."));
        }
        let Some(folder) = folders.iter_mut().find(|f| f.id == id) else {
            return Err("That folder no longer exists.".into());
        };
        folder.name = name.to_string();
        folder.updated_at = Some(now_ms());
        self.save(&folders);
        Ok(())
    }

    /// Moves a folder between private and ordinary.
    ///
    /// Refuses to collide with a folder of the kind being moved *into*: two
    /// folders called "Music" in the manager's sidebar are indistinguishable,
    /// and this is the one operation that could produce them.
    pub fn set_hidden(&self, id: &str, hidden: bool) -> Result<(), String> {
        let mut folders = self.folders.lock();
        let Some(name) = folders.iter().find(|f| f.id == id).map(|f| f.name.clone()) else {
            return Err("That folder no longer exists.".into());
        };
        if folders
            .iter()
            .any(|f| f.id != id && f.hidden == hidden && f.name.eq_ignore_ascii_case(&name))
        {
            return Err(format!(
                "There is already a{} folder called “{name}”.",
                if hidden { " private" } else { "n ordinary" }
            ));
        }
        let Some(folder) = folders.iter_mut().find(|f| f.id == id) else {
            return Err("That folder no longer exists.".into());
        };
        folder.hidden = hidden;
        folder.updated_at = Some(now_ms());
        self.save(&folders);
        Ok(())
    }

    /// Whether this id names a private folder. Unknown ids are not private —
    /// a bookmark filed into a folder that has since been deleted is simply
    /// unfiled, and nothing should be hidden on account of it.
    pub fn is_hidden(&self, id: &str) -> bool {
        self.folders.lock().iter().any(|f| f.id == id && f.hidden)
    }

    /// The ids of every private folder — what the commands need to decide
    /// which bookmarks must stay hidden.
    pub fn hidden_ids(&self) -> Vec<String> {
        self.folders
            .lock()
            .iter()
            .filter(|f| f.hidden)
            .map(|f| f.id.clone())
            .collect()
    }

    /// Removes the folder itself. Emptying it — putting its bookmarks back
    /// among the unfiled ones — is the caller's job (see
    /// `commands::bookmarks::delete_bookmark_folder`), since the bookmarks
    /// live in a different store.
    pub fn remove(&self, id: &str) {
        let mut folders = self.folders.lock();
        let before = folders.len();
        folders.retain(|f| f.id != id);
        if folders.len() != before {
            self.save(&folders);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> (tempfile::TempDir, BookmarkFoldersState) {
        let dir = tempfile::tempdir().unwrap();
        let state = BookmarkFoldersState::load(dir.path().to_path_buf());
        (dir, state)
    }

    #[test]
    fn folders_keep_the_order_they_were_made_in() {
        let (_dir, state) = state();
        state.create("Music", false).unwrap();
        state.create("Talks", false).unwrap();
        let names: Vec<String> = state.list().into_iter().map(|f| f.name).collect();
        assert_eq!(names, vec!["Music", "Talks"]);
    }

    #[test]
    fn a_name_is_required() {
        let (_dir, state) = state();
        assert!(state.create("   ", false).is_err());
    }

    #[test]
    fn asking_for_an_existing_folder_returns_that_one() {
        let (_dir, state) = state();
        let first = state.create("Music", false).unwrap();
        let again = state.create("  music ", false).unwrap();
        assert_eq!(first.id, again.id, "a second “Music” folder was created");
        assert_eq!(state.list().len(), 1);
    }

    /// The dangerous version of the case above: if the name check ignored
    /// `hidden`, this would hand back the visible folder and everything filed
    /// into "the private Music folder" would sit on the bookmarks bar.
    #[test]
    fn a_private_folder_may_share_a_name_with_an_ordinary_one() {
        let (_dir, state) = state();
        let open = state.create("Music", false).unwrap();
        let private = state.create("Music", true).unwrap();
        assert_ne!(open.id, private.id);
        assert!(state.is_hidden(&private.id));
        assert!(!state.is_hidden(&open.id));
        assert_eq!(state.hidden_ids(), vec![private.id]);
    }

    #[test]
    fn renaming_onto_another_folders_name_is_refused() {
        let (_dir, state) = state();
        let music = state.create("Music", false).unwrap();
        state.create("Talks", false).unwrap();
        assert!(state.rename(&music.id, "Talks").is_err());
        state.rename(&music.id, "Songs").unwrap();
        assert_eq!(state.list()[0].name, "Songs");
    }

    /// Renaming is scoped the same way creating is: a private "Talks" is not
    /// in the way of an ordinary folder becoming "Talks".
    #[test]
    fn renaming_ignores_folders_of_the_other_kind() {
        let (_dir, state) = state();
        let music = state.create("Music", false).unwrap();
        state.create("Talks", true).unwrap();
        state.rename(&music.id, "Talks").unwrap();
    }

    #[test]
    fn a_folder_can_be_made_private_and_ordinary_again() {
        let (_dir, state) = state();
        let music = state.create("Music", false).unwrap();
        state.set_hidden(&music.id, true).unwrap();
        assert!(state.is_hidden(&music.id));
        state.set_hidden(&music.id, false).unwrap();
        assert!(!state.is_hidden(&music.id));
    }

    /// The one move that could produce two same-named folders in one list.
    #[test]
    fn making_a_folder_private_is_refused_when_a_private_one_shares_its_name() {
        let (_dir, state) = state();
        let open = state.create("Music", false).unwrap();
        state.create("Music", true).unwrap();
        assert!(state.set_hidden(&open.id, true).is_err());
        assert!(
            !state.is_hidden(&open.id),
            "the folder was made private anyway"
        );
    }

    #[test]
    fn folders_survive_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let state = BookmarkFoldersState::load(dir.path().to_path_buf());
        let folder = state.create("Music", true).unwrap();
        let reloaded = BookmarkFoldersState::load(dir.path().to_path_buf());
        assert_eq!(reloaded.list().len(), 1);
        assert_eq!(reloaded.list()[0].id, folder.id);
        assert!(
            reloaded.list()[0].hidden,
            "a private folder came back ordinary"
        );
    }

    #[test]
    fn removing_takes_only_that_folder() {
        let (_dir, state) = state();
        let music = state.create("Music", false).unwrap();
        state.create("Talks", false).unwrap();
        state.remove(&music.id);
        let names: Vec<String> = state.list().into_iter().map(|f| f.name).collect();
        assert_eq!(names, vec!["Talks"]);
    }
}
