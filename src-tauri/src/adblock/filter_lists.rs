use std::path::Path;
use std::time::Duration;

/// Compile-time bundled EasyList + EasyPrivacy snapshot, used so the engine
/// always has real (if slightly stale) coverage from the very first
/// millisecond after launch — no network round-trip, no "first run has zero
/// protection" gap. `filter_lists::load_baseline` parses this on a
/// background thread immediately at startup, in parallel with (and much
/// faster than) the full comprehensive download below, which then replaces
/// it once ready.
const BUNDLED_BASELINE: &str = include_str!("../../assets/filters-baseline.txt");

/// Small hand-maintained supplementary list (filename/path heuristics for
/// self-hosted ad assets — see the file for why) appended to every rule set
/// this module produces, baseline and comprehensive alike.
const CUSTOM_RULES: &str = include_str!("../../assets/custom-rules.txt");

pub fn bundled_baseline() -> RuleSet {
    RuleSet {
        trusted: format!("{BUNDLED_BASELINE}\n{CUSTOM_RULES}"),
        untrusted: String::new(),
    }
}

/// Every list combined for the comprehensive (network-refreshed) rule set.
/// Beyond EasyList/EasyPrivacy, this adds AdGuard's base filter and
/// uBlock Origin's own default lists (filters, badware, privacy, unbreak)
/// plus Peter Lowe's ad/tracking server list — matching the broader
/// coverage a real ad-blocker extension ships with, not just the two most
/// generic lists.
/// A list, and whether its author is trusted to use the `trusted-*`
/// scriptlets.
///
/// Those scriptlets can write cookies, inject HTML, and replace network
/// responses — uBlock Origin gates them behind an explicit trust level rather
/// than letting any list reach them, and so do we. Trust is granted to the
/// projects that actually author these rules and maintain them as a curated,
/// reviewed set (uBlock Origin's own lists and AdGuard's), and withheld from
/// the aggregators and regional lists, which neither author them nor would be
/// expected to. See `engine::TRUSTED_LIST_PERMISSION`.
struct FilterList {
    url: &'static str,
    trusted: bool,
    /// Re-download at least this often, whatever the list's own `! Expires:`
    /// says. See `QUICK_FIXES_TTL`.
    max_ttl: Option<Duration>,
}

const fn list(url: &'static str) -> FilterList {
    FilterList {
        url,
        trusted: false,
        max_ttl: None,
    }
}

const fn trusted_list(url: &'static str) -> FilterList {
    FilterList {
        url,
        trusted: true,
        max_ttl: None,
    }
}

/// How stale uBO's quick-fixes list may get.
///
/// It is where uBO ships its answer when YouTube changes something, usually
/// within hours, and it declares `! Expires: 8 hours` — which with an hourly
/// check meant up to nine hours of a broken YouTube after the fix was already
/// published. It is small (well under a megabyte), and `load_set` only
/// reports a change, and so triggers an engine rebuild, when its text
/// actually differs.
const QUICK_FIXES_TTL: Duration = Duration::from_secs(2 * 60 * 60);

const fn fast_trusted_list(url: &'static str, max_ttl: Duration) -> FilterList {
    FilterList {
        url,
        trusted: true,
        max_ttl: Some(max_ttl),
    }
}

const LIST_URLS: &[FilterList] = &[
    list("https://easylist.to/easylist/easylist.txt"),
    list("https://easylist.to/easylist/easyprivacy.txt"),
    trusted_list("https://filters.adtidy.org/extension/chromium/filters/2.txt"),
    trusted_list("https://filters.adtidy.org/extension/chromium/filters/1.txt"),
    list("https://easylist-downloads.adblockplus.org/advblock.txt"),
    trusted_list("https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt"),
    trusted_list("https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/badware.txt"),
    trusted_list("https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/privacy.txt"),
    trusted_list("https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/unbreak.txt"),
    fast_trusted_list(
        "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/quick-fixes.txt",
        QUICK_FIXES_TTL,
    ),
    trusted_list("https://raw.githubusercontent.com/AdguardTeam/AdguardFilters/master/BaseFilter/sections/antiadblock.txt"),
    list("https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&mimetype=plaintext"),
];

/// Cookie/consent notices, kept apart from `LIST_URLS` and fetched only when
/// `settings.block_cookie_banners` is on.
///
/// Separate rather than merged for the reason uBlock Origin also ships its
/// annoyance lists switched off: hiding a consent dialog is not the same
/// kind of act as blocking a tracker. Nothing is *consented to* — the dialog
/// is removed from view and the site is left to its default, which for a
/// site that respects the regulation is "no non-essential cookies" and for
/// one that does not is whatever it was going to do anyway. That is a choice
/// worth asking for rather than making on someone's behalf, and it breaks
/// more pages than the ad lists do, so it gets its own switch and its own
/// cache file.
const ANNOYANCE_LIST_URLS: &[FilterList] = &[
    list("https://secure.fanboy.co.nz/fanboy-cookiemonster.txt"),
    trusted_list(
        "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/annoyances-cookies.txt",
    ),
    trusted_list("https://filters.adtidy.org/extension/chromium/filters/18.txt"),
];

/// Fallback cache lifetime, for a list that declares no `! Expires:` header
/// of its own.
///
/// Every list this fetches publishes at least daily, and most declare their
/// own cadence — which `list_ttl` now reads and honours per list, rather than
/// applying this single figure to all of them. A day is what the lists that
/// say nothing implicitly expect.
pub const CACHE_TTL: Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// How long the file at `path` has existed unmodified, if it can be read.
fn cache_age(path: &Path) -> Option<Duration> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    std::time::SystemTime::now().duration_since(modified).ok()
}

/// The cached list text, if there is a usable one.
fn read_cache(cache_file: &Path) -> Option<String> {
    let cached = std::fs::read_to_string(cache_file).ok()?;
    (!cached.trim().is_empty()).then_some(cached)
}

/// Custom rules are deliberately not persisted into the cache file (so edits
/// to the bundled asset take effect on the next launch even against an old
/// cache) — they're appended to whatever text is about to be used instead.
///
/// They go in the trusted half: they ship inside the binary, so anything that
/// could tamper with them could tamper with the browser itself.
fn with_custom_rules(mut rules: RuleSet) -> RuleSet {
    rules.trusted.push('\n');
    rules.trusted.push_str(CUSTOM_RULES);
    rules
}

/// Per-list cache file. Named by a hash of the URL so the directory is stable
/// across list-set edits and needs no index.
///
/// Every list used to share one combined `filters.txt`, which had a nasty
/// failure mode: `download_lists` silently skips a list it cannot fetch, so
/// if three of the twelve failed, the *other nine* were written over the
/// cache and the file's fresh mtime then suppressed any retry for a full day.
/// The browser ran on a quietly reduced rule set with nothing to indicate it.
/// Caching each list separately means a failed list falls back to its own
/// previous copy and the ones that succeeded still update.
fn list_cache_file(cache_dir: &Path, url: &str) -> std::path::PathBuf {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in url.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
    cache_dir.join("lists").join(format!("{hash:016x}.txt"))
}

/// Fetches every list in `urls`, writing each to its own cache file, and
/// returns them joined.
///
/// `force` re-downloads regardless of per-list freshness; otherwise a list
/// whose cache is still within `CACHE_TTL` is used as-is and never touched
/// over the network. Returns `None` only when nothing at all could be
/// assembled — no download and no cache — since a partial set is still far
/// better than none.
async fn load_set(cache_dir: &Path, urls: &'static [FilterList], force: bool) -> Option<RuleSet> {
    load_set_tracking(cache_dir, urls, force)
        .await
        .map(|(rules, _changed)| rules)
}

/// `load_set`, also saying whether any list's text actually changed.
///
/// A re-download that brings back the same text is the common case for a
/// list checked every couple of hours, and rebuilding the engine for it would
/// re-parse tens of megabytes of rules for nothing.
async fn load_set_tracking(
    cache_dir: &Path,
    urls: &'static [FilterList],
    force: bool,
) -> Option<(RuleSet, bool)> {
    let list_dir = cache_dir.join("lists");
    let _ = std::fs::create_dir_all(&list_dir);

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        // For the whole redirect chain, not just the first address: a redirect
        // to http:// would otherwise hand these lists over in the clear.
        .https_only(true)
        .build()
        .ok()?;

    let mut tasks = tokio::task::JoinSet::new();
    for entry in urls {
        let client = client.clone();
        let path = list_cache_file(cache_dir, entry.url);
        let backoff = backoff_path(cache_dir, entry.url);
        tasks.spawn(async move {
            let ttl = list_ttl(&path, entry.max_ttl);
            let fresh = cache_age(&path).is_some_and(|age| age < ttl);
            if !force && fresh {
                if let Some(cached) = read_cache(&path) {
                    return Some((entry.trusted, cached, false));
                }
            }
            if !force && backoff_remaining(&backoff) {
                return read_cache(&path).map(|cached| (entry.trusted, cached, false));
            }
            match fetch_one(&client, entry.url).await {
                Some(body) => {
                    let changed = read_cache(&path).as_deref() != Some(body.as_str());
                    let _ = crate::atomic_file::write_atomic(&path, body.as_bytes());
                    let _ = std::fs::remove_file(&backoff);
                    Some((entry.trusted, body, changed))
                }
                None => {
                    record_failure(&backoff);
                    read_cache(&path).map(|cached| (entry.trusted, cached, false))
                }
            }
        });
    }

    let mut rules = RuleSet::default();
    let mut available = 0usize;
    let mut any_changed = false;
    while let Some(joined) = tasks.join_next().await {
        if let Ok(Some((trusted, text, changed))) = joined {
            available += 1;
            any_changed |= changed;
            let bucket = if trusted {
                &mut rules.trusted
            } else {
                &mut rules.untrusted
            };
            bucket.push_str(&text);
            bucket.push('\n');
        }
    }
    if available == 0 {
        return None;
    }
    if available < urls.len() {
        log::warn!(
            "only {available} of {} filter lists available; continuing with a reduced rule set",
            urls.len()
        );
    }
    Some((rules, any_changed))
}

/// A rule set split by how far its authors are trusted — see `FilterList`.
#[derive(Default, Clone)]
pub struct RuleSet {
    pub trusted: String,
    pub untrusted: String,
}

impl RuleSet {
    pub fn is_empty(&self) -> bool {
        self.trusted.trim().is_empty() && self.untrusted.trim().is_empty()
    }

    /// Appends another set, keeping each half in its own bucket.
    pub fn extend(&mut self, other: &RuleSet) {
        if !other.trusted.trim().is_empty() {
            self.trusted.push('\n');
            self.trusted.push_str(&other.trusted);
        }
        if !other.untrusted.trim().is_empty() {
            self.untrusted.push('\n');
            self.untrusted.push_str(&other.untrusted);
        }
    }
}

/// How long this particular list's cache is good for.
///
/// Filter lists declare their own update cadence in an `! Expires:` header,
/// and they do not agree: EasyList asks for a day, some AdGuard lists for
/// twelve hours, some regional lists for several days. A fixed 24h TTL (what
/// this replaced) therefore both hammered the lists that wanted less and
/// served stale rules for the ones that wanted more.
fn list_ttl(path: &Path, max_ttl: Option<Duration>) -> Duration {
    let declared = std::fs::read_to_string(path)
        .ok()
        .and_then(|text| parse_expires(&text))
        .unwrap_or(CACHE_TTL);
    max_ttl.map_or(declared, |cap| declared.min(cap))
}

/// Reads an `! Expires: <n> (days|hours)` header, in any of the spellings the
/// real lists use (`! Expires: 4 days`, `! Expires: 12 hours`,
/// `! Expires: 1 day (update frequency)`).
fn parse_expires(text: &str) -> Option<Duration> {
    for line in text.lines().take(50) {
        let line = line.trim();
        if !line.starts_with('!') {
            continue;
        }
        let rest = line.trim_start_matches('!').trim();
        let Some(value) = rest
            .strip_prefix("Expires:")
            .or_else(|| rest.strip_prefix("expires:"))
        else {
            continue;
        };
        let value = value.trim();
        let mut parts = value.split_whitespace();
        let amount: u64 = parts.next()?.parse().ok()?;
        let unit = parts.next().unwrap_or("days").to_ascii_lowercase();
        let seconds = if unit.starts_with("hour") {
            amount * 60 * 60
        } else if unit.starts_with("day") {
            amount * 24 * 60 * 60
        } else {
            return None;
        };
        return Some(Duration::from_secs(
            seconds.clamp(60 * 60, 7 * 24 * 60 * 60),
        ));
    }
    None
}

/// Marker file recording consecutive download failures for one list.
fn backoff_path(cache_dir: &Path, url: &str) -> std::path::PathBuf {
    let mut path = list_cache_file(cache_dir, url);
    path.set_extension("fail");
    path
}

/// Whether a list is still inside its failure backoff window.
///
/// Without this, a machine that is simply offline retried every list on every
/// hourly tick forever, and a list whose URL has permanently moved retried
/// until the end of time. The delay doubles per consecutive failure, so a
/// transient blip costs one skipped tick and a persistent failure settles into
/// a slow retry rather than a busy loop.
fn backoff_remaining(path: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(path) else {
        return false;
    };
    let failures: u32 = text.trim().parse().unwrap_or(0);
    if failures == 0 {
        return false;
    }
    let Some(age) = cache_age(path) else {
        return false;
    };
    let delay = Duration::from_secs(60 * 60 * 2u64.saturating_pow(failures - 1).min(24));
    age < delay
}

fn record_failure(path: &Path) {
    let previous: u32 = std::fs::read_to_string(path)
        .ok()
        .and_then(|t| t.trim().parse().ok())
        .unwrap_or(0);
    let _ =
        crate::atomic_file::write_atomic(path, previous.saturating_add(1).to_string().as_bytes());
}

/// Loads the combined comprehensive rule text for startup: the cache when
/// it's still within `CACHE_TTL`, otherwise a fresh download — falling back
/// to the stale cache if that download fails, since out-of-date rules block
/// far more than no rules at all. A failed refresh deliberately leaves the
/// old file (and its mtime) alone, so the next attempt still sees it as
/// stale and retries rather than treating the failure as a refresh.
pub async fn load_filter_rules(cache_dir: &Path) -> RuleSet {
    let _ = std::fs::create_dir_all(cache_dir);
    match load_set(cache_dir, LIST_URLS, false).await {
        Some(rules) => with_custom_rules(rules),
        None => {
            log::warn!("no filter lists available; falling back to the bundled baseline");
            RuleSet::default()
        }
    }
}

/// Periodic-refresh counterpart to `load_filter_rules` (see `lib.rs`'s
/// refresh task). Returns the new rule text *only* when a download brought
/// back text that differs from the cache, so a caller can skip the expensive
/// re-parse whenever the cache is still fresh, the network is unavailable, or
/// the list simply has not changed since the last check — the common cases.
pub async fn refresh_filter_rules(cache_dir: &Path) -> Option<RuleSet> {
    if !any_list_stale(cache_dir, LIST_URLS) {
        return None;
    }
    let (rules, changed) = load_set_tracking(cache_dir, LIST_URLS, false).await?;
    changed.then(|| with_custom_rules(rules))
}

/// How long ago uBO's quick-fixes list was last downloaded — reported in the
/// YouTube self-check journal, since that list is where YouTube fixes land.
pub fn quick_fixes_age(cache_dir: &Path) -> Option<Duration> {
    let entry = LIST_URLS
        .iter()
        .find(|l| l.url.ends_with("/quick-fixes.txt"))?;
    cache_age(&list_cache_file(cache_dir, entry.url))
}

/// Whether any list in the set is due for a re-download.
///
/// A missing cache file counts as stale, so a newly-added list is picked up
/// on the next tick rather than waiting for an unrelated list to expire. A
/// list inside its failure backoff window is not counted, or an unreachable
/// list would keep the whole set looking stale forever and force a pointless
/// re-parse on every tick.
fn any_list_stale(cache_dir: &Path, urls: &[FilterList]) -> bool {
    urls.iter().any(|entry| {
        let path = list_cache_file(cache_dir, entry.url);
        let expired = !cache_age(&path).is_some_and(|age| age < list_ttl(&path, entry.max_ttl));
        expired && !backoff_remaining(&backoff_path(cache_dir, entry.url))
    })
}

/// The cookie-notice rules, cached in their own file so turning the setting
/// on and off doesn't re-download the (much larger) ad lists, and so an
/// opted-out user never has these on disk at all.
///
/// Returns an empty string on any failure: no cookie rules is a page with a
/// consent dialog on it, which is merely the status quo, so there is nothing
/// here worth falling back to a stale copy *and* logging loudly about.
pub async fn load_annoyance_rules(cache_dir: &Path) -> RuleSet {
    let _ = std::fs::create_dir_all(cache_dir);
    load_set(cache_dir, ANNOYANCE_LIST_URLS, false)
        .await
        .unwrap_or_default()
}

/// Largest response accepted for a single list. The real lists are a few
/// megabytes; anything far beyond that is not a filter list and should not
/// be parsed into the engine or written to the cache.
const MAX_LIST_BYTES: usize = 32 * 1024 * 1024;

/// Cheap structural check that a downloaded body really is an Adblock Plus
/// filter list.
///
/// There is no signing scheme for these lists to verify against — no
/// publisher offers one, and blockers like uBlock Origin likewise rely on
/// transport security. What *is* worth defending against is the common
/// real-world failure where the transport succeeds but the body is not the
/// list: a captive portal's login page, an ISP interstitial, or a CDN error
/// page. Left unchecked those were accepted verbatim, cached, and parsed as
/// rules — quietly replacing a working rule set with one that blocks
/// nothing, with no error anywhere.
///
/// Every one of these lists begins with a `[Adblock Plus x.y]` header or a
/// `!` comment banner, and contains many rule lines; an HTML document
/// satisfies neither.
fn looks_like_filter_list(body: &str) -> bool {
    let head = body.trim_start();
    if head.is_empty() {
        return false;
    }
    let header_ok = head.starts_with("[Adblock") || head.starts_with('!');
    let rule_lines = body
        .lines()
        .filter(|line| {
            let line = line.trim();
            !line.is_empty() && !line.starts_with('!') && !line.starts_with('[')
        })
        .take(50)
        .count();
    header_ok && rule_lines >= 50
}

async fn fetch_one(client: &reqwest::Client, url: &str) -> Option<String> {
    if !url.starts_with("https://") {
        log::error!("refusing to fetch filter list over a non-HTTPS URL: {url}");
        return None;
    }

    let response = match client.get(url).send().await {
        Ok(resp) => resp,
        Err(err) => {
            log::warn!("failed to fetch {url}: {err}");
            return None;
        }
    };

    if !response.status().is_success() {
        log::warn!("filter list {url} returned HTTP {}", response.status());
        return None;
    }

    let body = match response.text().await {
        Ok(body) => body,
        Err(err) => {
            log::warn!("failed to read filter list {url}: {err}");
            return None;
        }
    };

    if body.len() > MAX_LIST_BYTES {
        log::warn!(
            "filter list {url} is implausibly large ({} bytes); ignoring it",
            body.len()
        );
        return None;
    }
    if !looks_like_filter_list(&body) {
        log::warn!("filter list {url} did not look like a filter list; ignoring it");
        return None;
    }

    Some(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A rule that starts and ends with `/` is a regular expression to the
    /// filter engine, not a path. `/vast/` here once matched "vast" anywhere in
    /// an address and blocked `rmp-vast.min.js`, which broke baskino's player.
    #[test]
    fn custom_rules_contain_no_accidental_regular_expressions() {
        for line in CUSTOM_RULES.lines().map(str::trim) {
            if line.is_empty() || line.starts_with('!') {
                continue;
            }
            assert!(
                !(line.len() > 1 && line.starts_with('/') && line.ends_with('/')),
                "`{line}` would be read as a regular expression; end it with `/*`"
            );
        }
    }

    #[test]
    fn video_ad_tag_rules_leave_player_libraries_alone() {
        let engine = crate::adblock::engine::AdblockEngine::empty();
        engine.replace_rules(&RuleSet { trusted: CUSTOM_RULES.to_string(), untrusted: String::new() });
        use crate::adblock::engine::RequestVerdict;
        let check = |url: &str| engine.check_request(url, "https://site.test/", "script", "GET", None);
        assert!(matches!(check("https://cdn.test/js/rmp-vast.min.js?v=2.6"), RequestVerdict::Allow));
        assert!(matches!(check("https://cdn.test/avast/app.js"), RequestVerdict::Allow));
        assert!(matches!(check("https://ads.test/vast/tag.xml"), RequestVerdict::Block));
        assert!(matches!(check("https://ads.test/adserver/serve.js"), RequestVerdict::Block));
    }

    fn rules(n: usize) -> String {
        (0..n)
            .map(|i| format!("||ads{i}.example.com^"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn accepts_a_real_looking_list() {
        let body = format!("[Adblock Plus 2.0]\n! Title: Test\n{}", rules(80));
        assert!(looks_like_filter_list(&body));
    }

    #[test]
    fn accepts_a_list_that_opens_with_a_comment_banner() {
        let body = format!(
            "! Title: Peter Lowe's list\n! Expires: 1 day\n{}",
            rules(80)
        );
        assert!(looks_like_filter_list(&body));
    }

    /// The failure this check exists for: a captive portal or error page
    /// returned with a 200 would otherwise be cached and parsed as rules,
    /// silently disabling blocking.
    #[test]
    fn rejects_an_html_page() {
        let body = "<!DOCTYPE html><html><head><title>Sign in</title></head>\
                    <body><h1>Please log in to use this network</h1></body></html>";
        assert!(!looks_like_filter_list(body));
    }

    #[test]
    fn rejects_an_empty_or_whitespace_body() {
        assert!(!looks_like_filter_list(""));
        assert!(!looks_like_filter_list("   \n\t\n  "));
    }

    /// A correct banner over almost no rules is a truncated or placeholder
    /// response, not a usable list.
    #[test]
    fn rejects_a_banner_with_too_few_rules() {
        let body = format!("[Adblock Plus 2.0]\n! Title: Test\n{}", rules(3));
        assert!(!looks_like_filter_list(&body));
    }

    /// Comment and section lines must not be counted as rules, or a file of
    /// pure commentary would pass.
    #[test]
    fn rejects_a_body_of_only_comments() {
        let mut body = String::from("[Adblock Plus 2.0]\n");
        for i in 0..200 {
            body.push_str(&format!("! comment line {i}\n"));
        }
        assert!(!looks_like_filter_list(&body));
    }

    #[test]
    fn rejects_rules_without_a_recognised_header() {
        assert!(!looks_like_filter_list(&rules(200)));
    }

    #[test]
    fn reads_an_expires_header_in_days() {
        let body = "[Adblock Plus 2.0]\n! Title: Test\n! Expires: 4 days\n";
        assert_eq!(parse_expires(body), Some(Duration::from_secs(4 * 86400)));
    }

    #[test]
    fn reads_an_expires_header_in_hours() {
        let body = "! Expires: 12 hours\n";
        assert_eq!(parse_expires(body), Some(Duration::from_secs(12 * 3600)));
    }

    /// The real lists write things like `! Expires: 1 day (update frequency)`.
    #[test]
    fn ignores_trailing_commentary_on_the_expires_line() {
        let body = "! Expires: 1 day (update frequency)\n";
        assert_eq!(parse_expires(body), Some(Duration::from_secs(86400)));
    }

    /// A list asking for a month would leave an install on month-old rules,
    /// and one asking for zero would download on every tick.
    #[test]
    fn clamps_absurd_expiry_values() {
        assert_eq!(
            parse_expires("! Expires: 365 days\n"),
            Some(Duration::from_secs(7 * 86400))
        );
        assert_eq!(
            parse_expires("! Expires: 0 hours\n"),
            Some(Duration::from_secs(3600))
        );
    }

    #[test]
    fn a_list_without_an_expires_header_falls_back() {
        assert_eq!(parse_expires("[Adblock Plus 2.0]\n! Title: Test\n"), None);
        assert_eq!(parse_expires("! Expires: soon\n"), None);
    }

    /// An `! Expires:` far down in the body is commentary, not a header, and
    /// scanning a multi-megabyte list for one would cost more than it saves.
    #[test]
    fn only_the_header_block_is_scanned() {
        let mut body = String::from("[Adblock Plus 2.0]\n");
        for _ in 0..60 {
            body.push_str("||ads.example.com^\n");
        }
        body.push_str("! Expires: 5 days\n");
        assert_eq!(parse_expires(&body), None);
    }

    #[test]
    fn a_ttl_cap_overrides_a_longer_declared_expiry() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("list.txt");
        std::fs::write(&path, "! Expires: 8 hours\n").unwrap();
        let two_hours = Duration::from_secs(2 * 3600);
        assert_eq!(list_ttl(&path, Some(two_hours)), two_hours);
        assert_eq!(list_ttl(&path, None), Duration::from_secs(8 * 3600));
        assert_eq!(
            list_ttl(&path, Some(Duration::from_secs(24 * 3600))),
            Duration::from_secs(8 * 3600),
            "a cap must never lengthen a list's own expiry"
        );
    }

    /// uBO's YouTube fixes land in quick-fixes; its own eight-hour expiry is
    /// too slow for them.
    #[test]
    fn quick_fixes_is_refreshed_faster_than_it_asks() {
        let quick_fixes = LIST_URLS
            .iter()
            .find(|l| l.url.ends_with("/quick-fixes.txt"))
            .expect("quick-fixes is configured");
        assert_eq!(quick_fixes.max_ttl, Some(QUICK_FIXES_TTL));
        assert!(quick_fixes.trusted);
    }

    #[test]
    fn backoff_is_absent_until_a_failure_is_recorded() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("x.fail");
        assert!(!backoff_remaining(&path));
        record_failure(&path);
        assert!(
            backoff_remaining(&path),
            "a fresh failure should hold off a retry"
        );
    }

    /// Consecutive failures must lengthen the wait, or an offline machine
    /// retries every list on every tick forever.
    #[test]
    fn repeated_failures_accumulate() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("x.fail");
        record_failure(&path);
        record_failure(&path);
        record_failure(&path);
        let recorded: u32 = std::fs::read_to_string(&path)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert_eq!(recorded, 3);
    }

    /// The trust split is a security boundary — an aggregator or regional
    /// list must not be able to reach the `trusted-*` scriptlets.
    #[test]
    fn only_vetted_publishers_are_trusted() {
        for entry in LIST_URLS.iter().chain(ANNOYANCE_LIST_URLS) {
            let vetted = entry.url.contains("uBlockOrigin/uAssets")
                || entry.url.contains("adtidy.org")
                || entry.url.contains("AdguardTeam");
            assert_eq!(
                entry.trusted, vetted,
                "{} has the wrong trust level",
                entry.url
            );
        }
    }

    /// Every configured list must be HTTPS: these bodies become the
    /// browser's blocking policy, so they must not be modifiable in transit.
    #[test]
    fn every_configured_list_url_is_https() {
        for entry in LIST_URLS.iter().chain(ANNOYANCE_LIST_URLS) {
            assert!(
                entry.url.starts_with("https://"),
                "{} is not HTTPS",
                entry.url
            );
        }
    }
}
