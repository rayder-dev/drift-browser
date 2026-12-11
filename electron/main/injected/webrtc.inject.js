(function () {
  if (window.__driftWebrtc) return;

  var enabled = __INITIAL_ENABLED__;
  var secret = __CONTROL_TOKEN__;

  Object.defineProperty(window, '__driftWebrtc', {
    value: Object.freeze({
      setEnabled: function (v, token) { if (token === secret) enabled = !!v; },
      isEnabled: function () { return enabled; }
    }),
    writable: false,
    enumerable: false,
    configurable: false
  });

  var PC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  if (!PC || !PC.prototype) return;
  var proto = PC.prototype;

  var HOST_TYPE = /[ ]typ[ ]host([ ]|$)/;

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
    var lines = sdp.split('\n');
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var cr = line.charCodeAt(line.length - 1) === 13;
      var bare = cr ? line.slice(0, -1) : line;

      if (bare.lastIndexOf('a=candidate:', 0) === 0) {
        if (HOST_TYPE.test(bare)) continue;
      } else if (bare.lastIndexOf('c=IN IP4 ', 0) === 0) {
        var addr = bare.slice(9).trim();
        if (PRIVATE_V4.test(addr) || /\.local$/.test(addr)) {
          line = 'c=IN IP4 0.0.0.0' + (cr ? '\r' : '');
        }
      } else if (bare.lastIndexOf('c=IN IP6 ', 0) === 0) {
        var addr6 = bare.slice(9).trim();
        if (addr6 !== '::') {
          line = 'c=IN IP6 ::' + (cr ? '\r' : '');
        }
      }
      out.push(line);
    }
    return out.join('\n');
  }

  function reseal(desc, sdp) {
    try {
      if (window.RTCSessionDescription) {
        return new window.RTCSessionDescription({ type: desc.type, sdp: sdp });
      }
    } catch (e) { }
    return {
      type: desc.type,
      sdp: sdp,
      toJSON: function () { return { type: this.type, sdp: this.sdp }; }
    };
  }

  function active(connection) {
    return enabled;
  }

  function filterDescription(connection, desc) {
    if (!active(connection) || !desc || typeof desc.sdp !== 'string') return desc;
    var sdp = filterSdp(desc.sdp);
    return sdp === desc.sdp ? desc : reseal(desc, sdp);
  }

  ['createOffer', 'createAnswer'].forEach(function (name) {
    var original = proto[name];
    if (typeof original !== 'function') return;
    proto[name] = function () {
      var connection = this;
      var result = original.apply(this, arguments);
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

  function shouldDrop(connection, event) {
    if (!active(connection)) return false;
    var candidate = event && event.candidate;
    if (!candidate) return false;
    var text = typeof candidate === 'string' ? candidate : candidate.candidate;
    if (!text) return false;
    return isHostCandidate(text);
  }

  var onDescriptor = Object.getOwnPropertyDescriptor(proto, 'onicecandidate');
  if (onDescriptor && typeof onDescriptor.set === 'function') {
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

  var originalAdd = proto.addEventListener;
  var originalRemove = proto.removeEventListener;
  if (typeof originalAdd === 'function') {
    var wrappers = new WeakMap();

    proto.addEventListener = function (type, listener, options) {
      if (type !== 'icecandidate' || !listener) {
        return originalAdd.apply(this, arguments);
      }
      var wrapper = wrappers.get(listener);
      if (!wrapper) {
        wrapper = function (event) {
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
            if (typeof stat.address === 'string') stat.address = '';
            if (typeof stat.ip === 'string') stat.ip = '';
          });
        } catch (e) { }
        return report;
      });
    };
  }
})();
