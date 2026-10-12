//! Cache of already-translated segments.
//!
//! Web pages repeat themselves relentlessly: the navigation, the footer, the
//! cookie notice and the sidebar are identical on every page of a site, and
//! re-translating them on each navigation is pure waste — the same block, the
//! same model, the same answer, tens of milliseconds each time.
//!
//! Keyed on the source text rather than on anything about the DOM, so a
//! heading that moves, or appears on a different site entirely, still hits.

use std::collections::HashMap;
use std::sync::Mutex;

/// Entries kept before the least recently used are dropped.
///
/// Sized for "a browsing session on a few sites" rather than for a corpus: at
/// roughly 200 bytes of text per entry this is a few megabytes, which is
/// nothing beside the ~150 MB a loaded model occupies.
const MAX_ENTRIES: usize = 20_000;

/// How many entries are dropped when the cache fills.
///
/// A batch eviction rather than one-at-a-time: the eviction scan is O(n) over
/// the map, and doing that per insert once full would cost more than the cache
/// saves.
const EVICT_BATCH: usize = MAX_ENTRIES / 5;

struct Entry {
    /// The exact source text this entry was stored under. The map key only
    /// buckets on a hash of the text (see `key_for`); a hash collision must
    /// not turn into a false hit, since a false hit hands the *other* text's
    /// translation — HTML tags and all — back to whoever asked, which for
    /// page translation gets written into the DOM via `innerHTML`. FNV-1a is
    /// invertible, so a page can deliberately craft a colliding source text.
    /// Comparing the full text here is what makes a collision cost nothing
    /// worse than a cache miss.
    source: String,
    translation: String,
    /// Monotonic counter at last use, for the LRU ordering. A counter rather
    /// than a timestamp because it needs to be ordered, not dated, and reading
    /// a clock per lookup is a needless syscall.
    used_at: u64,
}

pub struct SegmentCache {
    inner: Mutex<Inner>,
}

struct Inner {
    entries: HashMap<Key, Entry>,
    clock: u64,
    hits: u64,
    misses: u64,
}

type Key = (String, String, u64);

impl Default for SegmentCache {
    fn default() -> Self {
        Self::new()
    }
}

impl SegmentCache {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                entries: HashMap::new(),
                clock: 0,
                hits: 0,
                misses: 0,
            }),
        }
    }

    /// Splits `segments` into the ones already known and the ones that must be
    /// translated.
    ///
    /// Returns a slot per input: `Some(translation)` for a hit, `None` for a
    /// miss. Keeping the shape of the input is what lets the caller reassemble
    /// the results in order after translating only the gaps.
    pub fn lookup(&self, source: &str, target: &str, segments: &[String]) -> Vec<Option<String>> {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = Vec::with_capacity(segments.len());
        for segment in segments {
            let key = key_for(source, target, segment);
            inner.clock += 1;
            let clock = inner.clock;
            let hit = match inner.entries.get_mut(&key) {
                Some(entry) if entry.source == *segment => {
                    entry.used_at = clock;
                    Some(entry.translation.clone())
                }
                _ => None,
            };
            if hit.is_some() {
                inner.hits += 1;
            } else {
                inner.misses += 1;
            }
            out.push(hit);
        }
        out
    }

    /// Records translations for later. `sources` and `translations` must line
    /// up; a mismatch is ignored rather than stored, since a misaligned pair
    /// would poison the cache with wrong answers that outlive the request.
    pub fn store(&self, source: &str, target: &str, sources: &[String], translations: &[String]) {
        if sources.len() != translations.len() {
            return;
        }
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        for (text, translation) in sources.iter().zip(translations) {
            if translation.is_empty() {
                continue;
            }
            inner.clock += 1;
            let clock = inner.clock;
            inner.entries.insert(
                key_for(source, target, text),
                Entry {
                    source: text.clone(),
                    translation: translation.clone(),
                    used_at: clock,
                },
            );
        }
        if inner.entries.len() > MAX_ENTRIES {
            evict(&mut inner);
        }
    }

    /// Hits, misses and current size, for the settings page.
    pub fn stats(&self) -> (u64, u64, usize) {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        (inner.hits, inner.misses, inner.entries.len())
    }

    pub fn clear(&self) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.entries.clear();
        inner.hits = 0;
        inner.misses = 0;
    }
}

fn evict(inner: &mut Inner) {
    let mut ages: Vec<(Key, u64)> = inner
        .entries
        .iter()
        .map(|(k, v)| (k.clone(), v.used_at))
        .collect();
    ages.sort_unstable_by_key(|(_, used_at)| *used_at);
    for (key, _) in ages.into_iter().take(EVICT_BATCH) {
        inner.entries.remove(&key);
    }
}

/// The key is the language pair plus a hash of the text, used only to bucket
/// the map — `Entry::source` holds the real text and is what `lookup` checks
/// a match against, so a hash collision costs a miss, never a wrong reuse.
fn key_for(source: &str, target: &str, text: &str) -> Key {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
    (source.to_string(), target.to_string(), hash)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segments(values: &[&str]) -> Vec<String> {
        values.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_stored_segment_comes_back() {
        let cache = SegmentCache::new();
        cache.store("en", "ru", &segments(&["Home"]), &segments(&["Главная"]));
        assert_eq!(
            cache.lookup("en", "ru", &segments(&["Home"])),
            vec![Some("Главная".to_string())]
        );
    }

    #[test]
    fn misses_report_none_in_place() {
        let cache = SegmentCache::new();
        cache.store("en", "ru", &segments(&["Home"]), &segments(&["Главная"]));
        let out = cache.lookup("en", "ru", &segments(&["About", "Home", "Contact"]));
        assert_eq!(out, vec![None, Some("Главная".to_string()), None]);
    }

    /// The pair is part of the key, or a page translated into two languages
    /// would serve one language's text for the other.
    #[test]
    fn the_language_pair_is_part_of_the_key() {
        let cache = SegmentCache::new();
        cache.store("en", "ru", &segments(&["Home"]), &segments(&["Главная"]));
        assert_eq!(cache.lookup("en", "de", &segments(&["Home"])), vec![None]);
        assert_eq!(cache.lookup("fr", "ru", &segments(&["Home"])), vec![None]);
    }

    /// A misaligned pair would store wrong answers that outlive the request,
    /// which is worse than not caching at all.
    #[test]
    fn a_length_mismatch_stores_nothing() {
        let cache = SegmentCache::new();
        cache.store("en", "ru", &segments(&["a", "b"]), &segments(&["А"]));
        assert_eq!(cache.lookup("en", "ru", &segments(&["a"])), vec![None]);
    }

    /// An empty translation means the model produced nothing usable; caching
    /// it would make a transient failure permanent.
    #[test]
    fn empty_translations_are_not_cached() {
        let cache = SegmentCache::new();
        cache.store("en", "ru", &segments(&["Home"]), &segments(&[""]));
        assert_eq!(cache.lookup("en", "ru", &segments(&["Home"])), vec![None]);
    }

    #[test]
    fn stats_count_hits_and_misses() {
        let cache = SegmentCache::new();
        cache.store("en", "ru", &segments(&["Home"]), &segments(&["Главная"]));
        cache.lookup("en", "ru", &segments(&["Home", "Away"]));
        let (hits, misses, size) = cache.stats();
        assert_eq!((hits, misses, size), (1, 1, 1));
    }

    #[test]
    fn the_cache_stays_bounded() {
        let cache = SegmentCache::new();
        let sources: Vec<String> = (0..MAX_ENTRIES + 100).map(|i| format!("s{i}")).collect();
        let targets: Vec<String> = (0..MAX_ENTRIES + 100).map(|i| format!("t{i}")).collect();
        cache.store("en", "ru", &sources, &targets);
        let (_, _, size) = cache.stats();
        assert!(size <= MAX_ENTRIES, "cache grew to {size}");
    }

    /// Eviction must take the least recently used, not whatever the map
    /// happens to iterate first.
    #[test]
    fn eviction_keeps_recently_used_entries() {
        let cache = SegmentCache::new();
        let sources: Vec<String> = (0..MAX_ENTRIES).map(|i| format!("s{i}")).collect();
        let targets: Vec<String> = (0..MAX_ENTRIES).map(|i| format!("t{i}")).collect();
        cache.store("en", "ru", &sources, &targets);

        let kept = segments(&["s0"]);
        assert!(cache.lookup("en", "ru", &kept)[0].is_some());

        cache.store("en", "ru", &segments(&["fresh"]), &segments(&["свежий"]));
        assert!(
            cache.lookup("en", "ru", &kept)[0].is_some(),
            "a recently used entry was evicted"
        );
    }

    /// FNV-1a is invertible, so a page can deliberately craft text whose hash
    /// collides with another text's under the same (source, target) key. A
    /// stored entry must never be handed back for a lookup on text it wasn't
    /// actually stored under. Simulates the collision directly (real 64-bit
    /// FNV-1a collisions aren't brute-forceable in a test) by taking the slot
    /// `key_for("Home")` occupies and relabelling its recorded source, the
    /// same shape a genuine collision would produce.
    #[test]
    fn a_hash_collision_is_a_miss_not_a_wrong_reuse() {
        let cache = SegmentCache::new();
        cache.store("en", "ru", &segments(&["Home"]), &segments(&["Главная"]));
        {
            let mut inner = cache.inner.lock().unwrap();
            let key = key_for("en", "ru", "Home");
            inner.entries.get_mut(&key).unwrap().source = "Nombre".to_string();
        }
        assert_eq!(cache.lookup("en", "ru", &segments(&["Home"]))[0], None);
    }

    #[test]
    fn clear_empties_the_cache() {
        let cache = SegmentCache::new();
        cache.store("en", "ru", &segments(&["Home"]), &segments(&["Главная"]));
        cache.clear();
        assert_eq!(cache.stats().2, 0);
    }
}
