use parking_lot::Mutex;
use std::collections::HashMap;

use std::time::Duration;

use tokio::sync::oneshot;

/// Message relay between a tab's content script (untrusted, no direct IPC
/// access beyond `plugin_bridge_send` — see the `plugin-tab` capability)
/// and its plugin's background webview (`plugin-bg-<id>`, the only context
/// with the full `plugin_*` command surface). A content script's
/// `driftPlugin.runtime.sendMessage` resolves once the matching
/// `plugin_bridge_reply` call arrives from that background webview, or
/// after `REPLY_TIMEOUT` elapses.
#[derive(Default)]
pub struct PendingRequests {
    /// Keyed by request id; the value carries the plugin the request was
    /// routed to, so a reply can be checked against it rather than accepted
    /// from whichever background webview answers first.
    senders: Mutex<HashMap<String, Pending>>,
}

struct Pending {
    plugin_id: String,
    sender: oneshot::Sender<serde_json::Value>,
}

pub const REPLY_TIMEOUT: Duration = Duration::from_secs(10);

impl PendingRequests {
    /// A request id no other plugin can guess.
    ///
    /// This used to be a process-wide counter (`req-0`, `req-1`, …), which
    /// made the id a shared, predictable namespace: any *other* enabled
    /// plugin could call `plugin_bridge_reply` with the next id and answer a
    /// message it was never sent. `resolve` removes the waiter, so the real
    /// background's reply then arrived to no one and was dropped as a
    /// duplicate — the victim plugin's content script acted on
    /// attacker-supplied data inside a page it was trusted in, and nothing
    /// anywhere logged an error. 128 random bits removes the guessing half;
    /// the owner check in `resolve` removes the rest.
    pub fn new_request_id(&self) -> String {
        let mut raw = [0u8; 16];
        getrandom::getrandom(&mut raw).expect("system randomness unavailable");
        raw.iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn register(
        &self,
        request_id: String,
        plugin_id: String,
    ) -> oneshot::Receiver<serde_json::Value> {
        let (tx, rx) = oneshot::channel();
        self.senders.lock().insert(
            request_id,
            Pending {
                plugin_id,
                sender: tx,
            },
        );
        rx
    }

    /// Returns `true` if a waiter was actually found (i.e. the reply wasn't
    /// late/duplicate/for an unknown request id) *and* it belonged to the
    /// plugin now answering.
    ///
    /// `caller_plugin_id` is derived by the command from the calling
    /// webview's own label, so it cannot be spoofed. A mismatch leaves the
    /// waiter in place — the plugin the request actually went to can still
    /// answer it — and reports `false` so the caller can log the attempt.
    pub fn resolve(
        &self,
        caller_plugin_id: &str,
        request_id: &str,
        value: serde_json::Value,
    ) -> bool {
        let mut senders = self.senders.lock();
        match senders.get(request_id) {
            Some(pending) if pending.plugin_id == caller_plugin_id => {
                let pending = senders.remove(request_id).expect("just matched");
                pending.sender.send(value).is_ok()
            }
            _ => false,
        }
    }

    /// Drops a request that will never be answered.
    ///
    /// `resolve` was previously the only thing that removed from `senders`,
    /// so any request that hit `REPLY_TIMEOUT` — a plugin background that is
    /// wedged, crashed, or got disabled while a content script's message was
    /// in flight — left its entry (and the oneshot sender it holds) in the
    /// map permanently. A plugin in that state leaks one entry per message
    /// sent, for the lifetime of the process.
    pub fn cancel(&self, request_id: &str) {
        self.senders.lock().remove(request_id);
    }
}

/// Proof that a `plugin_bridge_send` call came from the document Rust
/// actually injected a content script into.
///
/// # Why the webview label is not enough
///
/// `capabilities/page-bridge.json` grants `plugin_bridge_send` to
/// `webviews: ["tab-*"]` for every `http(s)` origin, and the command checks
/// the caller's webview label plus the tab's URL against the plugin's
/// `matches` patterns. On Windows that combination has a gap, and it is not
/// this app's to close directly: wry injects initialization scripts —
/// including Tauri's IPC bootstrap and its invoke key — into *every frame*,
/// discarding the main-frame-only flag Tauri sets, because WebView2's
/// `AddScriptToExecuteOnDocumentCreated` has no per-frame filter. Tauri's
/// own docs state it: "Windows: scripts are always added to subframes."
///
/// So a cross-origin iframe — an ad slot, an embedded widget, anything a
/// page chooses to frame — can call `invoke` too. wry attributes the message
/// to the *frame's* URL, which satisfies the capability's `https://*/*`
/// remote grant, while the command's own check reads the *top-level* tab URL
/// out of `BrowserState`. The two disagree, and the iframe wins: it passes a
/// pattern check performed against a URL that is not its own, and speaks to
/// the plugin as though it were the trusted content script.
///
/// # What closes it
///
/// `webview.eval()` is `ICoreWebView2::ExecuteScript`, which runs in the top
/// frame only. So the content-script wrapper — and the nonce baked into its
/// closure — reaches exactly the document that legitimately hosts the
/// script, and no subframe. Requiring the nonce back on every call turns
/// "some frame in this tab" into "the frame we injected into".
///
/// The nonce is per tab *and* per navigation: reissued each time a script is
/// injected, so it never outlives the document it was minted for.
#[derive(Default)]
pub struct ContentScriptNonces {
    by_tab: Mutex<HashMap<String, String>>,
}

impl ContentScriptNonces {
    /// Mints and stores a fresh nonce for `tab_id`, replacing any previous
    /// one. Called once per navigation, before the first content script for
    /// that document is injected.
    pub fn issue(&self, tab_id: &str) -> String {
        let mut raw = [0u8; 16];
        getrandom::getrandom(&mut raw).expect("system randomness unavailable");
        let nonce: String = raw.iter().map(|b| format!("{b:02x}")).collect();
        self.by_tab.lock().insert(tab_id.to_string(), nonce.clone());
        nonce
    }

    /// Constant-time comparison against the nonce currently held for
    /// `tab_id`. Constant-time because a plain `==` on a secret compared
    /// per-call is exactly the shape a timing oracle needs, and a subframe
    /// can call this as fast as it likes.
    pub fn verify(&self, tab_id: &str, candidate: &str) -> bool {
        let held = self.by_tab.lock();
        let Some(expected) = held.get(tab_id) else {
            return false;
        };
        if expected.len() != candidate.len() {
            return false;
        }
        let mut diff = 0u8;
        for (x, y) in expected.bytes().zip(candidate.bytes()) {
            diff |= x ^ y;
        }
        diff == 0
    }

    /// Forgets a closed tab's nonce.
    pub fn clear(&self, tab_id: &str) {
        self.by_tab.lock().remove(tab_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The cross-plugin hole this ownership check exists to close: request
    /// ids used to be a shared counter and any background webview could
    /// answer any of them.
    #[test]
    fn only_the_plugin_a_request_went_to_may_answer_it() {
        let pending = PendingRequests::default();
        let id = pending.new_request_id();
        let _rx = pending.register(id.clone(), "notes".into());

        assert!(!pending.resolve("evil", &id, serde_json::json!("hijacked")));
        assert!(pending.resolve("notes", &id, serde_json::json!("ok")));
        assert!(!pending.resolve("notes", &id, serde_json::json!("again")));
    }

    /// Sequential ids were half the problem — knowing one told you the next.
    #[test]
    fn request_ids_are_unpredictable_and_distinct() {
        let pending = PendingRequests::default();
        let ids: Vec<String> = (0..64).map(|_| pending.new_request_id()).collect();

        for id in &ids {
            assert_eq!(id.len(), 32, "expected 128 bits of hex, got {id}");
            assert!(id.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(!id.starts_with("req-"));
        }
        let unique: std::collections::HashSet<&String> = ids.iter().collect();
        assert_eq!(unique.len(), ids.len(), "ids repeated");
    }

    /// The nonce is what separates the document Rust injected into from
    /// every other frame in the same tab — see the type's doc comment.
    #[test]
    fn a_nonce_only_verifies_for_its_own_tab() {
        let nonces = ContentScriptNonces::default();
        let issued = nonces.issue("7");

        assert!(nonces.verify("7", &issued));
        assert!(!nonces.verify("8", &issued));
        assert!(!nonces.verify("7", "0123456789abcdef0123456789abcdef"));
        assert!(!nonces.verify("7", ""));
        assert!(!nonces.verify("9", &issued));
    }

    /// Reissued per navigation, so it cannot outlive the document it
    /// authenticated.
    #[test]
    fn a_new_navigation_retires_the_previous_nonce() {
        let nonces = ContentScriptNonces::default();
        let first = nonces.issue("3");
        let second = nonces.issue("3");

        assert_ne!(first, second);
        assert!(!nonces.verify("3", &first));
        assert!(nonces.verify("3", &second));

        nonces.clear("3");
        assert!(!nonces.verify("3", &second));
    }
}
