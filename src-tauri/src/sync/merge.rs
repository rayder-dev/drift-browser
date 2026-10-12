//! Reconciling what several machines each believe, without a server to
//! arbitrate.
//!
//! Everything here is a pure function over values. Nothing reads a file,
//! locks a mutex or asks the clock — `mod.rs` does all of that and hands the
//! results in. That is what makes the awkward cases (a deletion racing an
//! edit, two machines bookmarking the same page while both offline) testable
//! at all, and they are the cases that decide whether sync is trustworthy.
//!
//! ## Why state, and not a log of changes
//!
//! Each device publishes *everything it currently believes* — its bookmarks,
//! its folders, its visits, and the deletions it knows about — rather than a
//! journal of operations since last time. A journal is smaller and, in a
//! system where a device can miss a file, wrong: skip one entry and every
//! later one applies to a state that never existed. A full state can be
//! merged with any other full state, in any order, any number of times, and
//! lands in the same place. A device that was off for a month, or whose file
//! was restored from an old copy, converges instead of corrupting.
//!
//! ## Last write wins, and what that costs
//!
//! Two edits to the same bookmark are ordered by their timestamps and the
//! later one is taken whole. This does lose the earlier edit — that is what
//! "wins" means — and it leans on the machines' clocks being roughly in
//! agreement. Both are accepted deliberately: the records here are small and
//! independent (a bookmark's folder, a folder's name), so there is no
//! partial state to stitch together and nothing that a merge could make
//! incoherent. The alternative — surfacing a conflict for a person to
//! resolve — asks them to arbitrate which of two names their own folder has,
//! which is not a question anybody wants.
//!
//! ## A deletion has to outlast the thing it deleted
//!
//! Removing a record cannot simply be its absence: the other device still
//! has it, and merging "present" with "absent" would put it straight back.
//! Every deletion therefore leaves a *tombstone* — the id, and when it was
//! deleted — which travels with the state and outranks any copy older than
//! itself. Because it is a timestamp comparison and not a flag, a record
//! that was deleted on one machine and then genuinely re-created on another
//! survives, which is the behaviour a person expects when they delete a
//! bookmark and later bookmark that page again.
//!
//! Tombstones are pruned after `TOMBSTONE_TTL_MS`, since keeping them
//! forever means a file that only grows. The tradeoff is real and has a
//! sharp edge: a device that syncs for the first time in longer than that
//! re-introduces everything it deleted while away. Ninety days is long
//! enough that this needs a machine to have been genuinely abandoned.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::bookmarks::folders::Folder;
use crate::bookmarks::storage::{canonical_url, Bookmark};
use crate::history::storage::HistoryEntry;

/// How long a deletion is remembered. See the module note on the edge.
pub const TOMBSTONE_TTL_MS: i64 = 90 * 24 * 60 * 60 * 1000;

/// Everything sync knows how to carry, as one machine currently has it.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Snapshot {
    pub bookmarks: Vec<Bookmark>,
    pub folders: Vec<Folder>,
    pub history: Vec<HistoryEntry>,
}

/// Deletions, as id → when it was deleted.
///
/// History has no id, so its key is the visit's natural one — the URL and
/// the instant — joined by a tab, which cannot occur in either half.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Tombstones {
    pub bookmarks: HashMap<String, i64>,
    pub folders: HashMap<String, i64>,
    pub history: HashMap<String, i64>,
}

/// The key a visit is identified by, here and in `Tombstones::history`.
pub fn visit_key(entry: &HistoryEntry) -> String {
    format!("{}\t{}", entry.url, entry.visited_at)
}

impl Tombstones {
    fn absorb(&mut self, other: &Tombstones) {
        for (map, incoming) in [
            (&mut self.bookmarks, &other.bookmarks),
            (&mut self.folders, &other.folders),
            (&mut self.history, &other.history),
        ] {
            for (key, &at) in incoming {
                let entry = map.entry(key.clone()).or_insert(at);
                if at > *entry {
                    *entry = at;
                }
            }
        }
    }

    /// Drops deletions old enough that every device has long since applied
    /// them. `now` is passed rather than read so tests can age them.
    pub fn prune(&mut self, now: i64) {
        let cutoff = now - TOMBSTONE_TTL_MS;
        self.bookmarks.retain(|_, at| *at >= cutoff);
        self.folders.retain(|_, at| *at >= cutoff);
        self.history.retain(|_, at| *at >= cutoff);
    }

    /// Only the tests ask this — kept because "did that derive anything at
    /// all?" is the question they are actually asking.
    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.bookmarks.is_empty() && self.folders.is_empty() && self.history.is_empty()
    }
}

/// One device's published state — the whole content of its file in the
/// shared folder.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DevicePayload {
    pub version: u32,
    pub device_id: String,
    /// Shown in the settings panel so a person can tell which machine is
    /// which. Never used to identify anything — that is `device_id`'s job.
    pub device_name: String,
    pub updated_at: i64,
    #[serde(flatten)]
    pub snapshot: Snapshot,
    pub tombstones: Tombstones,
}

/// What a merge changed, for the status line in settings. Counts records
/// that arrived or left locally, not records examined.
#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeStats {
    pub bookmarks_added: usize,
    pub bookmarks_removed: usize,
    pub folders_added: usize,
    pub history_added: usize,
}

/// The deletions implied by what is here now versus what this device last
/// published.
///
/// Deriving them by comparison, rather than recording each deletion as it
/// happens, is what keeps sync out of the bookmark and history code
/// entirely: no call site had to learn that sync exists. It is sound because
/// the comparison is against *this device's own* last published state — a
/// record it never published cannot have been deleted from anyone's view but
/// its own, and a record that arrived in a merge is published by the sync
/// that applied it, so the next comparison sees it.
///
/// The one thing it cannot see is a record created and deleted between two
/// syncs. That is also the one case where nothing needs to be said, since no
/// other device ever heard of it.
pub fn derive_tombstones(published: &Snapshot, current: &Snapshot, now: i64) -> Tombstones {
    let mut out = Tombstones::default();

    let live: std::collections::HashSet<&str> =
        current.bookmarks.iter().map(|b| b.id.as_str()).collect();
    for bookmark in &published.bookmarks {
        if !live.contains(bookmark.id.as_str()) {
            out.bookmarks.insert(bookmark.id.clone(), now);
        }
    }

    let live: std::collections::HashSet<&str> =
        current.folders.iter().map(|f| f.id.as_str()).collect();
    for folder in &published.folders {
        if !live.contains(folder.id.as_str()) {
            out.folders.insert(folder.id.clone(), now);
        }
    }

    let live: std::collections::HashSet<String> = current.history.iter().map(visit_key).collect();
    let oldest_kept = current.history.iter().map(|e| e.visited_at).min();
    for entry in &published.history {
        let key = visit_key(entry);
        if live.contains(&key) {
            continue;
        }
        match oldest_kept {
            Some(oldest) if entry.visited_at < oldest => continue,
            _ => {
                out.history.insert(key, now);
            }
        }
    }

    out
}

/// Keeps whichever of two records was changed last, breaking a tie on the
/// records' own contents so that two devices merging the same pair in
/// opposite orders still agree.
///
/// The tie-break has to be something the two copies *differ* in. It used to
/// be the id, which cannot work here: the id is the map key, so both copies
/// of a tied record carry the same one and the comparison collapsed to
/// "whichever was seen first" — and that order is each device's own (its
/// local state, then its peers). Two devices that edited one bookmark within
/// the same millisecond would each keep their own version and stay that way,
/// since neither edit is newer than the other for any later merge to settle.
/// Ranking by content instead makes the choice a maximum over a total order,
/// which every device arrives at independently.
fn keep_later<T, K, F>(map: &mut HashMap<K, T>, key: K, candidate: T, rank: F)
where
    K: std::hash::Hash + Eq,
    F: Fn(&T) -> (i64, String),
{
    match map.get(&key) {
        Some(existing) if rank(existing) >= rank(&candidate) => {}
        _ => {
            map.insert(key, candidate);
        }
    }
}

/// Separator for the content keys below: a control character, so it cannot
/// occur in a title or a name and let one field's text impersonate the next.
const FIELD_SEP: char = '\u{1}';

/// What distinguishes two copies of one bookmark: everything about it a
/// person can change. Only ever compared, never shown.
fn bookmark_content(b: &Bookmark) -> String {
    format!(
        "{}{FIELD_SEP}{}{FIELD_SEP}{}{FIELD_SEP}{}",
        b.url,
        b.title,
        b.folder_id.as_deref().unwrap_or(""),
        b.hidden
    )
}

/// The same for a folder — see `bookmark_content`.
fn folder_content(f: &Folder) -> String {
    format!("{}{FIELD_SEP}{}", f.name, f.hidden)
}

/// Merges this device's own state with every other device's, returning the
/// state this device should now hold.
///
/// `local_tombstones` are this device's accumulated deletions (including the
/// ones just derived); the remotes bring their own. Everything is unioned
/// before anything is dropped, so a deletion from a third device applies
/// even to a record only two others had.
pub fn merge(
    local: &Snapshot,
    local_tombstones: &Tombstones,
    remotes: &[DevicePayload],
    history_cap: usize,
) -> (Snapshot, Tombstones, MergeStats) {
    let mut tombstones = local_tombstones.clone();
    for remote in remotes {
        tombstones.absorb(&remote.tombstones);
    }

    let mut bookmarks: HashMap<String, Bookmark> = HashMap::new();
    let mut folders: HashMap<String, Folder> = HashMap::new();
    let mut history: HashMap<String, HistoryEntry> = HashMap::new();

    let every_snapshot = std::iter::once(local).chain(remotes.iter().map(|r| &r.snapshot));
    for snapshot in every_snapshot {
        for bookmark in &snapshot.bookmarks {
            let id = bookmark.id.clone();
            keep_later(&mut bookmarks, id, bookmark.clone(), |b| {
                (b.changed_at(), bookmark_content(b))
            });
        }
        for folder in &snapshot.folders {
            let id = folder.id.clone();
            keep_later(&mut folders, id, folder.clone(), |f| {
                (f.changed_at(), folder_content(f))
            });
        }
        for entry in &snapshot.history {
            let key = visit_key(entry);
            match history.get(&key) {
                Some(existing) if existing.title.len() >= entry.title.len() => {}
                _ => {
                    history.insert(key, entry.clone());
                }
            }
        }
    }

    bookmarks.retain(|id, b| {
        !tombstones
            .bookmarks
            .get(id)
            .is_some_and(|&at| at >= b.changed_at())
    });
    folders.retain(|id, f| {
        !tombstones
            .folders
            .get(id)
            .is_some_and(|&at| at >= f.changed_at())
    });
    history.retain(|key, _| !tombstones.history.contains_key(key));

    let mut folders: Vec<Folder> = folders.into_values().collect();
    folders.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut folder_alias: HashMap<String, String> = HashMap::new();
    let mut kept_folders: Vec<Folder> = Vec::new();
    for folder in folders {
        let twin = kept_folders
            .iter()
            .find(|k| k.hidden == folder.hidden && k.name.eq_ignore_ascii_case(&folder.name));
        match twin {
            Some(keeper) => {
                folder_alias.insert(folder.id.clone(), keeper.id.clone());
            }
            None => kept_folders.push(folder),
        }
    }

    let mut bookmarks: Vec<Bookmark> = bookmarks.into_values().collect();
    bookmarks.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut kept_bookmarks: Vec<Bookmark> = Vec::new();
    let mut seen_urls: HashMap<String, usize> = HashMap::new();
    for mut bookmark in bookmarks {
        if let Some(folder_id) = bookmark.folder_id.clone() {
            if let Some(kept) = folder_alias.get(&folder_id) {
                bookmark.folder_id = Some(kept.clone());
            }
        }
        let key = canonical_url(&bookmark.url);
        match seen_urls.get(&key) {
            Some(&index) => {
                let existing: &mut Bookmark = &mut kept_bookmarks[index];
                let changed_at = bookmark.changed_at();
                if changed_at > existing.changed_at() {
                    existing.title = bookmark.title;
                    existing.folder_id = bookmark.folder_id;
                    existing.hidden = bookmark.hidden;
                    existing.updated_at = Some(changed_at);
                }
            }
            None => {
                seen_urls.insert(key, kept_bookmarks.len());
                kept_bookmarks.push(bookmark);
            }
        }
    }

    let mut history: Vec<HistoryEntry> = history.into_values().collect();
    history.sort_by(|a, b| {
        a.visited_at
            .cmp(&b.visited_at)
            .then_with(|| a.url.cmp(&b.url))
    });
    if history.len() > history_cap {
        history.drain(0..history.len() - history_cap);
    }

    // Sets, not nested scans: with a full history (5000 visits) the scans
    // built a key string per pair, tens of millions of them every cycle.
    use std::collections::HashSet;
    let local_bookmark_ids: HashSet<&str> = local.bookmarks.iter().map(|b| b.id.as_str()).collect();
    let kept_bookmark_ids: HashSet<&str> = kept_bookmarks.iter().map(|b| b.id.as_str()).collect();
    let local_folder_ids: HashSet<&str> = local.folders.iter().map(|f| f.id.as_str()).collect();
    let local_visits: HashSet<String> = local.history.iter().map(visit_key).collect();
    let stats = MergeStats {
        bookmarks_added: kept_bookmarks
            .iter()
            .filter(|b| !local_bookmark_ids.contains(b.id.as_str()))
            .count(),
        bookmarks_removed: local
            .bookmarks
            .iter()
            .filter(|l| !kept_bookmark_ids.contains(l.id.as_str()))
            .count(),
        folders_added: kept_folders
            .iter()
            .filter(|f| !local_folder_ids.contains(f.id.as_str()))
            .count(),
        history_added: history
            .iter()
            .filter(|e| !local_visits.contains(&visit_key(e)))
            .count(),
    };

    (
        Snapshot {
            bookmarks: kept_bookmarks,
            folders: kept_folders,
            history,
        },
        tombstones,
        stats,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 24 * 60 * 60 * 1000;
    const NOW: i64 = 1_760_000_000_000;

    fn bookmark(id: &str, url: &str, created: i64) -> Bookmark {
        Bookmark {
            id: id.into(),
            url: url.into(),
            title: url.into(),
            created_at: created,
            hidden: false,
            folder_id: None,
            updated_at: None,
        }
    }

    fn folder(id: &str, name: &str, created: i64) -> Folder {
        Folder {
            id: id.into(),
            name: name.into(),
            created_at: created,
            hidden: false,
            updated_at: None,
        }
    }

    fn visit(url: &str, at: i64) -> HistoryEntry {
        HistoryEntry {
            url: url.into(),
            title: url.into(),
            visited_at: at,
        }
    }

    fn remote(snapshot: Snapshot, tombstones: Tombstones) -> DevicePayload {
        DevicePayload {
            version: 1,
            device_id: "other".into(),
            device_name: "Other".into(),
            updated_at: NOW,
            snapshot,
            tombstones,
        }
    }

    fn merged(local: Snapshot, tombs: Tombstones, remotes: Vec<DevicePayload>) -> Snapshot {
        merge(&local, &tombs, &remotes, 5000).0
    }

    /// Two devices editing one bookmark in the same millisecond: neither
    /// edit is newer, so nothing later can settle it and both must pick the
    /// same one *now* or stay split for good. Each device merges its own
    /// copy first, so the two runs below differ only in that order — which
    /// is exactly what used to decide the winner.
    #[test]
    fn a_tie_is_broken_the_same_way_on_both_devices() {
        let mut mine = bookmark("a", "https://a.example", NOW);
        mine.title = "Mine".into();
        let mut theirs = bookmark("a", "https://a.example", NOW);
        theirs.title = "Theirs".into();

        let on_my_device = merged(
            Snapshot {
                bookmarks: vec![mine.clone()],
                ..Default::default()
            },
            Tombstones::default(),
            vec![remote(
                Snapshot {
                    bookmarks: vec![theirs.clone()],
                    ..Default::default()
                },
                Default::default(),
            )],
        );
        let on_their_device = merged(
            Snapshot {
                bookmarks: vec![theirs],
                ..Default::default()
            },
            Tombstones::default(),
            vec![remote(
                Snapshot {
                    bookmarks: vec![mine],
                    ..Default::default()
                },
                Default::default(),
            )],
        );

        assert_eq!(on_my_device.bookmarks.len(), 1);
        assert_eq!(
            on_my_device.bookmarks[0].title,
            on_their_device.bookmarks[0].title
        );
    }

    /// The same for a folder rename, which ties on `changed_at` just as
    /// easily and is the other record `keep_later` ranks.
    #[test]
    fn a_tied_folder_rename_settles_the_same_way_on_both_devices() {
        let mut mine = folder("f", "Work", NOW);
        mine.updated_at = Some(NOW);
        let mut theirs = folder("f", "Projects", NOW);
        theirs.updated_at = Some(NOW);

        let on_my_device = merged(
            Snapshot {
                folders: vec![mine.clone()],
                ..Default::default()
            },
            Tombstones::default(),
            vec![remote(
                Snapshot {
                    folders: vec![theirs.clone()],
                    ..Default::default()
                },
                Default::default(),
            )],
        );
        let on_their_device = merged(
            Snapshot {
                folders: vec![theirs],
                ..Default::default()
            },
            Tombstones::default(),
            vec![remote(
                Snapshot {
                    folders: vec![mine],
                    ..Default::default()
                },
                Default::default(),
            )],
        );

        assert_eq!(on_my_device.folders.len(), 1);
        assert_eq!(
            on_my_device.folders[0].name,
            on_their_device.folders[0].name
        );
    }

    #[test]
    fn a_bookmark_from_each_device_ends_up_on_both() {
        let local = Snapshot {
            bookmarks: vec![bookmark("a", "https://a.example", NOW)],
            ..Default::default()
        };
        let theirs = Snapshot {
            bookmarks: vec![bookmark("b", "https://b.example", NOW)],
            ..Default::default()
        };

        let out = merged(
            local,
            Tombstones::default(),
            vec![remote(theirs, Default::default())],
        );

        let ids: Vec<&str> = out.bookmarks.iter().map(|b| b.id.as_str()).collect();
        assert_eq!(ids, ["a", "b"]);
    }

    #[test]
    fn the_later_edit_of_one_bookmark_wins() {
        let mut mine = bookmark("a", "https://a.example", NOW);
        mine.folder_id = Some("f1".into());
        mine.updated_at = Some(NOW + 10);

        let mut theirs = bookmark("a", "https://a.example", NOW);
        theirs.folder_id = Some("f2".into());
        theirs.updated_at = Some(NOW + 20);

        let out = merged(
            Snapshot {
                bookmarks: vec![mine],
                ..Default::default()
            },
            Tombstones::default(),
            vec![remote(
                Snapshot {
                    bookmarks: vec![theirs],
                    ..Default::default()
                },
                Default::default(),
            )],
        );

        assert_eq!(out.bookmarks[0].folder_id.as_deref(), Some("f2"));
    }

    #[test]
    fn a_deletion_is_not_undone_by_the_device_that_still_has_it() {
        let theirs = Snapshot {
            bookmarks: vec![bookmark("a", "https://a.example", NOW)],
            ..Default::default()
        };
        let mut tombs = Tombstones::default();
        tombs.bookmarks.insert("a".into(), NOW + 5);

        let out = merged(
            Snapshot::default(),
            tombs,
            vec![remote(theirs, Default::default())],
        );

        assert!(out.bookmarks.is_empty());
    }

    #[test]
    fn a_deletion_does_not_bury_a_later_re_creation() {
        let theirs = Snapshot {
            bookmarks: vec![bookmark("a", "https://a.example", NOW + 100)],
            ..Default::default()
        };
        let mut tombs = Tombstones::default();
        tombs.bookmarks.insert("a".into(), NOW + 5);

        let out = merged(
            Snapshot::default(),
            tombs,
            vec![remote(theirs, Default::default())],
        );

        assert_eq!(out.bookmarks.len(), 1);
    }

    #[test]
    fn a_remote_deletion_reaches_this_device() {
        let mine = Snapshot {
            bookmarks: vec![bookmark("a", "https://a.example", NOW)],
            ..Default::default()
        };
        let mut theirs = Tombstones::default();
        theirs.bookmarks.insert("a".into(), NOW + 5);

        let out = merged(
            mine,
            Tombstones::default(),
            vec![remote(Snapshot::default(), theirs)],
        );

        assert!(out.bookmarks.is_empty());
    }

    #[test]
    fn the_same_page_bookmarked_on_both_devices_is_one_bookmark() {
        let mine = Snapshot {
            bookmarks: vec![bookmark("a", "https://example.com/page", NOW)],
            ..Default::default()
        };
        let theirs = Snapshot {
            bookmarks: vec![bookmark(
                "b",
                "https://example.com/page?utm_source=x",
                NOW + 50,
            )],
            ..Default::default()
        };

        let out = merged(
            mine,
            Tombstones::default(),
            vec![remote(theirs, Default::default())],
        );

        assert_eq!(out.bookmarks.len(), 1);
        assert_eq!(out.bookmarks[0].id, "a", "the older copy is the survivor");
    }

    #[test]
    fn two_folders_of_the_same_name_become_one_and_take_their_bookmarks_with_them() {
        let mut mine_bookmark = bookmark("a", "https://a.example", NOW);
        mine_bookmark.folder_id = Some("f-old".into());
        let mut their_bookmark = bookmark("b", "https://b.example", NOW);
        their_bookmark.folder_id = Some("f-new".into());

        let mine = Snapshot {
            bookmarks: vec![mine_bookmark],
            folders: vec![folder("f-old", "Work", NOW)],
            ..Default::default()
        };
        let theirs = Snapshot {
            bookmarks: vec![their_bookmark],
            folders: vec![folder("f-new", "work", NOW + 100)],
            ..Default::default()
        };

        let out = merged(
            mine,
            Tombstones::default(),
            vec![remote(theirs, Default::default())],
        );

        assert_eq!(out.folders.len(), 1);
        assert_eq!(out.folders[0].id, "f-old");
        for b in &out.bookmarks {
            assert_eq!(b.folder_id.as_deref(), Some("f-old"));
        }
    }

    #[test]
    fn a_private_folder_does_not_absorb_an_ordinary_one_of_the_same_name() {
        let mut private = folder("f-priv", "Money", NOW + 100);
        private.hidden = true;
        let mine = Snapshot {
            folders: vec![folder("f-open", "Money", NOW)],
            ..Default::default()
        };
        let theirs = Snapshot {
            folders: vec![private],
            ..Default::default()
        };

        let out = merged(
            mine,
            Tombstones::default(),
            vec![remote(theirs, Default::default())],
        );

        assert_eq!(out.folders.len(), 2);
    }

    #[test]
    fn visits_from_both_devices_interleave_without_duplicating() {
        let mine = Snapshot {
            history: vec![
                visit("https://a.example", 100),
                visit("https://b.example", 300),
            ],
            ..Default::default()
        };
        let theirs = Snapshot {
            history: vec![
                visit("https://b.example", 300),
                visit("https://c.example", 200),
            ],
            ..Default::default()
        };

        let out = merged(
            mine,
            Tombstones::default(),
            vec![remote(theirs, Default::default())],
        );

        let urls: Vec<&str> = out.history.iter().map(|e| e.url.as_str()).collect();
        assert_eq!(
            urls,
            [
                "https://a.example",
                "https://c.example",
                "https://b.example"
            ]
        );
    }

    #[test]
    fn cleared_history_stays_cleared() {
        let theirs = Snapshot {
            history: vec![visit("https://a.example", 100)],
            ..Default::default()
        };
        let mut tombs = Tombstones::default();
        tombs
            .history
            .insert(visit_key(&visit("https://a.example", 100)), NOW);

        let out = merged(
            Snapshot::default(),
            tombs,
            vec![remote(theirs, Default::default())],
        );

        assert!(out.history.is_empty());
    }

    #[test]
    fn history_is_capped_keeping_the_most_recent() {
        let mine = Snapshot {
            history: (0..10).map(|i| visit("https://a.example", i)).collect(),
            ..Default::default()
        };

        let out = merge(&mine, &Tombstones::default(), &[], 4).0;

        assert_eq!(out.history.len(), 4);
        assert_eq!(out.history[0].visited_at, 6);
    }

    #[test]
    fn merging_is_order_independent() {
        let a = Snapshot {
            bookmarks: vec![bookmark("a", "https://a.example", NOW)],
            folders: vec![folder("f1", "Work", NOW)],
            ..Default::default()
        };
        let b = Snapshot {
            bookmarks: vec![bookmark("b", "https://b.example", NOW + 1)],
            folders: vec![folder("f2", "work", NOW + 1)],
            ..Default::default()
        };
        let c = Snapshot {
            bookmarks: vec![bookmark("c", "https://c.example", NOW + 2)],
            ..Default::default()
        };

        let one = merged(
            a.clone(),
            Tombstones::default(),
            vec![
                remote(b.clone(), Default::default()),
                remote(c.clone(), Default::default()),
            ],
        );
        let two = merged(
            c,
            Tombstones::default(),
            vec![remote(b, Default::default()), remote(a, Default::default())],
        );

        let ids =
            |s: &Snapshot| -> Vec<String> { s.bookmarks.iter().map(|b| b.id.clone()).collect() };
        assert_eq!(ids(&one), ids(&two));
        assert_eq!(one.folders.len(), two.folders.len());
        assert_eq!(one.folders[0].id, two.folders[0].id);
    }

    #[test]
    fn merging_twice_changes_nothing_the_second_time() {
        let mine = Snapshot {
            bookmarks: vec![bookmark("a", "https://a.example", NOW)],
            ..Default::default()
        };
        let theirs = Snapshot {
            bookmarks: vec![bookmark("b", "https://b.example", NOW)],
            ..Default::default()
        };

        let once = merged(
            mine,
            Tombstones::default(),
            vec![remote(theirs.clone(), Default::default())],
        );
        let (twice, _, stats) = merge(
            &once,
            &Tombstones::default(),
            &[remote(theirs, Default::default())],
            5000,
        );

        assert_eq!(once.bookmarks.len(), twice.bookmarks.len());
        assert_eq!(stats.bookmarks_added, 0);
        assert_eq!(stats.bookmarks_removed, 0);
    }

    #[test]
    fn deleting_locally_is_noticed_by_comparison_with_what_was_published() {
        let published = Snapshot {
            bookmarks: vec![
                bookmark("a", "https://a.example", NOW),
                bookmark("b", "https://b.example", NOW),
            ],
            history: vec![visit("https://a.example", 100)],
            ..Default::default()
        };
        let current = Snapshot {
            bookmarks: vec![bookmark("a", "https://a.example", NOW)],
            ..Default::default()
        };

        let tombs = derive_tombstones(&published, &current, NOW + 500);

        assert_eq!(tombs.bookmarks.get("b"), Some(&(NOW + 500)));
        assert!(!tombs.bookmarks.contains_key("a"));
        assert_eq!(tombs.history.len(), 1);
    }

    #[test]
    fn visits_that_rotated_off_the_bottom_are_not_treated_as_deletions() {
        let published = Snapshot {
            history: vec![
                visit("https://old.example", 100),
                visit("https://kept.example", 500),
            ],
            ..Default::default()
        };
        let current = Snapshot {
            history: vec![
                visit("https://kept.example", 500),
                visit("https://new.example", 900),
            ],
            ..Default::default()
        };

        let tombs = derive_tombstones(&published, &current, NOW);

        assert!(tombs.history.is_empty());
    }

    #[test]
    fn a_visit_deleted_from_within_the_kept_window_still_counts() {
        let published = Snapshot {
            history: vec![
                visit("https://a.example", 100),
                visit("https://gone.example", 700),
            ],
            ..Default::default()
        };
        let current = Snapshot {
            history: vec![visit("https://a.example", 100)],
            ..Default::default()
        };

        let tombs = derive_tombstones(&published, &current, NOW);

        assert_eq!(tombs.history.len(), 1);
        assert!(tombs
            .history
            .contains_key(&visit_key(&visit("https://gone.example", 700))));
    }

    #[test]
    fn clearing_history_outright_still_propagates() {
        let published = Snapshot {
            history: vec![
                visit("https://a.example", 100),
                visit("https://b.example", 200),
            ],
            ..Default::default()
        };

        let tombs = derive_tombstones(&published, &Snapshot::default(), NOW);

        assert_eq!(tombs.history.len(), 2);
    }

    #[test]
    fn nothing_published_yet_means_nothing_was_deleted() {
        let current = Snapshot {
            bookmarks: vec![bookmark("a", "https://a.example", NOW)],
            ..Default::default()
        };

        let tombs = derive_tombstones(&Snapshot::default(), &current, NOW);

        assert!(tombs.is_empty());
    }

    #[test]
    fn old_deletions_are_forgotten_but_recent_ones_are_kept() {
        let mut tombs = Tombstones::default();
        tombs
            .bookmarks
            .insert("ancient".into(), NOW - TOMBSTONE_TTL_MS - DAY);
        tombs.bookmarks.insert("recent".into(), NOW - DAY);

        tombs.prune(NOW);

        assert!(!tombs.bookmarks.contains_key("ancient"));
        assert!(tombs.bookmarks.contains_key("recent"));
    }
}
