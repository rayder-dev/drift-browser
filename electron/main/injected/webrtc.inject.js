(function () {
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
