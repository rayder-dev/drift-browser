//! Making this machine harder to recognise by its hardware
//! (`settings.fingerprint_protection`).
//!
//! ## The thing being defended against
//!
//! Cookies can be cleared. What cannot be cleared is that this particular
//! GPU, driver and font stack render a given string to *exactly* these
//! pixels, that this audio pipeline produces exactly these floats, and that
//! this CPU reports exactly this many cores. Hash those together and a site
//! has an identifier that survives clearing everything, works across
//! profiles, and that the person has no way to see or reset. That is what
//! `webrtc.rs` did not cover: it closed an address leak, this closes the
//! hardware one.
//!
//! ## Noise, not lies
//!
//! The naive fix is to return a constant — the same canvas hash for
//! everyone. It fails twice over: a constant is itself perfectly
//! distinctive (a hash matching no real hardware says "this is a browser
//! with anti-fingerprinting on", which is a smaller anonymity set than the
//! GPU was), and it breaks the legitimate uses of these APIs outright.
//!
//! So the values are *perturbed* rather than replaced: a handful of pixels
//! move by one unit in a channel, audio samples shift by a fraction of an
//! inaudible amount. The image still looks identical, the sound is still the
//! sound, and the hash no longer matches this machine's true one.
//!
//! ## The seed has to be stable within a page and not beyond it
//!
//! Both halves matter, and getting either wrong defeats the feature:
//!
//! * **Stable within the document.** A site that reads the same canvas twice
//!   and gets two answers has detected the countermeasure, and can also
//!   average the noise away over enough samples. One seed per document,
//!   drawn once, means every read agrees with every other.
//! * **Different across documents.** A seed that persisted would be a stable
//!   identifier in its own right — the very thing being prevented, just
//!   moved. A fresh seed per document load means today's hash tells a site
//!   nothing about tomorrow's.
//!
//! ## What is deliberately not touched
//!
//! * **Screen dimensions and font metrics.** Both are strong fingerprinting
//!   signals and both are load-bearing for layout: rounding the screen size
//!   breaks responsive pages, and perturbing text measurement breaks every
//!   site that sizes an element to its content. The damage is immediate and
//!   visible, the benefit partial, so they are left alone.
//! * **The user-agent.** `user_agent.rs` already owns that string, and
//!   changing it further makes this browser *more* distinctive, not less —
//!   see the note there about why the `Chrome/` token stays.
//!
//! Injected as an `initialization_script` and gated on a live flag driven by
//! `eval`, the same shape as `dark_mode.rs` and `webrtc.rs` — and for the
//! same reason: the patch must be in place before the page's first inline
//! script, and the setting can be flipped while tabs are open.

/// `__INITIAL_ENABLED__` is substituted per tab at webview-creation time —
/// a plain string replace, so the script's braces need no escaping.
const TEMPLATE: &str = r##"(function () {
  if (window.__driftFingerprint) return;

  var enabled = __INITIAL_ENABLED__;

  Object.defineProperty(window, '__driftFingerprint', {
    value: Object.freeze({
      setEnabled: function (v) { enabled = !!v; },
      isEnabled: function () { return enabled; }
    }),
    writable: false,
    enumerable: false,
    configurable: false
  });

  // One seed for this document, drawn once. See the module note: stable
  // within the page (or the countermeasure is detectable and averageable),
  // gone with it (or the seed is itself the identifier).
  var seed = (function () {
    try {
      var buffer = new Uint32Array(2);
      window.crypto.getRandomValues(buffer);
      return (buffer[0] ^ (buffer[1] << 1)) >>> 0;
    } catch (e) {
      return (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0;
    }
  })();

  // xorshift32: no cryptographic claim, just a cheap deterministic sequence
  // from the seed, so the same document always perturbs the same way.
  function makeRandom(state) {
    var s = state >>> 0 || 1;
    return function () {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;  s >>>= 0;
      return s / 4294967296;
    };
  }

  // ---- Canvas ------------------------------------------------------------

  var HTMLCanvas = window.HTMLCanvasElement;
  var Context2D = window.CanvasRenderingContext2D;

  if (HTMLCanvas && Context2D) {
    // Kept before anything is wrapped: the perturbing copy below reads
    // pixels itself, and going through the wrapper would noise them twice.
    var rawGetImageData = Context2D.prototype.getImageData;
    var rawToDataURL = HTMLCanvas.prototype.toDataURL;
    var rawToBlob = HTMLCanvas.prototype.toBlob;
    var rawGetContext = HTMLCanvas.prototype.getContext;

    // A canvas this large is a real graphics workload – a map, a photo
    // editor, a game – not one of the small offscreen probes fingerprinting
    // scripts render text into. Walking millions of pixels on every read
    // would cost far more than the protection is worth there.
    var MAX_PIXELS = 4000000;

    // Enough that a hash cannot match the true one, few enough that the
    // image is untouched to the eye and to anything measuring it.
    var TWEAKED_PIXELS = 8;

    function perturb(data, width, height) {
      var random = makeRandom(seed ^ (width * 31 + height));
      var pixels = width * height;
      if (pixels === 0) return;
      // Each spot at most once: drawn twice, the same channel would move by 2,
      // not the 1 that is promised (and that nothing can see). The attempt
      // limit is for canvases with fewer than TWEAKED_PIXELS spots to tweak.
      var used = {};
      for (var i = 0, attempts = 0; i < TWEAKED_PIXELS && attempts < TWEAKED_PIXELS * 8; attempts++) {
        var pixel = Math.floor(random() * pixels);
        var channel = Math.floor(random() * 3); // never index 3: see below
        var offset = pixel * 4 + channel;
        if (used[offset]) continue;
        used[offset] = true;
        i++;
        var value = data[offset];
        // ±1 in one colour channel. Alpha is deliberately never touched –
        // a pixel whose transparency shifts can become visible, and code
        // that tests `alpha === 255` for opacity would start failing.
        data[offset] = value === 0 ? 1 : value - 1;
      }
    }

    /** A perturbed copy, leaving the original canvas exactly as it was –
     * the page may well go on drawing to it and showing it. */
    function perturbedCopy(canvas) {
      var width = canvas.width;
      var height = canvas.height;
      if (!width || !height || width * height > MAX_PIXELS) return null;

      // `window.document`, not a bare `document`: this script runs in every
      // frame, and the document it must build the scratch canvas in is the
      // one belonging to the frame whose canvas is being read.
      var copy = window.document.createElement('canvas');
      copy.width = width;
      copy.height = height;
      var context = rawGetContext.call(copy, '2d', { willReadFrequently: true });
      if (!context) return null;
      // Throws for a canvas holding cross-origin pixels – which is also a
      // canvas the page was never going to be able to read, so there is
      // nothing to protect and the caller falls back to the real call.
      context.drawImage(canvas, 0, 0);
      var image = rawGetImageData.call(context, 0, 0, width, height);
      perturb(image.data, width, height);
      context.putImageData(image, 0, 0);
      return copy;
    }

    HTMLCanvas.prototype.toDataURL = function () {
      if (enabled) {
        try {
          var copy = perturbedCopy(this);
          if (copy) return rawToDataURL.apply(copy, arguments);
        } catch (e) { /* tainted or unsupported – fall through */ }
      }
      return rawToDataURL.apply(this, arguments);
    };

    if (rawToBlob) {
      HTMLCanvas.prototype.toBlob = function () {
        if (enabled) {
          try {
            var copy = perturbedCopy(this);
            if (copy) return rawToBlob.apply(copy, arguments);
          } catch (e) { /* as above */ }
        }
        return rawToBlob.apply(this, arguments);
      };
    }

    Context2D.prototype.getImageData = function () {
      var image = rawGetImageData.apply(this, arguments);
      if (!enabled || !image || !image.data) return image;
      try {
        if (image.width * image.height <= MAX_PIXELS) {
          perturb(image.data, image.width, image.height);
        }
      } catch (e) { /* an image we can't walk is one we can't protect */ }
      return image;
    };
  }

  // ---- WebGL -------------------------------------------------------------

  // The two parameters WEBGL_debug_renderer_info exposes: the GPU's real
  // vendor and model, in plain text. Nothing on the open web needs them and
  // they are among the most distinctive values a machine has.
  var UNMASKED_VENDOR = 37445;
  var UNMASKED_RENDERER = 37446;

  [window.WebGLRenderingContext, window.WebGL2RenderingContext].forEach(function (Ctor) {
    if (!Ctor || !Ctor.prototype || !Ctor.prototype.getParameter) return;
    var rawGetParameter = Ctor.prototype.getParameter;
    Ctor.prototype.getParameter = function (parameter) {
      if (enabled) {
        // Deliberately plausible and common rather than blank: an empty
        // string is as distinctive as the truth, and code that branches on
        // the vendor string should land on an ordinary path.
        if (parameter === UNMASKED_VENDOR) return 'Google Inc.';
        if (parameter === UNMASKED_RENDERER) return 'ANGLE (Google, Vulkan 1.3.0)';
      }
      return rawGetParameter.apply(this, arguments);
    };
  });

  // `readPixels` is the other way to take a WebGL drawing out as bytes, and
  // hashing those is as good as hashing the canvas: the same few pixels move
  // by one in a colour channel, and only for the one layout scripts use
  // (RGBA, unsigned bytes, into a typed array).
  [window.WebGLRenderingContext, window.WebGL2RenderingContext].forEach(function (Ctor) {
    if (!Ctor || !Ctor.prototype || !Ctor.prototype.readPixels) return;
    var rawReadPixels = Ctor.prototype.readPixels;
    Ctor.prototype.readPixels = function (x, y, width, height, format, type, pixels) {
      var result = rawReadPixels.apply(this, arguments);
      if (enabled && pixels instanceof Uint8Array && format === 6408 && type === 5121 && pixels.length >= 4) {
        try {
          var random = makeRandom(seed ^ (width * 31 + height));
          var spots = pixels.length >> 2;
          for (var i = 0; i < 8; i++) {
            var offset = Math.floor(random() * spots) * 4 + Math.floor(random() * 3);
            pixels[offset] = pixels[offset] === 0 ? 1 : pixels[offset] - 1;
          }
        } catch (e) { /* a buffer we can't write is one we can't protect */ }
      }
      return result;
    };
  });

  // ---- Audio -------------------------------------------------------------

  // The audio stack's floating-point output differs by machine in the last
  // few bits, which is enough to hash. The perturbation is far below
  // anything audible, and below the precision any real processing depends
  // on.
  var AUDIO_NOISE = 1e-7;

  if (window.AudioBuffer && window.AudioBuffer.prototype.getChannelData) {
    var rawGetChannelData = window.AudioBuffer.prototype.getChannelData;
    // Perturbing the same buffer twice would compound, and the page may
    // legitimately read one channel many times.
    var alreadyNoised = new WeakSet();
    window.AudioBuffer.prototype.getChannelData = function () {
      var data = rawGetChannelData.apply(this, arguments);
      if (!enabled || !data || alreadyNoised.has(data)) return data;
      try {
        var random = makeRandom(seed ^ data.length);
        for (var i = 0; i < data.length; i += 100) {
          data[i] = data[i] + (random() - 0.5) * AUDIO_NOISE;
        }
        alreadyNoised.add(data);
      } catch (e) { /* a buffer we can't write is one we can't protect */ }
      return data;
    };
  }

  // Reading a channel by copying it out, and the time-domain view of an
  // analyser, are the same samples as `getChannelData` and the frequency
  // data: hashed just as easily, so they get the same far-below-audible noise.
  function noiseAudio(array) {
    if (!enabled || !array || !array.length) return;
    try {
      var random = makeRandom(seed ^ array.length);
      for (var i = 0; i < array.length; i += 100) {
        array[i] = array[i] + (random() - 0.5) * AUDIO_NOISE;
      }
    } catch (e) { /* a buffer we can't write is one we can't protect */ }
  }

  if (window.AudioBuffer && window.AudioBuffer.prototype.copyFromChannel) {
    var rawCopyFromChannel = window.AudioBuffer.prototype.copyFromChannel;
    window.AudioBuffer.prototype.copyFromChannel = function (destination) {
      var result = rawCopyFromChannel.apply(this, arguments);
      noiseAudio(destination);
      return result;
    };
  }

  if (window.AnalyserNode && window.AnalyserNode.prototype.getFloatTimeDomainData) {
    var rawTimeDomain = window.AnalyserNode.prototype.getFloatTimeDomainData;
    window.AnalyserNode.prototype.getFloatTimeDomainData = function (array) {
      var result = rawTimeDomain.apply(this, arguments);
      noiseAudio(array);
      return result;
    };
  }

  if (window.AnalyserNode && window.AnalyserNode.prototype.getFloatFrequencyData) {
    var rawFrequency = window.AnalyserNode.prototype.getFloatFrequencyData;
    window.AnalyserNode.prototype.getFloatFrequencyData = function (array) {
      rawFrequency.apply(this, arguments);
      if (!enabled || !array) return undefined;
      try {
        var random = makeRandom(seed ^ array.length);
        for (var i = 0; i < array.length; i++) {
          array[i] = array[i] + (random() - 0.5) * AUDIO_NOISE;
        }
      } catch (e) { /* as above */ }
      return undefined;
    };
  }

  // ---- Machine shape -----------------------------------------------------

  // Core count and RAM are coarse, stable, and combine with everything above
  // to narrow a machine down fast. Reported as the commonest values rather
  // than the truth: an unusual number of cores is exactly what makes a
  // machine identifiable, and nothing on the web breaks by being told a
  // number in the ordinary range.
  var Nav = window.Navigator;
  if (Nav && Nav.prototype) {
    [
      ['hardwareConcurrency', 8],
      ['deviceMemory', 8]
    ].forEach(function (pair) {
      var name = pair[0];
      var value = pair[1];
      var descriptor = Object.getOwnPropertyDescriptor(Nav.prototype, name);
      if (!descriptor || typeof descriptor.get !== 'function') return;
      var read = descriptor.get;
      Object.defineProperty(Nav.prototype, name, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: function () { return enabled ? value : read.call(this); }
      });
    });
  }
})();
"##;

/// The script for one tab, with the setting's current value baked in as its
/// starting state — read fresh per tab in `commands::tabs::create_tab`.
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
