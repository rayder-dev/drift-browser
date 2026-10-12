use tauri::{AppHandle, Emitter, Manager};

use crate::reader_mode::ReadingBlock;
use crate::saved_articles::storage::{SavedArticle, SavedArticlesState};

/// Persists a Reading Mode extraction — called from the reading panel's
/// "Save article" button with whatever `reading-mode-content` last handed
/// the frontend, so this never re-extracts on its own (the extraction
/// already happened; this just makes it outlive the panel closing).
#[tauri::command]
pub fn save_article(
    app: AppHandle,
    url: String,
    title: String,
    site_name: String,
    blocks: Vec<ReadingBlock>,
) -> SavedArticle {
    let saved = app
        .state::<SavedArticlesState>()
        .add(url, title, site_name, blocks);
    let _ = app.emit("saved-articles-changed", ());
    saved
}

#[tauri::command]
pub fn list_saved_articles(app: AppHandle) -> Vec<SavedArticle> {
    app.state::<SavedArticlesState>().list()
}

#[tauri::command]
pub fn is_article_saved(app: AppHandle, url: String) -> bool {
    app.state::<SavedArticlesState>().is_saved(&url)
}

#[tauri::command]
pub fn remove_saved_article(app: AppHandle, id: String) {
    app.state::<SavedArticlesState>().remove(&id);
    let _ = app.emit("saved-articles-changed", ());
}

#[tauri::command]
pub fn update_saved_article_note(app: AppHandle, id: String, note: String) -> Option<SavedArticle> {
    let updated = app.state::<SavedArticlesState>().update_note(&id, note);
    let _ = app.emit("saved-articles-changed", ());
    updated
}
