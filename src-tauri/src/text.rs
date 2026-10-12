/// Case-insensitive substring test that avoids allocating in the common
/// case.
///
/// `needle_lower` must already be lowercased by the caller (it's the same
/// for every candidate, so lowercasing it once per query rather than once
/// per entry is the whole point).
///
/// The address bar runs this over the entire history and bookmark list on
/// every debounced keystroke. The previous form —
/// `haystack.to_lowercase().contains(needle)` — allocated a fresh `String`
/// per field per entry, so a single keystroke against a full 5,000-entry
/// history allocated and threw away up to 10,000 strings, and did it again
/// on the next keystroke.
///
/// URLs (and most titles) are pure ASCII, so that case is handled with a
/// non-allocating byte scan. Anything non-ASCII falls back to the original
/// `to_lowercase` path rather than ASCII-folding it, because ASCII folding
/// would silently stop matching case-insensitively for non-Latin scripts —
/// Cyrillic, Greek, and accented Latin titles would all regress to
/// case-sensitive matching.
pub fn contains_ignore_case(haystack: &str, needle_lower: &str) -> bool {
    if needle_lower.is_empty() {
        return true;
    }
    if haystack.is_ascii() && needle_lower.is_ascii() {
        let h = haystack.as_bytes();
        let n = needle_lower.as_bytes();
        if n.len() > h.len() {
            return false;
        }
        return h.windows(n.len()).any(|w| w.eq_ignore_ascii_case(n));
    }
    haystack.to_lowercase().contains(needle_lower)
}
