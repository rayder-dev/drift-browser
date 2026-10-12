//! CNAME uncloaking.
//!
//! Trackers increasingly hide behind a subdomain of the site you are visiting
//! — `metrics.example.com` is a CNAME for `example.eulerian.net`, so every
//! blocklist entry naming the tracker misses, the request looks first-party,
//! and it carries the site's own cookies. Blocking this requires seeing the
//! canonical name behind the host.
//!
//! Brave and uBO do this inside the browser's own DNS path, which WebView2
//! does not expose. What it does expose is a synchronous request handler on
//! the UI thread — and a blocking DNS lookup there would freeze the browser
//! for the duration of every cache miss. So this is deliberately *not*
//! synchronous:
//!
//!   * a resolved host is answered from cache immediately, on the UI thread,
//!     with no I/O at all;
//!   * a miss schedules a background lookup and lets the request through this
//!     once, so the first request to a novel host is never delayed.
//!
//! The practical consequence is that uncloaking takes effect from a host's
//! *second* request onward rather than its first. For the tracking this
//! targets that is nearly always enough: these hosts are hit repeatedly
//! across a page and a session, and the cache is warm long before the bulk of
//! the requests happen. It is an honest trade — the alternative on this
//! platform is a visibly janky browser.

use parking_lot::RwLock;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How long a resolution is trusted before it is looked up again. DNS TTLs
/// for these records are typically far shorter, but the mapping itself (which
/// CDN/tracker a hostname is fronted by) changes on the order of months, and
/// re-resolving aggressively would mean constant background DNS traffic for
/// no blocking benefit.
const ENTRY_TTL: Duration = Duration::from_secs(6 * 60 * 60);

/// Cap on cached hosts. A long browsing session touches a lot of hostnames;
/// without a bound this grows forever. Well above the working set of any
/// realistic session, so eviction is rare.
const MAX_ENTRIES: usize = 4096;

/// Most lookups allowed to be in flight at once. Without this, a page that
/// fires requests at a hundred novel hosts would spawn a hundred blocking
/// threads at once.
const MAX_INFLIGHT: usize = 8;

struct Entry {
    /// The canonical hostname, or `None` when the host has no CNAME (the
    /// common case, cached just as deliberately as a hit — otherwise every
    /// non-cloaked host would be re-resolved forever).
    canonical: Option<String>,
    resolved_at: Instant,
}

pub struct CnameResolver {
    /// `Arc` rather than a plain field: the background lookup outlives the
    /// borrow of `&self` that started it, and has to write its answer back.
    cache: Arc<RwLock<HashMap<String, Entry>>>,
    inflight: Arc<AtomicUsize>,
}

impl Default for CnameResolver {
    fn default() -> Self {
        Self::new()
    }
}

impl CnameResolver {
    pub fn new() -> Self {
        Self {
            cache: Arc::new(RwLock::new(HashMap::new())),
            inflight: Arc::new(AtomicUsize::new(0)),
        }
    }

    /// The canonical hostname behind `host`, if one is already known.
    ///
    /// Never blocks. On a miss this schedules a background lookup and returns
    /// `None`, so the caller proceeds as though the host were not cloaked.
    pub fn lookup(&self, host: &str) -> Option<String> {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        if host.is_empty() || is_ip_literal(&host) {
            return None;
        }

        if let Some(entry) = self.cache.read().get(&host) {
            if entry.resolved_at.elapsed() < ENTRY_TTL {
                return entry.canonical.clone();
            }
        }

        self.schedule(host);
        None
    }

    fn schedule(&self, host: String) {
        let inflight = self.inflight.clone();
        if inflight
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < MAX_INFLIGHT).then_some(n + 1)
            })
            .is_err()
        {
            return;
        }

        {
            let mut cache = self.cache.write();
            evict_if_full(&mut cache);
            cache.insert(
                host.clone(),
                Entry {
                    canonical: None,
                    resolved_at: Instant::now(),
                },
            );
        }

        let cache = self.cache.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let resolved = resolve_cname(&host);
            inflight.fetch_sub(1, Ordering::AcqRel);
            if resolved.is_some() {
                cache.write().insert(
                    host,
                    Entry {
                        canonical: resolved,
                        resolved_at: Instant::now(),
                    },
                );
            }
        });
    }
}

/// Drops the oldest entries once the cache is full. A plain "clear the
/// oldest half" rather than a true LRU: this map is consulted on the UI
/// thread, so the read path must stay a single hash lookup with no bookkeeping
/// writes, and eviction here is rare enough that its cost does not matter.
fn evict_if_full(cache: &mut HashMap<String, Entry>) {
    if cache.len() < MAX_ENTRIES {
        return;
    }
    let mut ages: Vec<(String, Instant)> = cache
        .iter()
        .map(|(host, entry)| (host.clone(), entry.resolved_at))
        .collect();
    ages.sort_by_key(|(_, at)| *at);
    for (host, _) in ages.iter().take(MAX_ENTRIES / 2) {
        cache.remove(host);
    }
}

/// Hosts that are already literal addresses have no CNAME and must not be
/// handed to the resolver.
fn is_ip_literal(host: &str) -> bool {
    host.starts_with('[') || host.parse::<std::net::IpAddr>().is_ok()
}

#[cfg(windows)]
fn resolve_cname(host: &str) -> Option<String> {
    use windows::core::HSTRING;
    use windows::Win32::NetworkManagement::Dns::{
        DnsFree, DnsFreeRecordList, DnsQuery_W, DNS_QUERY_STANDARD, DNS_RECORDA, DNS_TYPE_CNAME,
    };

    let name = HSTRING::from(host);
    let mut records: *mut DNS_RECORDA = std::ptr::null_mut();
    let status = unsafe {
        DnsQuery_W(
            &name,
            DNS_TYPE_CNAME,
            DNS_QUERY_STANDARD,
            None,
            &mut records,
            None,
        )
    };
    if status.is_err() || records.is_null() {
        return None;
    }

    let mut canonical = None;
    let mut cursor = records;
    while !cursor.is_null() {
        let record = unsafe { &*cursor };
        if record.wType == DNS_TYPE_CNAME.0 {
            let target = unsafe { record.Data.CNAME.pNameHost };
            if !target.is_null() {
                if let Ok(text) = unsafe { target.to_string() } {
                    let text = text.trim_end_matches('.').to_ascii_lowercase();
                    if !text.is_empty() {
                        canonical = Some(text);
                    }
                }
            }
        }
        cursor = record.pNext;
    }

    unsafe { DnsFree(Some(records as *const _ as *const _), DnsFreeRecordList) };

    match canonical {
        Some(ref c) if c == host => None,
        other => other,
    }
}

#[cfg(not(windows))]
fn resolve_cname(_host: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ip_literals_are_never_resolved() {
        assert!(is_ip_literal("127.0.0.1"));
        assert!(is_ip_literal("::1"));
        assert!(is_ip_literal("[::1]"));
        assert!(!is_ip_literal("example.com"));
    }

    /// The read path must never block, and a cold cache must answer `None`
    /// rather than waiting on DNS.
    #[test]
    fn a_cold_lookup_returns_none_immediately() {
        let resolver = CnameResolver::new();
        let start = Instant::now();
        assert!(resolver.lookup("cold.invalid").is_none());
        assert!(start.elapsed() < Duration::from_millis(50));
    }

    #[test]
    fn eviction_keeps_the_map_bounded() {
        let mut cache = HashMap::new();
        for i in 0..MAX_ENTRIES {
            cache.insert(
                format!("h{i}.test"),
                Entry {
                    canonical: None,
                    resolved_at: Instant::now(),
                },
            );
        }
        evict_if_full(&mut cache);
        assert!(cache.len() <= MAX_ENTRIES / 2 + 1);
    }
}
