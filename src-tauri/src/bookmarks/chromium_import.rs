//! Reads bookmarks straight out of another Chromium-based browser's profile
//! on this machine.
//!
//! The existing import (`bookmarks::netscape`) needs the user to first find
//! the other browser's export command, produce an HTML file, and remember
//! where they put it. Chromium browsers all keep their bookmarks in a plain
//! JSON file at a predictable path, so the whole thing can be one button —
//! which is the difference between "I'll move over later" and actually
//! moving over.
//!
//! Read-only and local: nothing is written to the other browser's profile,
//! and nothing leaves the machine. A locked or missing file is reported as
//! "nothing found", never as an error the user has to interpret.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// One importable source found on disk.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSource {
    /// Stable id (`chrome`, `edge`, …) the frontend passes back to import.
    pub id: String,
    /// Shown to the user.
    pub label: String,
    /// How many bookmarks the file holds, so the button can say what it will
    /// actually do before it does it.
    pub count: usize,
}

/// A bookmark pulled out of another browser's file.
pub struct ImportedBookmark {
    pub url: String,
    pub title: String,
}

/// Browsers this knows how to read, as (id, label, path under the local app
/// data directory). All Chromium forks, all the same `Bookmarks` JSON.
const SOURCES: &[(&str, &str, &str)] = &[
    ("chrome", "Google Chrome", r"Google\Chrome\User Data"),
    ("edge", "Microsoft Edge", r"Microsoft\Edge\User Data"),
    ("brave", "Brave", r"BraveSoftware\Brave-Browser\User Data"),
    ("vivaldi", "Vivaldi", r"Vivaldi\User Data"),
    ("opera", "Opera", r"Opera Software\Opera Stable"),
];

/// Profile directories to look in, in order. "Default" is the one profile
/// nearly everyone has; the numbered ones exist as soon as someone adds a
/// second profile, and their bookmarks are just as importable.
const PROFILE_DIRS: &[&str] = &[
    "Default",
    "Profile 1",
    "Profile 2",
    "Profile 3",
    "Profile 4",
];

fn local_app_data() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
}

/// Every `Bookmarks` file belonging to one browser, across its profiles.
fn bookmark_files(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let direct = root.join("Bookmarks");
    if direct.is_file() {
        found.push(direct);
    }
    for profile in PROFILE_DIRS {
        let path = root.join(profile).join("Bookmarks");
        if path.is_file() {
            found.push(path);
        }
    }
    found
}

/// Walks the nested folder structure of a Chromium bookmarks file, flattening
/// every URL entry it finds. Folder names are dropped: this browser files
/// bookmarks by site (see `lib/bookmarkGroups.ts`), so imported folders have
/// nowhere to go — the bookmarks themselves are what matter.
fn collect(node: &serde_json::Value, out: &mut Vec<ImportedBookmark>) {
    match node.get("type").and_then(|t| t.as_str()) {
        Some("url") => {
            let url = node.get("url").and_then(|u| u.as_str()).unwrap_or_default();
            let keep = url.starts_with("http://")
                || url.starts_with("https://")
                || url.starts_with("javascript:");
            if !keep {
                return;
            }
            let title = node
                .get("name")
                .and_then(|n| n.as_str())
                .unwrap_or(url)
                .to_string();
            out.push(ImportedBookmark {
                url: url.to_string(),
                title,
            });
        }
        Some("folder") => {
            if let Some(children) = node.get("children").and_then(|c| c.as_array()) {
                for child in children {
                    collect(child, out);
                }
            }
        }
        _ => {}
    }
}

/// Parses one `Bookmarks` file. Every root (bookmark bar, "other", mobile)
/// is walked — a user's bookmarks live across all of them.
fn read_file(path: &Path) -> Vec<ImportedBookmark> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(roots) = json.get("roots").and_then(|r| r.as_object()) {
        for (_name, root) in roots {
            collect(root, &mut out);
        }
    }
    out
}

/// Everything one browser has, across all of its profiles, de-duplicated by
/// URL (the same page bookmarked in two profiles is still one bookmark).
pub fn read_source(id: &str) -> Vec<ImportedBookmark> {
    let Some(base) = local_app_data() else {
        return Vec::new();
    };
    let Some((_, _, rel)) = SOURCES.iter().find(|(sid, _, _)| *sid == id) else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for file in bookmark_files(&base.join(rel)) {
        for bookmark in read_file(&file) {
            if seen.insert(bookmark.url.clone()) {
                out.push(bookmark);
            }
        }
    }
    out
}

/// Most history entries taken from one browser profile. A long-used Chrome
/// holds hundreds of thousands of visits; the recent ones are what anyone
/// searches.
const HISTORY_LIMIT: i64 = 5000;

/// Chromium-based browsers store visit times as microseconds since 1601-01-01.
const WEBKIT_EPOCH_OFFSET_MS: i64 = 11_644_473_600_000;

/// One visit from another browser's history.
pub struct ImportedVisit {
    pub url: String,
    pub title: String,
    /// Unix epoch, milliseconds.
    pub visited_at: i64,
}

/// The most recent visits from every profile of one browser.
///
/// The `History` database is in use while that browser runs, so a copy is
/// read instead -- the import works whether or not the other browser is
/// open, and none of its files is ever written to.
pub fn read_history(id: &str) -> Vec<ImportedVisit> {
    let Some(base) = local_app_data() else {
        return Vec::new();
    };
    let Some((_, _, rel)) = SOURCES.iter().find(|(sid, _, _)| *sid == id) else {
        return Vec::new();
    };
    let root = base.join(rel);
    let mut out = Vec::new();
    // Opera keeps its profile in the source folder itself.
    let flat = root.join("History");
    if flat.is_file() {
        out.extend(read_history_file(&flat));
    }
    for profile in PROFILE_DIRS {
        let db = root.join(profile).join("History");
        if db.is_file() {
            out.extend(read_history_file(&db));
        }
    }
    out
}

fn read_history_file(db: &Path) -> Vec<ImportedVisit> {
    static COPIES: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = COPIES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let copy = std::env::temp_dir().join(format!(
        "drift-history-import-{}-{n}.sqlite",
        std::process::id()
    ));
    if std::fs::copy(db, &copy).is_err() {
        return Vec::new();
    }
    let result = (|| -> rusqlite::Result<Vec<ImportedVisit>> {
        let conn = rusqlite::Connection::open_with_flags(
            &copy,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        let mut stmt = conn.prepare(
            "SELECT urls.url, urls.title, visits.visit_time \
             FROM visits JOIN urls ON visits.url = urls.id \
             ORDER BY visits.visit_time DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map([HISTORY_LIMIT], |row| {
            let micros: i64 = row.get(2)?;
            Ok(ImportedVisit {
                url: row.get(0)?,
                title: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                visited_at: micros / 1000 - WEBKIT_EPOCH_OFFSET_MS,
            })
        })?;
        Ok(rows
            .filter_map(Result::ok)
            // Only the web: chrome://, file:// and extension pages mean
            // nothing here.
            .filter(|v| v.url.starts_with("https://") || v.url.starts_with("http://"))
            .filter(|v| v.visited_at > 0)
            .collect())
    })();
    let _ = std::fs::remove_file(&copy);
    result.unwrap_or_default()
}

/// Browsers actually installed on this machine that have bookmarks to offer.
/// An installed browser with an empty bookmark file is left out — offering
/// an import that would add nothing is just a dead end.
pub fn available_sources() -> Vec<ImportSource> {
    SOURCES
        .iter()
        .filter_map(|(id, label, _)| {
            let count = read_source(id).len();
            (count > 0).then(|| ImportSource {
                id: id.to_string(),
                label: label.to_string(),
                count,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree() -> serde_json::Value {
        serde_json::json!({
            "roots": {
                "bookmark_bar": {
                    "type": "folder",
                    "name": "Bookmarks bar",
                    "children": [
                        { "type": "url", "name": "Rust", "url": "https://rust-lang.org/" },
                        {
                            "type": "folder",
                            "name": "Nested",
                            "children": [
                                { "type": "url", "name": "Docs", "url": "https://doc.rust-lang.org/" }
                            ]
                        }
                    ]
                },
                "other": {
                    "type": "folder",
                    "name": "Other",
                    "children": [
                        { "type": "url", "name": "Bookmarklet", "url": "javascript:alert(1)" },
                        { "type": "url", "name": "Internal", "url": "chrome://settings" }
                    ]
                }
            }
        })
    }

    #[test]
    fn flattens_every_folder_including_nested_ones() {
        let mut out = Vec::new();
        for (_, root) in tree()["roots"].as_object().unwrap() {
            collect(root, &mut out);
        }
        let urls: Vec<&str> = out.iter().map(|b| b.url.as_str()).collect();
        assert!(urls.contains(&"https://rust-lang.org/"));
        assert!(urls.contains(&"https://doc.rust-lang.org/"));
    }

    /// Another browser's internal pages name documents that cannot be
    /// opened here at all, so importing them would produce bookmarks that
    /// only ever fail.
    #[test]
    fn skips_internal_pages_of_the_browser_being_imported_from() {
        let mut out = Vec::new();
        for (_, root) in tree()["roots"].as_object().unwrap() {
            collect(root, &mut out);
        }

        assert!(!out.iter().any(|b| b.url.starts_with("chrome://")));
    }

    /// Bookmarklets used to be dropped here, which silently lost part of
    /// what someone was importing. They are kept now that they can be run
    /// from the bookmark they live in — and are still not navigable, which
    /// is what stops an imported one from executing on its own (see
    /// `commands::bookmarks::run_bookmarklet` and `url_policy`).
    #[test]
    fn keeps_bookmarklets() {
        let mut out = Vec::new();
        for (_, root) in tree()["roots"].as_object().unwrap() {
            collect(root, &mut out);
        }

        assert!(out.iter().any(|b| b.url == "javascript:alert(1)"));
        assert_eq!(out.len(), 3);
    }

    #[test]
    fn an_untitled_entry_falls_back_to_its_url() {
        let mut out = Vec::new();
        collect(
            &serde_json::json!({ "type": "url", "url": "https://a.test/" }),
            &mut out,
        );
        assert_eq!(out[0].title, "https://a.test/");
    }

    #[test]
    fn unparseable_json_yields_nothing_rather_than_failing() {
        let dir = std::env::temp_dir().join("drift-import-test");
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("Bookmarks");
        std::fs::write(&path, "{ not json").unwrap();
        assert!(read_file(&path).is_empty());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn history_is_read_newest_first_in_unix_ms_and_web_only() {
        let dir = std::env::temp_dir().join(format!("drift-hist-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("History");
        {
            let conn = rusqlite::Connection::open(&db).unwrap();
            conn.execute_batch(
                "CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT);
                 CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER);
                 INSERT INTO urls VALUES (1, 'https://a.example/', 'A');
                 INSERT INTO urls VALUES (2, 'chrome://settings/', 'Settings');
                 INSERT INTO urls VALUES (3, 'http://b.example/', NULL);
                 INSERT INTO visits VALUES (1, 1, 13300000000000000);
                 INSERT INTO visits VALUES (2, 2, 13300000000000001);
                 INSERT INTO visits VALUES (3, 3, 13300000001000000);",
            )
            .unwrap();
        }
        let visits = read_history_file(&db);
        assert_eq!(visits.len(), 2, "chrome:// dropped");
        assert_eq!(visits[0].url, "http://b.example/");
        assert_eq!(visits[0].title, "");
        assert_eq!(visits[1].visited_at, 13_300_000_000_000 - WEBKIT_EPOCH_OFFSET_MS);
        assert!(db.is_file(), "the original is left alone");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
