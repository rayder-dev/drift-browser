use parking_lot::Mutex;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::reader_mode::ReadingBlock;

/// A Reading Mode extraction (see `reader_mode::ReadingBlock`), persisted to
/// disk rather than just held live in the panel — the "offline article
/// cache" / "save as a note" feature. `blocks` is the same text-only,
/// script-free content `ReadingPanel.tsx` already renders safely, so saving
/// it doesn't introduce any new content-sanitization surface.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedArticle {
    pub id: String,
    pub url: String,
    pub title: String,
    pub site_name: String,
    pub blocks: Vec<ReadingBlock>,
    /// The user's own text, separate from the extracted article content —
    /// this is the "live note" half of the feature, editable independently
    /// of the (frozen, as-extracted) article snapshot above it.
    pub note: String,
    pub saved_at: i64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub struct SavedArticlesState {
    entries: Mutex<Vec<SavedArticle>>,
    file_path: PathBuf,
}

impl SavedArticlesState {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("saved_articles.json");
        let entries = crate::atomic_file::read_json_or_default(&file_path);
        SavedArticlesState {
            entries: Mutex::new(entries),
            file_path,
        }
    }

    fn save(&self, entries: &[SavedArticle]) {
        crate::atomic_file::write_json_atomic(&self.file_path, &entries);
    }

    pub fn list(&self) -> Vec<SavedArticle> {
        let mut entries = self.entries.lock().clone();
        entries.sort_by_key(|e| std::cmp::Reverse(e.saved_at));
        entries
    }

    pub fn is_saved(&self, url: &str) -> bool {
        self.entries.lock().iter().any(|e| e.url == url)
    }

    /// Overwrites an existing save for the same URL rather than duplicating
    /// it — re-saving an article (e.g. after the page changed) is meant to
    /// refresh the snapshot, not pile up copies. Keeps the previous entry's
    /// `id` and `note` when replacing, so a URL's saved note survives a
    /// re-save the same way `HistoryState::update_last_title` preserves
    /// identity across a title correction.
    pub fn add(
        &self,
        url: String,
        title: String,
        site_name: String,
        blocks: Vec<ReadingBlock>,
    ) -> SavedArticle {
        let mut entries = self.entries.lock();
        if let Some(existing) = entries.iter_mut().find(|e| e.url == url) {
            existing.title = title;
            existing.site_name = site_name;
            existing.blocks = blocks;
            existing.saved_at = now_ms();
            let updated = existing.clone();
            self.save(&entries);
            return updated;
        }
        let entry = SavedArticle {
            id: format!("{}-{}", now_ms(), entries.len()),
            url,
            title,
            site_name,
            blocks,
            note: String::new(),
            saved_at: now_ms(),
        };
        entries.push(entry.clone());
        self.save(&entries);
        entry
    }

    pub fn remove(&self, id: &str) {
        let mut entries = self.entries.lock();
        entries.retain(|e| e.id != id);
        self.save(&entries);
    }

    pub fn update_note(&self, id: &str, note: String) -> Option<SavedArticle> {
        let mut entries = self.entries.lock();
        let entry = entries.iter_mut().find(|e| e.id == id)?;
        entry.note = note;
        let updated = entry.clone();
        self.save(&entries);
        Some(updated)
    }
}
