//! Deciding how hard a background tab should be throttled.
//!
//! Kept free of Tauri and of WebView2 so the rules can be exercised
//! directly: everything here is a pure function of a tab's measurements,
//! its current level, and the user's rules. The sweep in
//! `commands::throttle` supplies the measurements and applies the answer.

use serde::{Deserialize, Serialize};

/// How much a tab is allowed to use while it sits in the background.
///
/// A budget rather than a hard cap, because neither number can actually be
/// enforced on a renderer process — Chromium hands out no such quota. What
/// crossing one does is start slowing the page's own timers down, which is
/// the only lever a browser has over a script that will not stop on its own.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Budget {
    pub cpu_percent: u32,
    pub memory_mb: u32,
}

/// What the user wants done with one site's background tabs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BudgetPolicy {
    /// Throttle once the tab is over its budget, and only then.
    #[default]
    Auto,
    /// Never throttle this site, whatever it costs — for the page you want
    /// running in the background precisely because it is doing something.
    Never,
    /// Throttle as soon as the tab goes to the background, without waiting
    /// for it to cross anything. The setting for a site you already know
    /// spins in the background for no reason you benefit from.
    Always,
}

/// One user-written rule: a host, and what to do with its background tabs.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetRule {
    /// Matched against the tab's host, exactly and for every subdomain —
    /// the same reading of "this site" the adblock allowlist uses.
    pub host: String,
    pub policy: BudgetPolicy,
    /// Per-site replacements for the global budget. `None` means "use the
    /// global figure", which is not the same as a large number: raising the
    /// global budget should still move a site that never asked for its own.
    pub cpu_percent: Option<u32>,
    pub memory_mb: Option<u32>,
    /// Whether this site may be throttled while it is actually making
    /// sound. Off by default and for every site without a rule: a tab
    /// playing music in the background is doing the thing it was left open
    /// to do, and a throttled player stutters and stalls. Turning it on is
    /// how you say that a particular site's audio is not worth what it
    /// costs.
    pub throttle_with_audio: bool,
}

impl BudgetRule {
    pub fn matches_host(&self, page_host: &str) -> bool {
        let rule = crate::url_policy::normalize_host(&self.host);
        let page = crate::url_policy::normalize_host(page_host);
        if rule.is_empty() || page.is_empty() {
            return false;
        }
        page == rule || page.ends_with(&format!(".{rule}"))
    }
}

/// The most specific rule for `host`, or `None` if no rule mentions it.
///
/// Longest host wins, so a rule for `music.youtube.com` beats one for
/// `youtube.com` instead of depending on which was typed first.
pub fn rule_for<'a>(rules: &'a [BudgetRule], host: &str) -> Option<&'a BudgetRule> {
    rules
        .iter()
        .filter(|rule| rule.matches_host(host))
        .max_by_key(|rule| crate::url_policy::normalize_host(&rule.host).len())
}

/// What the sweep knows about one tab at the moment it decides.
#[derive(Clone, Debug)]
pub struct TabSample {
    pub host: String,
    /// `None` while the figure is unknown — a renderer's first-ever CPU
    /// reading has no earlier one to be a rate against (see
    /// `memory::TabMemory::cpu_percent`), and an unknown is not evidence of
    /// overuse.
    pub cpu_percent: Option<f32>,
    pub memory_bytes: Option<u64>,
    /// True while the tab is making an audible sound right now.
    pub audible: bool,
    /// Set for tabs the user has asked to be left alone — pinned, or with
    /// suspension turned off for that tab specifically. Both already mean
    /// "this tab matters more than the others" everywhere else in the app,
    /// so they mean it here too.
    pub protected: bool,
    /// Several tabs in one renderer share its working set, so the figure is
    /// the group's rather than this tab's — see `memory::TabMemory::shared`.
    pub shared_process: bool,
}

/// Highest level `set_level` understands. Above this the page has no timers
/// left to slow down and the only remaining step is suspension, which is a
/// different sweep's job.
pub const MAX_LEVEL: u8 = 2;

/// The level a tab should be at now, given where it is already.
///
/// Movement is one step at a time in both directions. Up, because the
/// gentler level is often enough and jumping straight to the hardest one
/// breaks pages that would have behaved; down, because a page that has just
/// gone quiet under throttling is partly quiet *because* of it, and dropping
/// the brake all at once invites it straight back over the line — which is
/// how a tab ends up flickering between throttled and not every sweep.
pub fn next_level(current: u8, sample: &TabSample, global: Budget, rules: &[BudgetRule]) -> u8 {
    let rule = rule_for(rules, &sample.host);
    let policy = rule.map(|r| r.policy).unwrap_or_default();

    if policy == BudgetPolicy::Never || sample.protected {
        return 0;
    }
    if sample.audible && !rule.map(|r| r.throttle_with_audio).unwrap_or(false) {
        return 0;
    }

    let over = match policy {
        BudgetPolicy::Always => true,
        _ => over_budget(sample, global, rule),
    };

    if over {
        (current + 1).min(MAX_LEVEL)
    } else {
        current.saturating_sub(1)
    }
}

/// Whether either half of the budget is exceeded.
///
/// Memory from a shared renderer is not held against the tab: the figure
/// belongs to every tab in that process, and throttling one of them for a
/// total its neighbours also caused would hit whichever tab happened to be
/// checked first. CPU is left in — a process pegging a core is worth slowing
/// down regardless of which of its tabs is responsible, and tabs that share
/// a renderer are usually the same site anyway.
fn over_budget(sample: &TabSample, global: Budget, rule: Option<&BudgetRule>) -> bool {
    let cpu_limit = rule
        .and_then(|r| r.cpu_percent)
        .unwrap_or(global.cpu_percent);
    let memory_limit = rule.and_then(|r| r.memory_mb).unwrap_or(global.memory_mb);

    if sample.cpu_percent.is_some_and(|cpu| cpu > cpu_limit as f32) {
        return true;
    }
    if sample.shared_process {
        return false;
    }
    sample
        .memory_bytes
        .is_some_and(|bytes| bytes > memory_limit as u64 * 1024 * 1024)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GLOBAL: Budget = Budget {
        cpu_percent: 25,
        memory_mb: 700,
    };

    fn sample(host: &str) -> TabSample {
        TabSample {
            host: host.to_string(),
            cpu_percent: Some(5.0),
            memory_bytes: Some(100 * 1024 * 1024),
            audible: false,
            protected: false,
            shared_process: false,
        }
    }

    fn rule(host: &str, policy: BudgetPolicy) -> BudgetRule {
        BudgetRule {
            host: host.to_string(),
            policy,
            ..Default::default()
        }
    }

    #[test]
    fn a_tab_inside_its_budget_is_left_alone() {
        assert_eq!(next_level(0, &sample("example.com"), GLOBAL, &[]), 0);
    }

    #[test]
    fn crossing_either_half_of_the_budget_throttles() {
        let mut hot = sample("example.com");
        hot.cpu_percent = Some(60.0);
        assert_eq!(next_level(0, &hot, GLOBAL, &[]), 1);

        let mut fat = sample("example.com");
        fat.memory_bytes = Some(900 * 1024 * 1024);
        assert_eq!(next_level(0, &fat, GLOBAL, &[]), 1);
    }

    /// One step per sweep, and never past the hardest level there is.
    #[test]
    fn throttling_tightens_gradually_and_stops_at_the_top() {
        let mut hot = sample("example.com");
        hot.cpu_percent = Some(90.0);
        assert_eq!(next_level(1, &hot, GLOBAL, &[]), 2);
        assert_eq!(next_level(MAX_LEVEL, &hot, GLOBAL, &[]), MAX_LEVEL);
    }

    /// Coming back down is equally gradual, so a page that goes quiet only
    /// because it is throttled cannot bounce straight back over the line.
    #[test]
    fn a_tab_that_settles_is_released_one_step_at_a_time() {
        assert_eq!(next_level(2, &sample("example.com"), GLOBAL, &[]), 1);
        assert_eq!(next_level(1, &sample("example.com"), GLOBAL, &[]), 0);
        assert_eq!(next_level(0, &sample("example.com"), GLOBAL, &[]), 0);
    }

    /// The case the whole feature is shaped around: background music keeps
    /// playing however expensive the page behind it is.
    #[test]
    fn an_audible_tab_is_never_throttled_by_default() {
        let mut playing = sample("www.youtube.com");
        playing.cpu_percent = Some(80.0);
        playing.audible = true;
        assert_eq!(next_level(2, &playing, GLOBAL, &[]), 0);
    }

    /// …unless the user says that this particular site's audio is not worth
    /// it, which is the only thing that turns the exemption off.
    #[test]
    fn a_site_can_opt_out_of_the_audio_exemption() {
        let mut playing = sample("noisy.example");
        playing.cpu_percent = Some(80.0);
        playing.audible = true;
        let rules = vec![BudgetRule {
            host: "noisy.example".into(),
            throttle_with_audio: true,
            ..Default::default()
        }];
        assert_eq!(next_level(0, &playing, GLOBAL, &rules), 1);
    }

    /// "Always" is for the site you already know is a background hog: no
    /// measurement has to come in first, and none can call it off.
    #[test]
    fn an_always_rule_throttles_a_quiet_tab() {
        let mut idle = sample("hog.example");
        idle.cpu_percent = None;
        idle.memory_bytes = None;
        let rules = vec![rule("hog.example", BudgetPolicy::Always)];
        assert_eq!(next_level(0, &idle, GLOBAL, &rules), 1);
    }

    #[test]
    fn a_never_rule_outranks_any_measurement() {
        let mut hot = sample("docs.important.example");
        hot.cpu_percent = Some(99.0);
        let rules = vec![rule("important.example", BudgetPolicy::Never)];
        assert_eq!(next_level(2, &hot, GLOBAL, &rules), 0);
    }

    /// Pinned tabs and per-tab suspension opt-outs already mean "leave this
    /// one alone" elsewhere in the app.
    #[test]
    fn a_protected_tab_is_left_alone() {
        let mut hot = sample("example.com");
        hot.cpu_percent = Some(99.0);
        hot.protected = true;
        assert_eq!(next_level(0, &hot, GLOBAL, &[]), 0);
    }

    #[test]
    fn a_rule_covers_subdomains_but_not_lookalikes() {
        let rules = vec![rule("example.com", BudgetPolicy::Never)];
        assert!(rule_for(&rules, "docs.example.com").is_some());
        assert!(rule_for(&rules, "notexample.com").is_none());
    }

    /// Two rules can both match; the one naming more of the host wins, so
    /// an exception for one section of a site is possible at all.
    #[test]
    fn the_more_specific_rule_wins() {
        let rules = vec![
            rule("youtube.com", BudgetPolicy::Always),
            rule("music.youtube.com", BudgetPolicy::Never),
        ];
        assert_eq!(
            rule_for(&rules, "music.youtube.com").map(|r| r.policy),
            Some(BudgetPolicy::Never)
        );
        assert_eq!(
            rule_for(&rules, "www.youtube.com").map(|r| r.policy),
            Some(BudgetPolicy::Always)
        );
    }

    /// A per-site budget replaces the global one in both directions — a
    /// site can be given more room as well as less.
    #[test]
    fn a_site_budget_replaces_the_global_one() {
        let mut hot = sample("build.example");
        hot.cpu_percent = Some(40.0);
        let generous = vec![BudgetRule {
            host: "build.example".into(),
            cpu_percent: Some(80),
            ..Default::default()
        }];
        assert_eq!(next_level(0, &hot, GLOBAL, &generous), 0);

        let strict = vec![BudgetRule {
            host: "build.example".into(),
            cpu_percent: Some(10),
            ..Default::default()
        }];
        assert_eq!(next_level(0, &hot, GLOBAL, &strict), 1);
    }

    /// A renderer shared by several tabs reports one working set for all of
    /// them, so that figure says nothing about any one tab's appetite.
    #[test]
    fn shared_memory_is_not_held_against_a_tab() {
        let mut shared = sample("example.com");
        shared.memory_bytes = Some(2 * 1024 * 1024 * 1024);
        shared.shared_process = true;
        assert_eq!(next_level(0, &shared, GLOBAL, &[]), 0);

        shared.cpu_percent = Some(70.0);
        assert_eq!(next_level(0, &shared, GLOBAL, &[]), 1);
    }

    /// An unknown is not evidence of overuse — a renderer's first CPU
    /// reading is always `None`.
    #[test]
    fn a_missing_measurement_does_not_throttle() {
        let mut unknown = sample("example.com");
        unknown.cpu_percent = None;
        unknown.memory_bytes = None;
        assert_eq!(next_level(0, &unknown, GLOBAL, &[]), 0);
    }
}
