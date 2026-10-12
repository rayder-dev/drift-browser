use parking_lot::{Mutex, RwLock};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};

use adblock::cosmetic_filter_cache::ProceduralOrActionFilter;
use adblock::lists::{FilterSet, ParseOptions};
use adblock::request::Request as AdblockRequest;
use adblock::resources::{PermissionMask, Resource};
use adblock::Engine as AdblockEngineInner;
use serde::Serialize;

use super::filter_lists::RuleSet;

/// Permission bit granted to filters from lists whose authors are trusted to
/// use the `trusted-*` scriptlets.
///
/// One bit is enough: this is a single trust level ("shipped by a filter-list
/// project we vet"), not a capability system. Resources requiring it are
/// marked in `assets/adblock-resources.json`; everything else is injectable
/// by any list.
pub const TRUSTED_LIST_PERMISSION: PermissionMask = PermissionMask::from_bits(1);

/// Scriptlet + `$redirect` resource set (uBlock Origin's web-accessible
/// resources plus our curated scriptlets) — see
/// `assets/merge.py` for how it is generated.
///
/// Without this, two whole classes of filter silently do nothing:
/// `##+js(...)` cosmetic filters (the anti-adblock countermeasures), and
/// `$redirect=` network rules, which is what lets a tracker script be
/// *replaced* with a harmless stub instead of vanishing — the difference
/// between a page that works and a page that throws on `ga is not defined`.
const BUNDLED_RESOURCES: &str = include_str!("../../assets/adblock-resources.json");

/// Parses `BUNDLED_RESOURCES` once. A malformed asset is a build-time
/// mistake, but it must not take the whole engine down at runtime — an empty
/// set just means redirects and scriptlets are inert, which is exactly the
/// behavior this module had before they existed.
fn bundled_resources() -> Vec<Resource> {
    match serde_json::from_str::<Vec<Resource>>(BUNDLED_RESOURCES) {
        Ok(resources) => resources,
        Err(err) => {
            log::error!("bundled adblock resources failed to parse, scriptlets and $redirect inactive: {err}");
            Vec::new()
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackerCount {
    pub host: String,
    pub count: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteBlockedStats {
    pub site: String,
    pub total: u64,
    pub top_trackers: Vec<TrackerCount>,
}

/// Thin wrapper around adblock-rust's `Engine` that also tracks how many
/// network requests have been blocked, for the toolbar counter.
///
/// Filter list parsing (~140k EasyList + EasyPrivacy rules) is CPU-heavy and
/// must never run on the main thread during app startup — it's slow enough
/// in debug builds to stall WebView2 initialization. So this starts empty
/// (blocks nothing) and `replace_rules` swaps in the real rule set once it's
/// loaded in the background.
pub struct AdblockEngine {
    inner: RwLock<AdblockEngineInner>,
    blocked_count: AtomicU64,
    /// Site host -> (tracker host -> blocked count), for the per-site
    /// tracker dashboard (see commands::adblock::get_adblock_site_stats).
    /// Deliberately in-memory only, same lifetime as `blocked_count` — it
    /// resets on restart rather than persisting to disk, keeping this
    /// symmetric with the counter it's detailing rather than adding a new
    /// storage file for it.
    site_stats: Mutex<HashMap<String, HashMap<String, u64>>>,
    /// Tab id -> requests blocked on the page that tab is currently showing.
    /// Reset on navigation and dropped on close, so this is bounded by the
    /// number of open tabs rather than growing for the life of the process.
    tab_counts: Mutex<HashMap<String, u64>>,
    /// Tab id -> (blocked host -> count) for the page that tab is showing: the
    /// "which ones" behind `tab_counts`, for the shield's tooltip. Same
    /// lifetime and the same resets as `tab_counts`, and bounded per tab the
    /// way `site_stats` is.
    tab_hosts: Mutex<HashMap<String, HashMap<String, u64>>>,
    /// Private tabs. What they block is counted for the tab itself (the
    /// shield) but kept out of `site_stats`: that map feeds the Tracker
    /// Activity page of the ordinary window, which would otherwise list the
    /// sites visited in private mode.
    private_tabs: Mutex<std::collections::HashSet<String>>,
    /// uBlock Origin scriptlets the bundled set lacks, kept current by
    /// `scriptlet_updates`. Held here rather than baked into each build so a
    /// rules refresh, which builds a new inner engine, does not drop them.
    extra_resources: RwLock<Vec<Resource>>,
}

/// Most site hosts kept in `site_stats` at once, and most tracker hosts kept
/// per site.
///
/// The map is in-memory and only ever cleared by hand from the dashboard, so
/// without a bound it grew one entry per distinct (site host, tracker host)
/// pair seen since launch and never gave any of it back — a browser left
/// open for days across hundreds of sites accumulates tens of thousands of
/// entries for a view that only ever displays a few dozen. Both caps are far
/// above what the dashboard shows (`site_stats(limit)` truncates to `limit`
/// sites and 8 trackers each), so eviction only ever touches rows nothing
/// was going to display.
const MAX_TRACKED_SITES: usize = 500;
const MAX_TRACKERS_PER_SITE: usize = 100;

/// Records one blocked request, evicting the smallest-count entry when a cap
/// is reached rather than growing without limit. Smallest-first because the
/// dashboard is a "who tracks me most" view: the rows worth keeping under
/// pressure are the big ones, and a one-off host that never recurs is
/// exactly what should fall out.
fn record_block(
    stats: &mut HashMap<String, HashMap<String, u64>>,
    site_host: &str,
    tracker_host: &str,
) {
    if !stats.contains_key(site_host) && stats.len() >= MAX_TRACKED_SITES {
        if let Some(smallest) = stats
            .iter()
            .min_by_key(|(host, trackers)| (trackers.values().sum::<u64>(), (*host).clone()))
            .map(|(host, _)| host.clone())
        {
            stats.remove(&smallest);
        }
    }
    let trackers = stats.entry(site_host.to_string()).or_default();

    if !trackers.contains_key(tracker_host) && trackers.len() >= MAX_TRACKERS_PER_SITE {
        if let Some(smallest) = trackers
            .iter()
            .min_by_key(|(host, count)| (**count, (*host).clone()))
            .map(|(host, _)| host.clone())
        {
            trackers.remove(&smallest);
        }
    }
    *trackers.entry(tracker_host.to_string()).or_insert(0) += 1;
}

/// What the engine decided about one network request.
///
/// `Redirect` is deliberately distinct from `Block`: a `$redirect=` rule
/// means "serve this stub instead", and collapsing it into a plain block is
/// what makes filter lists break sites — the list author chose a surrogate
/// precisely because the page needs *something* at that URL.
pub enum RequestVerdict {
    Allow,
    Block,
    /// A `data:` URL carrying the surrogate body to serve in place of the
    /// real response.
    Redirect(String),
}

/// Everything the renderer needs to apply cosmetic filtering to one page.
#[derive(Default)]
pub struct PageResources {
    /// Plain CSS, ready to drop into a `<style>` element.
    pub css: String,
    /// Scriptlet JS (`##+js(...)`), already assembled with its dependencies.
    pub scriptlets: String,
    /// JSON-encoded procedural filters (`:has-text`, `:xpath`, `:upward`,
    /// `:remove()`, `:style()`), interpreted in-page by
    /// `procedural::SCRIPT`.
    pub procedural: Vec<String>,
}

/// Fingerprint of a rule set, used to key the compiled-engine cache.
///
/// FNV-1a over the raw text: this is a cache key, not a security boundary —
/// the input is text this process just assembled from its own cache files,
/// and the only cost of a collision is running slightly stale rules until the
/// next refresh.
fn rules_fingerprint(rules: &RuleSet) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for chunk in [
        rules.trusted.as_bytes(),
        b"\x00",
        rules.untrusted.as_bytes(),
    ] {
        for byte in chunk {
            hash ^= *byte as u64;
            hash = hash.wrapping_mul(0x1000_0000_01b3);
        }
    }
    hash
}

/// Removes compiled caches other than `keep`.
///
/// The filename carries the rule fingerprint, so every list refresh produces
/// a new one; without this the cache directory would accumulate a fresh
/// multi-megabyte file every day and never give any of it back.
fn prune_stale_caches(cache_dir: &std::path::Path, keep: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep {
            continue;
        }
        let is_engine_cache = path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("engine-") && n.ends_with(".dat"));
        if is_engine_cache {
            let _ = std::fs::remove_file(&path);
        }
    }
}

impl AdblockEngine {
    pub fn empty() -> Self {
        Self {
            inner: RwLock::new({
                let mut engine = Self::build(&RuleSet::default());
                engine.use_resources(bundled_resources());
                engine
            }),
            blocked_count: AtomicU64::new(0),
            site_stats: Mutex::new(HashMap::new()),
            tab_counts: Mutex::new(HashMap::new()),
            tab_hosts: Mutex::new(HashMap::new()),
            private_tabs: Mutex::new(std::collections::HashSet::new()),
            extra_resources: RwLock::new(Vec::new()),
        }
    }

    /// The bundled resource set plus whatever `scriptlet_updates` added.
    fn resources(&self) -> Vec<Resource> {
        let mut resources = bundled_resources();
        resources.extend(self.extra_resources.read().iter().cloned());
        resources
    }

    /// Adds uBlock Origin's current scriptlets to the live engine, keeping
    /// every bundled resource as it is (see `scriptlet_updates::extras`).
    /// Takes effect for the next page that loads; no rule re-parse needed.
    pub fn install_extra_resources(&self, remote: &[Resource]) {
        let extras = super::scriptlet_updates::extras(&bundled_resources(), remote);
        log::info!("{} uBO scriptlets added to the bundled set", extras.len());
        // Changed under the engine lock — see `commit`.
        let mut inner = self.inner.write();
        *self.extra_resources.write() = extras;
        inner.use_resources(self.resources());
    }

    /// Swaps in a newly built engine.
    ///
    /// Resources are attached again here, under the same lock
    /// `install_extra_resources` holds while it changes them: a rules
    /// refresh builds for seconds on its own thread, and an install landing
    /// in that window would otherwise be undone when the refresh committed
    /// the set it had read at the start.
    fn commit(&self, mut engine: AdblockEngineInner) {
        let mut inner = self.inner.write();
        engine.use_resources(self.resources());
        *inner = engine;
    }

    /// Parses a rule set into an engine. It has no resources yet: every path
    /// that installs one goes through `commit` (or `empty`), which attaches
    /// them — an engine without resources parses `$redirect`/`+js` rules but
    /// can never act on them, and that failure is completely silent, so there
    /// must be no way to install one by accident.
    ///
    /// The two halves of `rules` are parsed with different permissions: only
    /// filters from lists marked trusted (see `filter_lists::FilterList`) may
    /// invoke the `trusted-*` scriptlets, which can write cookies, inject
    /// HTML and rewrite network responses. A filter from an untrusted list
    /// naming one of those simply does nothing.
    fn build(rules: &RuleSet) -> AdblockEngineInner {
        let mut set = FilterSet::new(false);
        if !rules.trusted.trim().is_empty() {
            set.add_filter_list(
                rules.trusted.clone(),
                ParseOptions {
                    permissions: TRUSTED_LIST_PERMISSION,
                    ..Default::default()
                },
            );
        }
        if !rules.untrusted.trim().is_empty() {
            set.add_filter_list(rules.untrusted.clone(), ParseOptions::default());
        }
        AdblockEngineInner::new_with_filter_set(set)
    }

    pub fn replace_rules(&self, rules: &RuleSet) {
        self.commit(Self::build(rules));
    }

    /// Installs a rule set, using `cache_dir`'s compiled copy when it matches.
    ///
    /// Parsing the lists from text is by far the most expensive thing this
    /// app does at startup, and it was being done twice on every single
    /// launch — once for the 3.7 MB bundled baseline, then again for the full
    /// ~30 MB downloaded set. adblock-rust can serialize a built engine to a
    /// flatbuffer and load it back without re-parsing anything, which is what
    /// Brave ships; this uses it.
    ///
    /// The cache is keyed by a fingerprint of the exact rule text, so a
    /// refreshed list, an edited `custom-rules.txt`, or a toggled cookie list
    /// all miss the cache and rebuild rather than silently running yesterday's
    /// rules.
    pub fn replace_rules_cached(&self, rules: &RuleSet, cache_dir: &std::path::Path) {
        let fingerprint = rules_fingerprint(rules);
        let cache_file = cache_dir.join(format!("engine-{fingerprint:016x}.dat"));

        if let Ok(bytes) = std::fs::read(&cache_file) {
            let mut engine = AdblockEngineInner::new_with_list_text("");
            match engine.deserialize(&bytes) {
                Ok(()) => {
                    self.commit(engine);
                    log::info!("adblock engine restored from compiled cache");
                    return;
                }
                Err(err) => {
                    log::warn!("compiled adblock cache unusable, rebuilding: {err}");
                    let _ = std::fs::remove_file(&cache_file);
                }
            }
        }

        let engine = Self::build(rules);
        let serialized = engine.serialize();
        self.commit(engine);

        let _ = std::fs::create_dir_all(cache_dir);
        prune_stale_caches(cache_dir, &cache_file);
        if let Err(err) = crate::atomic_file::write_atomic(&cache_file, &serialized) {
            log::warn!("failed to write compiled adblock cache: {err}");
        }
    }

    /// Checks a network request against the filter lists, incrementing the
    /// blocked-request counter and attributing the block to `source_url`'s
    /// host for the per-site dashboard.
    ///
    /// `source_url` must be the URL of the document that *initiated* the
    /// request, not the tab's current top-level URL — third-party
    /// classification depends entirely on getting that right.
    /// Blocked-request count for one tab, for the toolbar badge.
    ///
    /// The badge used to show a single process-wide total, which meant it
    /// answered "how many requests has this browser blocked since launch"
    /// while sitting next to the address bar of one particular page — a
    /// number that only goes up, never matches what the current site did, and
    /// cannot be used to tell a heavy tracker page from a clean one.
    pub fn tab_blocked_count(&self, tab_id: &str) -> u64 {
        self.tab_counts.lock().get(tab_id).copied().unwrap_or(0)
    }

    /// Resets a tab's counter, called when it navigates — the badge describes
    /// the page being looked at, so it has to start over with each one.
    pub fn reset_tab_count(&self, tab_id: &str) {
        self.tab_counts.lock().remove(tab_id);
        self.tab_hosts.lock().remove(tab_id);
    }

    /// Drops a closed tab's counter so the map does not grow for the life of
    /// the process.
    pub fn forget_tab(&self, tab_id: &str) {
        self.tab_counts.lock().remove(tab_id);
        self.tab_hosts.lock().remove(tab_id);
        self.private_tabs.lock().remove(tab_id);
    }

    /// Marks a tab as private, before its first request: what it blocks is
    /// no longer added to the per-site statistics. See `private_tabs`.
    pub fn mark_private(&self, tab_id: &str) {
        self.private_tabs.lock().insert(tab_id.to_string());
    }

    /// The hosts blocked on the page a tab is showing, most blocked first, at
    /// most `limit` of them.
    pub fn tab_blocked_hosts(&self, tab_id: &str, limit: usize) -> Vec<TrackerCount> {
        let hosts = self.tab_hosts.lock();
        let Some(hosts) = hosts.get(tab_id) else {
            return Vec::new();
        };
        let mut list: Vec<TrackerCount> = hosts
            .iter()
            .map(|(host, count)| TrackerCount { host: host.clone(), count: *count })
            .collect();
        list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.host.cmp(&b.host)));
        list.truncate(limit);
        list
    }

    pub fn check_request(
        &self,
        url: &str,
        source_url: &str,
        request_type: &str,
        method: &str,
        tab_id: Option<&str>,
    ) -> RequestVerdict {
        // `AdblockRequest::new` only fails to parse `url` when it has no
        // parseable host — `data:`/`blob:` and similar, since by the time
        // WebView2 hands this a URL it has already been through Chromium's
        // own canonicalizer. Falling open here is the same shape as the
        // adblock-webview_filter fail-open this codebase already fixed once,
        // but not the same bug: no domain-based filter list rule could ever
        // match a hostless destination anyway (this is also how uBlock
        // Origin behaves), so there is nothing this engine could have blocked
        // that it is instead allowing.
        let Ok(request) = AdblockRequest::new(url, source_url, request_type, method) else {
            return RequestVerdict::Allow;
        };
        let result = self.inner.read().check_network_request(&request);

        if !result.should_block() {
            return RequestVerdict::Allow;
        }

        let private = tab_id.is_some_and(|id| self.private_tabs.lock().contains(id));
        self.record_blocked(url, source_url, private);
        if let Some(tab_id) = tab_id {
            *self
                .tab_counts
                .lock()
                .entry(tab_id.to_string())
                .or_insert(0) += 1;
            if let Some(host) = tauri::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)) {
                let mut all = self.tab_hosts.lock();
                let hosts = all.entry(tab_id.to_string()).or_default();
                if !hosts.contains_key(&host) && hosts.len() >= MAX_TRACKERS_PER_SITE {
                    if let Some(smallest) = hosts
                        .iter()
                        .min_by_key(|(h, c)| (**c, (*h).clone()))
                        .map(|(h, _)| h.clone())
                    {
                        hosts.remove(&smallest);
                    }
                }
                *hosts.entry(host).or_insert(0) += 1;
            }
        }
        match result.redirect {
            Some(data_url) => RequestVerdict::Redirect(data_url),
            None => RequestVerdict::Block,
        }
    }

    fn record_blocked(&self, url: &str, source_url: &str, private: bool) {
        self.blocked_count.fetch_add(1, Ordering::Relaxed);
        if private {
            return;
        }
        if let (Ok(site), Ok(tracker)) = (tauri::Url::parse(source_url), tauri::Url::parse(url)) {
            if let (Some(site_host), Some(tracker_host)) = (site.host_str(), tracker.host_str()) {
                let mut stats = self.site_stats.lock();
                record_block(&mut stats, site_host, tracker_host);
            }
        }
    }

    /// `$csp=` directives to merge into the document's Content-Security-Policy,
    /// if any rule matches this navigation. This is how filter lists shut down
    /// inline-script pop-unders that no URL-based rule can reach.
    pub fn csp_directives(&self, url: &str, source_url: &str) -> Option<String> {
        let request = AdblockRequest::new(url, source_url, "document", "GET").ok()?;
        self.inner.read().get_csp_directives(&request)
    }

    /// Everything needed to apply cosmetic filtering to `url` — hiding CSS,
    /// scriptlets, and procedural filters.
    ///
    /// Previously only `hide_selectors` was read, which silently discarded
    /// the scriptlets, the procedural filters, and the `$generichide`
    /// exception; the last of those meant generic rules were applied even on
    /// pages where a list had explicitly asked for them not to be, which is a
    /// direct cause of over-blocking.
    pub fn page_resources(&self, url: &str) -> PageResources {
        let resources = self.inner.read().url_cosmetic_resources(url);

        let mut css = String::new();
        if !resources.hide_selectors.is_empty() {
            let selectors: Vec<String> = resources.hide_selectors.into_iter().collect();
            css.push_str(&selectors.join(","));
            css.push_str("{display:none!important}");
        }

        let mut procedural = Vec::new();
        for encoded in resources.procedural_actions {
            match serde_json::from_str::<ProceduralOrActionFilter>(&encoded) {
                Ok(filter) => match filter.as_css() {
                    Some((selector, style)) => {
                        css.push_str(&selector);
                        css.push('{');
                        css.push_str(&style);
                        css.push('}');
                    }
                    None => procedural.push(encoded),
                },
                Err(_) => procedural.push(encoded),
            }
        }

        PageResources {
            css,
            scriptlets: resources.injected_script,
            procedural,
        }
    }

    /// Generic (non-site-specific) hiding CSS for the classes and ids that
    /// actually occur on the page.
    ///
    /// This is the second half of cosmetic filtering, and it was missing
    /// entirely: `url_cosmetic_resources` only returns the rules scoped to
    /// the site, and the tens of thousands of generic `##.banner-ad`-style
    /// rules are deliberately *not* included there — a page cannot be handed
    /// all of them, so the engine instead expects to be asked which ones the
    /// page's own class/id tokens could possibly match.
    ///
    /// Returns an empty string when the page carries a `$generichide`
    /// exception, which is a list author saying "the generic rules break this
    /// site" — honouring it is a direct fix for over-blocking.
    pub fn generic_selectors(&self, url: &str, classes: &[String], ids: &[String]) -> String {
        let engine = self.inner.read();
        let resources = engine.url_cosmetic_resources(url);
        if resources.generichide {
            return String::new();
        }
        let selectors = engine.hidden_class_id_selectors(classes, ids, &resources.exceptions);
        if selectors.is_empty() {
            return String::new();
        }
        format!("{}{{display:none!important}}", selectors.join(","))
    }

    pub fn blocked_count(&self) -> u64 {
        self.blocked_count.load(Ordering::Relaxed)
    }

    /// Per-site blocked-tracker breakdown for the tracker dashboard, sites
    /// sorted by total blocked count (each site's own top trackers sorted
    /// the same way, capped to 8 so one site with hundreds of distinct
    /// tracker hosts doesn't dominate the response).
    pub fn site_stats(&self, limit: usize) -> Vec<SiteBlockedStats> {
        let stats = self.site_stats.lock();
        let mut sites: Vec<SiteBlockedStats> = stats
            .iter()
            .map(|(site, trackers)| {
                let total = trackers.values().sum();
                let mut top_trackers: Vec<TrackerCount> = trackers
                    .iter()
                    .map(|(host, count)| TrackerCount {
                        host: host.clone(),
                        count: *count,
                    })
                    .collect();
                top_trackers.sort_by_key(|t| std::cmp::Reverse(t.count));
                top_trackers.truncate(40);
                SiteBlockedStats {
                    site: site.clone(),
                    total,
                    top_trackers,
                }
            })
            .collect();
        sites.sort_by_key(|s| std::cmp::Reverse(s.total));
        sites.truncate(limit);
        sites
    }

    /// Resets both the counter and the per-site breakdown together, so the
    /// dashboard's "Clear" action and the toolbar badge never disagree about
    /// whether stats were reset.
    pub fn clear_stats(&self) {
        self.blocked_count.store(0, Ordering::Relaxed);
        self.site_stats.lock().clear();
        self.tab_counts.lock().clear();
        self.tab_hosts.lock().clear();
    }
}

#[cfg(test)]
mod engine_behavior_tests {
    use super::*;

    /// Rules from a trusted list — the common case for these tests, since
    /// most of what they exercise is unaffected by the trust level.
    fn engine_with(rules: &str) -> AdblockEngine {
        let engine = AdblockEngine::empty();
        engine.replace_rules(&RuleSet {
            trusted: rules.to_string(),
            untrusted: String::new(),
        });
        engine
    }

    /// Diagnostic, not a check: which rule of the real lists answers for a
    /// URL. `DRIFT_FILTERS=<filters.txt> DRIFT_URL=<url> DRIFT_SOURCE=<page>
    /// cargo test --lib which_rule -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn which_rule_blocks_this_url() {
        let Ok(url) = std::env::var("DRIFT_URL") else {
            return;
        };
        let source = std::env::var("DRIFT_SOURCE").unwrap_or_else(|_| url.clone());
        let ty = std::env::var("DRIFT_TYPE").unwrap_or_else(|_| "script".into());
        let request = AdblockRequest::new(&url, &source, &ty, "GET").unwrap();
        // `DRIFT_DAT` is the compiled engine the browser itself runs on
        // (`engine-*.dat` in its data folder); `DRIFT_FILTERS` is list text.
        let result = if let Ok(dat) = std::env::var("DRIFT_DAT") {
            let mut inner = AdblockEngineInner::new_with_list_text("");
            inner.deserialize(&std::fs::read(dat).unwrap()).unwrap();
            inner.check_network_request(&request)
        } else {
            let path = std::env::var("DRIFT_FILTERS").unwrap();
            let engine = engine_with(&std::fs::read_to_string(path).unwrap());
            let result = engine.inner.read().check_network_request(&request);
            result
        };
        println!(
            "block={} filter={:?} exception={:?} redirect={:?}",
            result.should_block(),
            result.filter,
            result.exception,
            result.redirect.as_ref().map(|r| r.len())
        );
    }

    /// Diagnostic, not a check: the hiding CSS and procedural filters the
    /// browser really builds for a page, from the compiled engine it runs on.
    /// `DRIFT_DAT=<engine-*.dat> DRIFT_URL=<page> cargo test --lib
    /// what_css_does_this_page_get -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn what_css_does_this_page_get() {
        let Ok(url) = std::env::var("DRIFT_URL") else {
            return;
        };
        let engine = AdblockEngine::empty();
        let dat = std::env::var("DRIFT_DAT").unwrap();
        let mut inner = AdblockEngineInner::new_with_list_text("");
        inner.deserialize(&std::fs::read(dat).unwrap()).unwrap();
        engine.commit(inner);
        let page = engine.page_resources(&url);
        println!("CSS_BEGIN\n{}\nCSS_END", page.css);
        println!("PROCEDURAL {}", page.procedural.len());
        for filter in &page.procedural {
            println!("  {filter}");
        }
    }

    /// Rules from a list we do not vet.
    fn untrusted_engine_with(rules: &str) -> AdblockEngine {
        let engine = AdblockEngine::empty();
        engine.replace_rules(&RuleSet {
            trusted: String::new(),
            untrusted: rules.to_string(),
        });
        engine
    }

    /// The whole scriptlet and `$redirect` feature set is silently inert if
    /// this asset fails to parse, and nothing at runtime would say so.
    #[test]
    fn the_bundled_resource_set_parses() {
        let resources = bundled_resources();
        assert!(
            resources.len() > 40,
            "expected the uBO redirect set plus scriptlets, got {}",
            resources.len()
        );
        let names: Vec<&str> = resources.iter().map(|r| r.name.as_str()).collect();
        assert!(names.contains(&"noop.js"), "missing the noop redirect");
        assert!(
            names.contains(&"google-analytics_analytics.js"),
            "missing the analytics surrogate"
        );
        assert!(
            names.contains(&"set-constant.js"),
            "missing the set-constant scriptlet"
        );
    }

    /// The scriptlets the lists we ship actually reference, by rule count.
    ///
    /// Guards against a regression that is otherwise invisible: a renamed or
    /// dropped resource makes every `##+js(name, …)` filter using it a silent
    /// no-op, with no error anywhere. These names were picked by counting
    /// actual usage across the configured lists, not guessed — `aeld` alone
    /// backs over 200 rules.
    #[test]
    fn the_most_used_scriptlet_names_all_resolve() {
        let resources = bundled_resources();
        let mut names = std::collections::HashSet::new();
        for resource in &resources {
            for name in std::iter::once(&resource.name).chain(resource.aliases.iter()) {
                names.insert(name.clone());
                names.insert(name.trim_end_matches(".js").to_string());
            }
        }
        for required in [
            "aeld",
            "aopr",
            "aopw",
            "acs",
            "aost",
            "set",
            "nostif",
            "nosiif",
            "nano-sib",
            "nano-stb",
            "nowoif",
            "rpnt",
            "rmnt",
            "ra",
            "rc",
            "href-sanitizer",
            "remove-cookie",
            "cookie-remover",
            "json-prune",
            "nowebrtc",
            "norafif",
            "nobab",
            "nofab",
            "noeval",
            "popads-dummy",
            "trusted-set-cookie",
            "trusted-prevent-dom-bypass",
            "trusted-replace-xhr-response",
        ] {
            assert!(
                names.contains(required),
                "no resource provides `{required}`"
            );
        }
    }

    #[test]
    fn a_plain_rule_blocks() {
        let engine = engine_with("||ads.example.com^");
        assert!(matches!(
            engine.check_request(
                "https://ads.example.com/a.js",
                "https://news.test/",
                "script",
                "GET",
                None
            ),
            RequestVerdict::Block
        ));
    }

    #[test]
    fn an_exception_rule_unblocks() {
        let engine = engine_with("||ads.example.com^\n@@||ads.example.com/allowed.js");
        assert!(matches!(
            engine.check_request(
                "https://ads.example.com/allowed.js",
                "https://news.test/",
                "script",
                "GET",
                None
            ),
            RequestVerdict::Allow
        ));
    }

    /// `$important` must beat an exception — this is the ordering that makes
    /// anti-circumvention lists work at all.
    #[test]
    fn important_beats_an_exception() {
        let engine = engine_with("||ads.example.com^$important\n@@||ads.example.com^");
        assert!(matches!(
            engine.check_request(
                "https://ads.example.com/a.js",
                "https://news.test/",
                "script",
                "GET",
                None
            ),
            RequestVerdict::Block
        ));
    }

    #[test]
    fn badfilter_disables_a_rule() {
        let engine = engine_with("||ads.example.com^\n||ads.example.com^$badfilter");
        assert!(matches!(
            engine.check_request(
                "https://ads.example.com/a.js",
                "https://news.test/",
                "script",
                "GET",
                None
            ),
            RequestVerdict::Allow
        ));
    }

    /// The bug that made `source_url` correctness matter: with the wrong
    /// initiator, a first-party request is judged third-party and vice versa.
    #[test]
    fn third_party_scoping_follows_the_initiator() {
        let engine = engine_with("||tracker.test^$third-party");
        assert!(matches!(
            engine.check_request(
                "https://tracker.test/t.gif",
                "https://news.test/",
                "image",
                "GET",
                None
            ),
            RequestVerdict::Block
        ));
        assert!(
            matches!(
                engine.check_request(
                    "https://tracker.test/t.gif",
                    "https://tracker.test/page",
                    "image",
                    "GET",
                    None
                ),
                RequestVerdict::Allow
            ),
            "a first-party request matched a $third-party rule"
        );
    }

    /// `$subdocument` rules were unreachable before iframe navigations were
    /// distinguished from top-level ones — WebView2 reports both as
    /// `document`.
    #[test]
    fn subdocument_rules_match_only_frames() {
        let engine = engine_with("||ads.example.com^$subdocument");
        assert!(matches!(
            engine.check_request(
                "https://ads.example.com/frame.html",
                "https://news.test/",
                "subdocument",
                "GET",
                None
            ),
            RequestVerdict::Block
        ));
        assert!(matches!(
            engine.check_request(
                "https://ads.example.com/frame.html",
                "https://news.test/",
                "document",
                "GET",
                None
            ),
            RequestVerdict::Allow
        ));
    }

    /// The single most important anti-breakage feature: the request is
    /// stopped, but a working stub is served in its place.
    #[test]
    fn a_redirect_rule_serves_a_surrogate() {
        let engine = engine_with(
            "||google-analytics.com/analytics.js$script,redirect=google-analytics_analytics.js",
        );
        match engine.check_request(
            "https://www.google-analytics.com/analytics.js",
            "https://news.test/",
            "script",
            "GET",
            None,
        ) {
            RequestVerdict::Redirect(data_url) => {
                assert!(data_url.starts_with("data:application/javascript"));
                assert!(data_url.contains("base64,"));
            }
            _ => panic!("expected a surrogate, got a plain block or allow"),
        }
    }

    #[test]
    fn a_redirect_to_an_unknown_resource_still_blocks() {
        let engine = engine_with("||ads.example.com^$script,redirect=no-such-resource.js");
        assert!(matches!(
            engine.check_request(
                "https://ads.example.com/a.js",
                "https://news.test/",
                "script",
                "GET",
                None
            ),
            RequestVerdict::Block
        ));
    }

    /// The trust boundary: a `trusted-*` scriptlet named by a list we do not
    /// vet must not be injectable, while the same filter from a vetted list
    /// works. These scriptlets write cookies and rewrite responses, so this
    /// is the check that keeps a compromised aggregator list from doing so.
    #[test]
    fn trusted_scriptlets_require_a_trusted_list() {
        let rule = "news.test##+js(trusted-set-cookie, consent, yes)";

        let vetted = engine_with(rule);
        assert!(
            vetted
                .page_resources("https://news.test/")
                .scriptlets
                .contains("trustedSetCookie"),
            "a vetted list could not use a trusted scriptlet"
        );

        let unvetted = untrusted_engine_with(rule);
        assert!(
            unvetted
                .page_resources("https://news.test/")
                .scriptlets
                .is_empty(),
            "an unvetted list reached a trusted scriptlet"
        );
    }

    /// Ordinary scriptlets must stay available to every list — the trust
    /// gate applies only to the `trusted-*` family.
    #[test]
    fn untrusted_lists_keep_ordinary_scriptlets() {
        let engine = untrusted_engine_with("news.test##+js(set-constant, adsEnabled, false)");
        assert!(engine
            .page_resources("https://news.test/")
            .scriptlets
            .contains("setConstant"));
    }

    #[test]
    fn a_scriptlet_filter_produces_injectable_javascript() {
        let engine = engine_with("news.test##+js(set-constant, adsEnabled, false)");
        let resources = engine.page_resources("https://news.test/article");
        assert!(
            resources.scriptlets.contains("setConstant"),
            "scriptlet body was not assembled: {:?}",
            resources.scriptlets
        );
        assert!(
            resources.scriptlets.contains("adsEnabled"),
            "the filter's arguments were not passed through"
        );
    }

    #[test]
    fn scriptlets_are_scoped_to_their_site() {
        let engine = engine_with("news.test##+js(set-constant, adsEnabled, false)");
        assert!(engine
            .page_resources("https://other.test/")
            .scriptlets
            .is_empty());
    }

    #[test]
    fn hiding_rules_become_css() {
        let engine = engine_with("news.test###banner\nnews.test##.promo");
        let css = engine.page_resources("https://news.test/").css;
        assert!(css.contains("#banner"));
        assert!(css.contains(".promo"));
        assert!(css.contains("display:none!important"));
    }

    /// `:has-text` cannot be expressed in CSS and must reach the in-page
    /// interpreter rather than being dropped.

    #[test]
    fn procedural_filters_are_surfaced() {
        let engine = engine_with("news.test##div.item:has-text(Sponsored)");
        let resources = engine.page_resources("https://news.test/");
        assert_eq!(resources.procedural.len(), 1);
        assert!(resources.procedural[0].contains("has-text"));
    }

    /// A `:style()` rule is pure CSS, so it belongs in the stylesheet rather
    /// than costing a DOM scan in the interpreter.
    #[test]
    fn style_actions_are_folded_into_the_stylesheet() {
        let engine = engine_with("news.test##.sticky:style(position: static !important)");
        let resources = engine.page_resources("https://news.test/");
        assert!(
            resources.procedural.is_empty(),
            "a pure-CSS rule was left for the interpreter"
        );
        assert!(resources.css.contains("position: static"));
    }

    /// Generic rules are withheld from the per-site set on purpose and only
    /// reachable through the class/id pass — which was never being called.
    #[test]
    fn generic_rules_come_back_from_the_class_id_pass() {
        let engine = engine_with("##.sponsored-banner");
        assert!(
            !engine
                .page_resources("https://news.test/")
                .css
                .contains("sponsored-banner"),
            "generic rules should not be in the per-site set"
        );
        let css =
            engine.generic_selectors("https://news.test/", &["sponsored-banner".to_string()], &[]);
        assert!(css.contains(".sponsored-banner"), "got: {css:?}");
    }

    #[test]
    fn unrelated_classes_pull_in_nothing() {
        let engine = engine_with("##.sponsored-banner");
        assert!(engine
            .generic_selectors("https://news.test/", &["article-body".to_string()], &[])
            .is_empty());
    }

    /// `$generichide` is a list author saying the generic rules break this
    /// site; ignoring it is a direct cause of over-blocking.
    #[test]
    fn generichide_suppresses_the_generic_pass() {
        let engine = engine_with("##.sponsored-banner\n@@||news.test^$generichide");
        assert!(engine
            .generic_selectors("https://news.test/", &["sponsored-banner".to_string()], &[])
            .is_empty());
    }

    #[test]
    fn csp_rules_produce_directives() {
        let engine = engine_with("||news.test^$csp=script-src 'self'");
        let directives = engine.csp_directives("https://news.test/", "https://news.test/");
        assert_eq!(directives.as_deref(), Some("script-src 'self'"));
    }

    #[test]
    fn the_blocked_counter_tracks_verdicts() {
        let engine = engine_with("||ads.example.com^");
        assert_eq!(engine.blocked_count(), 0);
        engine.check_request(
            "https://ads.example.com/a.js",
            "https://news.test/",
            "script",
            "GET",
            None,
        );
        engine.check_request(
            "https://safe.example.com/a.js",
            "https://news.test/",
            "script",
            "GET",
            None,
        );
        assert_eq!(engine.blocked_count(), 1);
    }

    fn remote_scriptlet(name: &str, source: &str, permission: PermissionMask) -> Resource {
        use base64::Engine as _;
        Resource {
            name: name.to_string(),
            aliases: Vec::new(),
            kind: adblock::resources::ResourceType::Mime(
                adblock::resources::MimeType::ApplicationJavascript,
            ),
            content: base64::engine::general_purpose::STANDARD.encode(source),
            dependencies: Vec::new(),
            permission,
        }
    }

    /// The point of `scriptlet_updates`: a rule naming a scriptlet the
    /// bundled set lacks starts working once uBO's set is installed, and
    /// stays working across the rule refreshes that rebuild the engine.
    #[test]
    fn installed_extras_make_new_scriptlets_work_across_rebuilds() {
        let rule = "news.test##+js(drift-test-new, 1)";
        let engine = engine_with(rule);
        assert!(engine
            .page_resources("https://news.test/")
            .scriptlets
            .is_empty());

        engine.install_extra_resources(&[remote_scriptlet(
            "drift-test-new.js",
            "function driftTestNew(a) { window.__x = a; }",
            Default::default(),
        )]);
        assert!(engine
            .page_resources("https://news.test/")
            .scriptlets
            .contains("driftTestNew"));

        engine.replace_rules(&trusted(rule));
        assert!(
            engine
                .page_resources("https://news.test/")
                .scriptlets
                .contains("driftTestNew"),
            "a rules refresh dropped the installed scriptlets"
        );
    }

    /// A downloaded scriptlet marked as needing trust is gated exactly like
    /// a bundled `trusted-*` one.
    #[test]
    fn installed_trusted_scriptlets_still_require_a_trusted_list() {
        let rule = "news.test##+js(drift-test-trusted, 1)";
        let extra = remote_scriptlet(
            "drift-test-trusted.js",
            "function driftTestTrusted(a) { window.__x = a; }",
            TRUSTED_LIST_PERMISSION,
        );

        let unvetted = untrusted_engine_with(rule);
        unvetted.install_extra_resources(std::slice::from_ref(&extra));
        assert!(unvetted
            .page_resources("https://news.test/")
            .scriptlets
            .is_empty());

        let vetted = engine_with(rule);
        vetted.install_extra_resources(&[extra]);
        assert!(vetted
            .page_resources("https://news.test/")
            .scriptlets
            .contains("driftTestTrusted"));
    }

    /// The compiled cache must produce an engine that behaves identically,
    /// including for the resource-backed rules that are not part of the
    /// serialized form and have to be re-attached on load.
    fn trusted(rules: &str) -> RuleSet {
        RuleSet {
            trusted: rules.to_string(),
            untrusted: String::new(),
        }
    }

    #[test]
    fn a_cached_engine_round_trips() {
        let dir = tempfile::tempdir().expect("tempdir");
        let rules = "||ads.example.com^\n\
                     ||google-analytics.com/analytics.js$script,redirect=google-analytics_analytics.js\n\
                     news.test##+js(set-constant, adsEnabled, false)";

        let first = AdblockEngine::empty();
        first.replace_rules_cached(&trusted(rules), dir.path());
        assert!(matches!(
            first.check_request(
                "https://ads.example.com/a.js",
                "https://news.test/",
                "script",
                "GET",
                None
            ),
            RequestVerdict::Block
        ));

        let second = AdblockEngine::empty();
        second.replace_rules_cached(&trusted(rules), dir.path());
        assert!(matches!(
            second.check_request(
                "https://ads.example.com/a.js",
                "https://news.test/",
                "script",
                "GET",
                None
            ),
            RequestVerdict::Block
        ));
        assert!(
            matches!(
                second.check_request(
                    "https://www.google-analytics.com/analytics.js",
                    "https://news.test/",
                    "script",
                    "GET",
                    None
                ),
                RequestVerdict::Redirect(_)
            ),
            "resources were not re-attached to the deserialized engine"
        );
        assert!(second
            .page_resources("https://news.test/")
            .scriptlets
            .contains("setConstant"));
    }

    /// A changed rule set must not be answered from the previous set's cache.
    #[test]
    fn changing_the_rules_invalidates_the_cache() {
        let dir = tempfile::tempdir().expect("tempdir");
        let first = AdblockEngine::empty();
        first.replace_rules_cached(&trusted("||ads.example.com^"), dir.path());

        let second = AdblockEngine::empty();
        second.replace_rules_cached(&trusted("||other.example.com^"), dir.path());
        assert!(matches!(
            second.check_request(
                "https://ads.example.com/a.js",
                "https://news.test/",
                "script",
                "GET",
                None
            ),
            RequestVerdict::Allow
        ));
        assert!(matches!(
            second.check_request(
                "https://other.example.com/a.js",
                "https://news.test/",
                "script",
                "GET",
                None
            ),
            RequestVerdict::Block
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn totals(stats: &HashMap<String, HashMap<String, u64>>, site: &str) -> u64 {
        stats.get(site).map(|t| t.values().sum()).unwrap_or(0)
    }

    #[test]
    fn counts_accumulate_per_site_and_tracker() {
        let mut stats = HashMap::new();
        record_block(&mut stats, "news.test", "ads.test");
        record_block(&mut stats, "news.test", "ads.test");
        record_block(&mut stats, "news.test", "pixel.test");
        assert_eq!(stats["news.test"]["ads.test"], 2);
        assert_eq!(totals(&stats, "news.test"), 3);
    }

    #[test]
    fn site_count_is_bounded_and_evicts_the_quietest() {
        let mut stats = HashMap::new();
        for _ in 0..50 {
            record_block(&mut stats, "busy.test", "ads.test");
        }
        for i in 0..MAX_TRACKED_SITES - 1 {
            record_block(&mut stats, &format!("quiet{i}.test"), "ads.test");
        }
        assert_eq!(stats.len(), MAX_TRACKED_SITES);

        record_block(&mut stats, "newcomer.test", "ads.test");
        assert_eq!(stats.len(), MAX_TRACKED_SITES, "map grew past its cap");
        assert!(
            stats.contains_key("busy.test"),
            "the busiest site was evicted"
        );
        assert!(stats.contains_key("newcomer.test"));
    }

    #[test]
    fn tracker_count_per_site_is_bounded() {
        let mut stats = HashMap::new();
        for _ in 0..9 {
            record_block(&mut stats, "news.test", "persistent.test");
        }
        for i in 0..MAX_TRACKERS_PER_SITE * 2 {
            record_block(&mut stats, "news.test", &format!("oneoff{i}.test"));
        }
        let trackers = &stats["news.test"];
        assert!(
            trackers.len() <= MAX_TRACKERS_PER_SITE,
            "per-site map grew past its cap"
        );
        assert!(
            trackers.contains_key("persistent.test"),
            "the most-seen tracker was evicted in favour of one-offs"
        );
    }

    /// An existing site must never trigger eviction — only a genuinely new
    /// key can push the map over its cap.
    #[test]
    fn repeat_hits_on_a_full_map_evict_nothing() {
        let mut stats = HashMap::new();
        for i in 0..MAX_TRACKED_SITES {
            record_block(&mut stats, &format!("s{i}.test"), "ads.test");
        }
        record_block(&mut stats, "s0.test", "ads.test");
        assert_eq!(stats.len(), MAX_TRACKED_SITES);
        assert_eq!(stats["s0.test"]["ads.test"], 2);
    }
}
