//! Keeps a page's WebRTC stack from telling a website what the machine's
//! address on the local network is (`settings.webrtc_ip_protection`).
//!
//! ## The leak
//!
//! A page does not need camera or microphone permission — nor any permission
//! at all — to open an `RTCPeerConnection`. Doing so makes the engine gather
//! *ICE candidates*: every address the browser thinks a peer might reach it
//! on. That list includes `typ host` candidates, which are the machine's own
//! addresses on its LAN (`192.168.x.x`, `10.x.x.x`), and the page is handed
//! them directly. So a site learns the internal topology of the network the
//! user sits on — and, because that address is stable, gains a fingerprinting
//! signal that survives clearing every cookie. This is the leak a VPN does
//! not close: the tunnel hides the *public* address, while the host candidate
//! is enumerated from the local interface and goes out over the page's own
//! signalling.
//!
//! `permissions/native.rs` governs `getUserMedia` — the camera and the
//! microphone — and is a different thing entirely. Nothing there is consulted
//! before a peer connection is created, and nothing there should be: a data
//! channel is a legitimate use of WebRTC that needs no device.
//!
//! ## What is removed, and what deliberately is not
//!
//! Only `typ host` candidates are dropped. `srflx` (the public address as
//! seen by a STUN server) and `relay` (a TURN server's address) still reach
//! the page, so ICE still completes and calls still connect — Meet, Discord,
//! Jitsi keep working. The one real casualty is a direct peer-to-peer link
//! between two machines on the same LAN, which loses its shortest route and
//! has to go out through STUN/TURN like any other. That is the cost, and it
//! is why this is opt-in rather than on by default (see
//! `Settings::webrtc_ip_protection`).
//!
//! Chrome's own default instead replaces the host address with a random
//! `*.local` mDNS name, which hides the address while keeping LAN routing.
//! That trick has to live inside the ICE agent; it cannot be reproduced from
//! page-context JS, which sees candidates only after they are already formed.
//! The mDNS form leaks nothing anyway, and is dropped here along with the
//! rest — it is a `typ host` candidate too.
//!
//! ## Three exits, not one
//!
//! Removing candidates from the `icecandidate` event alone is the mistake
//! that makes a leak-blocker look like it works while the address still walks
//! out the door. The same information leaves by three separate routes, and
//! all three are patched below:
//!
//! 1. **`icecandidate` events** — the trickle-ICE path, both the
//!    `onicecandidate` property and `addEventListener('icecandidate', …)`.
//!    A `RTCIceCandidate` is read-only, so a host candidate is suppressed by
//!    dropping the whole event. The end-of-gathering sentinel (a null
//!    candidate) is always let through — swallowing it hangs any page that
//!    waits for gathering to finish before sending its offer.
//! 2. **SDP** — `createOffer`/`createAnswer` and the `localDescription`
//!    getters embed the same candidates as `a=candidate:` lines, and a page
//!    that skips trickle ICE reads them only from here.
//! 3. **`getStats()`** — reports `local-candidate` entries with an `address`
//!    field, which is the same address a third time.
//!
//! ## Prototype patching, not a replacement constructor
//!
//! The obvious implementation swaps `window.RTCPeerConnection` for a wrapper
//! class. That breaks `instanceof`, `constructor`, and anything comparing
//! against the global — and is trivially detected. Patching methods and
//! accessors on the existing prototype leaves the class identity untouched;
//! `window.webkitRTCPeerConnection` is an alias for the same object, so it is
//! covered by the same patch rather than needing its own.
//!
//! Injected as an `initialization_script` (registered in `commands::tabs`)
//! like `dark_mode.rs` and the ad-block scripts, so it is in place before the
//! page's own scripts run — a page that constructs a peer connection in its
//! first inline `<script>` would otherwise gather candidates before any
//! patch landed. WebView2 runs these in *every* frame, which is what we want
//! here: an iframe has its own `RTCPeerConnection` and can leak on its own.
//! Unlike `dark_mode.rs` there is no per-frame bail-out.
//!
//! The setting can be flipped while tabs are open, so — same as `dark_mode.rs`
//! — the patch is installed unconditionally and gated on a flag that
//! `commands::settings::update_settings` drives through `window.__driftWebrtc`
//! by `eval` (page-context JS on a remote origin cannot receive a Tauri
//! event; see `dark_mode.rs`'s note). Installing conditionally instead would
//! mean a tab that was open when the setting was turned on could never be
//! protected without a reload.
//!
//! ## Picture-in-Picture has to be exempt, without opening a bypass
//!
//! `pip.rs` mirrors a cross-origin `<iframe>`'s video by opening an
//! `RTCPeerConnection` between the two local documents, configured with no
//! ICE servers at all. Every candidate such a connection can produce is
//! `typ host` — that is the entire point, both ends being on this machine —
//! so filtering it is not a degradation but a total failure: PiP for embedded
//! players would simply stop working whenever this setting was on.
//!
//! An `exempt(connection)` function on `window.__driftWebrtc` would fix that
//! and simultaneously destroy the feature, since the page shares that window
//! object and a fingerprinting script would call it before its first
//! `createOffer`. So the function is handed out exactly once, by
//! `claimExempt()`, which nulls itself on the way back. `pip.rs`'s
//! `INSTALL_SCRIPT` is an `initialization_script` registered immediately
//! after this one and claims it in its opening statements — before any of the
//! page's own code has run, and while it is still the only caller that could
//! reach it. Every later call, page scripts included, gets `null`. The
//! ordering in `commands::tabs::create_tab` is therefore load-bearing: this
//! script must be registered ahead of `pip::INSTALL_SCRIPT`.

/// `__INITIAL_ENABLED__` is substituted with `true`/`false` per tab at
/// webview-creation time — a plain string replace rather than `format!`, so
/// the script's own braces don't all need escaping (same as `dark_mode.rs`).
const TEMPLATE: &str = r##"(function () {
  if (window.__driftWebrtc) return;

  var enabled = __INITIAL_ENABLED__;

  // Connections this filter deliberately ignores – see the module comment on
  // Picture-in-Picture. Membership is granted only through `claimExempt`.
  var exempted = new WeakSet();
  var grantExemption = function (connection) {
    if (connection && typeof connection === 'object') exempted.add(connection);
    return connection;
  };

  // Defined before the capability check below, so that Rust's `eval` finds
  // something to call even in a frame with no WebRTC support at all.
  Object.defineProperty(window, '__driftWebrtc', {
    value: Object.freeze({
      setEnabled: function (v) { enabled = !!v; },
      isEnabled: function () { return enabled; },
      // One caller only, and `pip.rs`'s init script is registered to be it.
      // Handing this to a second caller would hand it to the page.
      claimExempt: function () {
        var granted = grantExemption;
        grantExemption = null;
        return granted;
      }
    }),
    writable: false,
    enumerable: false,
    configurable: false
  });

  var PC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  if (!PC || !PC.prototype) return;
  var proto = PC.prototype;

  // Matches the candidate type field. Anchored on the surrounding spaces so
  // it can't fire on a foundation or ufrag that happens to contain "host" –
  // those are arbitrary strings chosen by the sender.
  var HOST_TYPE = /[ ]typ[ ]host([ ]|$)/;

  // RFC1918, loopback, and link-local (169.254/16, which is also the range
  // Windows hands out when DHCP fails). Used only for the `c=` line, where
  // the value is a bare address rather than a candidate we can classify by
  // its `typ`.
  var PRIVATE_V4 = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/;

  function isHostCandidate(text) {
    return typeof text === 'string' && HOST_TYPE.test(text);
  }

  function filterSdp(sdp) {
    if (typeof sdp !== 'string') return sdp;
    if (sdp.indexOf('a=candidate:') === -1 && sdp.indexOf('c=IN IP4 ') === -1 &&
        sdp.indexOf('c=IN IP6 ') === -1) {
      return sdp;
    }
    // Split on '\n' only: SDP lines end CRLF, so each element keeps its
    // trailing '\r' and rejoining restores the original line endings byte
    // for byte. Splitting on /\r\n/ would silently rewrite them, and some
    // signalling servers hash the SDP they are given.
    var lines = sdp.split('\n');
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var cr = line.charCodeAt(line.length - 1) === 13;
      var bare = cr ? line.slice(0, -1) : line;

      if (bare.lastIndexOf('a=candidate:', 0) === 0) {
        // Dropping every candidate line in an m-section is legal – that is
        // exactly what a trickle-ICE offer looks like before gathering.
        if (HOST_TYPE.test(bare)) continue;
      } else if (bare.lastIndexOf('c=IN IP4 ', 0) === 0) {
        // The connection line carries the selected address once gathering
        // has settled, which re-exposes what the candidate filter just
        // removed. 0.0.0.0 is what every offer starts as, so it is a value
        // the far end already has to cope with.
        var addr = bare.slice(9).trim();
        if (PRIVATE_V4.test(addr) || /\.local$/.test(addr)) {
          line = 'c=IN IP4 0.0.0.0' + (cr ? '\r' : '');
        }
      } else if (bare.lastIndexOf('c=IN IP6 ', 0) === 0) {
        // The same line for an IPv6 address, which the IPv4 branch above
        // never saw: a global address of this machine could stay in the SDP
        // after every `typ host` candidate had been removed. `::` is the
        // unspecified address, the IPv6 counterpart of 0.0.0.0.
        var addr6 = bare.slice(9).trim();
        if (addr6 !== '::') {
          line = 'c=IN IP6 ::' + (cr ? '\r' : '');
        }
      }
      out.push(line);
    }
    return out.join('\n');
  }

  // Rebuild as a real RTCSessionDescription where possible: pages do call
  // `pc.localDescription.toJSON()` and hand the result straight to a
  // signalling channel, and a plain object would lose that method.
  function reseal(desc, sdp) {
    try {
      if (window.RTCSessionDescription) {
        return new window.RTCSessionDescription({ type: desc.type, sdp: sdp });
      }
    } catch (e) { /* falls through to the literal below */ }
    return {
      type: desc.type,
      sdp: sdp,
      toJSON: function () { return { type: this.type, sdp: this.sdp }; }
    };
  }

  // The single gate every patch below asks before touching anything.
  function active(connection) {
    return enabled && !exempted.has(connection);
  }

  function filterDescription(connection, desc) {
    if (!active(connection) || !desc || typeof desc.sdp !== 'string') return desc;
    var sdp = filterSdp(desc.sdp);
    return sdp === desc.sdp ? desc : reseal(desc, sdp);
  }

  // --- 1. SDP produced by the connection ---------------------------------

  ['createOffer', 'createAnswer'].forEach(function (name) {
    var original = proto[name];
    if (typeof original !== 'function') return;
    proto[name] = function () {
      var connection = this;
      var result = original.apply(this, arguments);
      // The legacy callback form returns undefined; nothing to filter, and
      // its success callback is fed by the engine rather than by us. Pages
      // still using it are vanishingly rare and it is deprecated everywhere.
      if (!result || typeof result.then !== 'function') return result;
      return result.then(function (desc) {
        return filterDescription(connection, desc);
      });
    };
  });

  ['localDescription', 'currentLocalDescription', 'pendingLocalDescription'].forEach(
    function (name) {
      var descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (!descriptor || typeof descriptor.get !== 'function') return;
      var read = descriptor.get;
      Object.defineProperty(proto, name, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: function () { return filterDescription(this, read.call(this)); }
      });
    }
  );

  // --- 2. Trickled candidates --------------------------------------------

  function shouldDrop(connection, event) {
    if (!active(connection)) return false;
    var candidate = event && event.candidate;
    // Null candidate, or one with an empty string: the end-of-gathering
    // sentinel. Always delivered – a page that waits for it before sending
    // its offer never sends one at all if it is swallowed.
    if (!candidate) return false;
    var text = typeof candidate === 'string' ? candidate : candidate.candidate;
    if (!text) return false;
    return isHostCandidate(text);
  }

  var onDescriptor = Object.getOwnPropertyDescriptor(proto, 'onicecandidate');
  if (onDescriptor && typeof onDescriptor.set === 'function') {
    // Remembers what the page assigned, so reading the property back gives
    // it its own function rather than our wrapper. Keyed on the connection,
    // since the handler is per-instance even though the accessor is shared.
    var assigned = new WeakMap();
    Object.defineProperty(proto, 'onicecandidate', {
      configurable: true,
      enumerable: onDescriptor.enumerable,
      get: function () {
        return assigned.has(this)
          ? assigned.get(this)
          : (onDescriptor.get ? onDescriptor.get.call(this) : null);
      },
      set: function (handler) {
        if (typeof handler !== 'function') {
          assigned.delete(this);
          return onDescriptor.set.call(this, handler);
        }
        assigned.set(this, handler);
        var connection = this;
        onDescriptor.set.call(this, function (event) {
          if (shouldDrop(connection, event)) return undefined;
          return handler.apply(connection, arguments);
        });
      }
    });
  }

  // addEventListener/removeEventListener are inherited from EventTarget;
  // assigning here shadows them on RTCPeerConnection.prototype only, leaving
  // every other kind of event target alone.
  var originalAdd = proto.addEventListener;
  var originalRemove = proto.removeEventListener;
  if (typeof originalAdd === 'function') {
    // Shared so removeEventListener can find the wrapper that was actually
    // registered – without it, a page could never detach its own listener.
    var wrappers = new WeakMap();

    proto.addEventListener = function (type, listener, options) {
      if (type !== 'icecandidate' || !listener) {
        return originalAdd.apply(this, arguments);
      }
      var wrapper = wrappers.get(listener);
      if (!wrapper) {
        wrapper = function (event) {
          // `this` is the connection the event is firing on – the same
          // listener may be attached to several, only some exempt.
          if (shouldDrop(this, event)) return undefined;
          return typeof listener === 'function'
            ? listener.apply(this, arguments)
            : listener.handleEvent.apply(listener, arguments);
        };
        wrappers.set(listener, wrapper);
      }
      return originalAdd.call(this, type, wrapper, options);
    };

    if (typeof originalRemove === 'function') {
      proto.removeEventListener = function (type, listener, options) {
        if (type === 'icecandidate' && listener && wrappers.has(listener)) {
          return originalRemove.call(this, type, wrappers.get(listener), options);
        }
        return originalRemove.apply(this, arguments);
      };
    }
  }

  // --- 3. Statistics ------------------------------------------------------

  var originalGetStats = proto.getStats;
  if (typeof originalGetStats === 'function') {
    proto.getStats = function () {
      var connection = this;
      var result = originalGetStats.apply(this, arguments);
      if (!result || typeof result.then !== 'function') return result;
      return result.then(function (report) {
        if (!active(connection) || !report || typeof report.forEach !== 'function') {
          return report;
        }
        try {
          report.forEach(function (stat) {
            if (!stat || stat.type !== 'local-candidate') return;
            if (stat.candidateType !== 'host') return;
            // `address` is the current field; `ip` is the older name, still
            // present in some builds. Both are plain properties on a
            // dictionary-like object, so this is an ordinary assignment –
            // and this function is deliberately not in strict mode, so a
            // build that freezes them fails silently instead of throwing
            // out of the page's own `await getStats()`.
            if (typeof stat.address === 'string') stat.address = '';
            if (typeof stat.ip === 'string') stat.ip = '';
          });
        } catch (e) { /* a report we can't walk is one we can't leak from */ }
        return report;
      });
    };
  }
})();
"##;

/// The script for one tab, with the setting's current value baked in as its
/// starting state. Read fresh per tab in `commands::tabs::create_tab` so a
/// tab opened after the setting is flipped starts correct rather than
/// depending on the live `eval` push.
pub fn script(initial_enabled: bool) -> String {
    TEMPLATE.replace(
        "__INITIAL_ENABLED__",
        if initial_enabled { "true" } else { "false" },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholder_is_substituted() {
        assert!(script(true).contains("var enabled = true;"));
        assert!(script(false).contains("var enabled = false;"));
        assert!(!script(true).contains("__INITIAL_ENABLED__"));
    }
}
