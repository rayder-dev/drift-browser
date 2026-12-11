(function () {
  if (window.__driftFingerprint) return;

  var enabled = __INITIAL_ENABLED__;
  var secret = __CONTROL_TOKEN__;

  Object.defineProperty(window, '__driftFingerprint', {
    value: Object.freeze({
      setEnabled: function (v, token) { if (token === secret) enabled = !!v; },
      isEnabled: function () { return enabled; }
    }),
    writable: false,
    enumerable: false,
    configurable: false
  });

  var seed = (function () {
    try {
      var buffer = new Uint32Array(2);
      window.crypto.getRandomValues(buffer);
      return (buffer[0] ^ (buffer[1] << 1)) >>> 0;
    } catch (e) {
      return (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0;
    }
  })();

  function makeRandom(state) {
    var s = state >>> 0 || 1;
    return function () {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;  s >>>= 0;
      return s / 4294967296;
    };
  }

  var HTMLCanvas = window.HTMLCanvasElement;
  var Context2D = window.CanvasRenderingContext2D;

  if (HTMLCanvas && Context2D) {
    var rawGetImageData = Context2D.prototype.getImageData;
    var rawToDataURL = HTMLCanvas.prototype.toDataURL;
    var rawToBlob = HTMLCanvas.prototype.toBlob;
    var rawGetContext = HTMLCanvas.prototype.getContext;

    var MAX_PIXELS = 4000000;

    var TWEAKED_PIXELS = 8;

    function perturb(data, width, height) {
      var random = makeRandom(seed ^ (width * 31 + height));
      var pixels = width * height;
      if (pixels === 0) return;
      var used = {};
      for (var i = 0, attempts = 0; i < TWEAKED_PIXELS && attempts < TWEAKED_PIXELS * 8; attempts++) {
        var pixel = Math.floor(random() * pixels);
        var channel = Math.floor(random() * 3);
        var offset = pixel * 4 + channel;
        if (used[offset]) continue;
        used[offset] = true;
        i++;
        var value = data[offset];
        data[offset] = value ^ 1;
      }
    }

    function perturbedCopy(canvas) {
      var width = canvas.width;
      var height = canvas.height;
      if (!width || !height || width * height > MAX_PIXELS) return null;

      var copy = window.document.createElement('canvas');
      copy.width = width;
      copy.height = height;
      var context = rawGetContext.call(copy, '2d', { willReadFrequently: true });
      if (!context) return null;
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
        } catch (e) { }
      }
      return rawToDataURL.apply(this, arguments);
    };

    if (rawToBlob) {
      HTMLCanvas.prototype.toBlob = function () {
        if (enabled) {
          try {
            var copy = perturbedCopy(this);
            if (copy) return rawToBlob.apply(copy, arguments);
          } catch (e) { }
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
      } catch (e) { }
      return image;
    };
  }

  var UNMASKED_VENDOR = 37445;
  var UNMASKED_RENDERER = 37446;

  [window.WebGLRenderingContext, window.WebGL2RenderingContext].forEach(function (Ctor) {
    if (!Ctor || !Ctor.prototype || !Ctor.prototype.getParameter) return;
    var rawGetParameter = Ctor.prototype.getParameter;
    Ctor.prototype.getParameter = function (parameter) {
      if (enabled) {
        if (parameter === UNMASKED_VENDOR) return 'Google Inc.';
        if (parameter === UNMASKED_RENDERER) return 'ANGLE (Google, Vulkan 1.3.0)';
      }
      return rawGetParameter.apply(this, arguments);
    };
  });

  [window.WebGLRenderingContext, window.WebGL2RenderingContext].forEach(function (Ctor) {
    if (!Ctor || !Ctor.prototype || !Ctor.prototype.readPixels) return;
    var rawReadPixels = Ctor.prototype.readPixels;
    Ctor.prototype.readPixels = function (x, y, width, height, format, type, pixels) {
      var result = rawReadPixels.apply(this, arguments);
      if (enabled && pixels instanceof Uint8Array && format === 6408 && type === 5121 && pixels.length >= 1024) {
        try {
          var random = makeRandom(seed ^ (width * 31 + height));
          var spots = pixels.length >> 2;
          for (var i = 0; i < 8; i++) {
            var offset = Math.floor(random() * spots) * 4 + Math.floor(random() * 3);
            pixels[offset] = pixels[offset] ^ 1;
          }
        } catch (e) { }
      }
      return result;
    };
  });

  var AUDIO_NOISE = 1e-7;

  if (window.AudioBuffer && window.AudioBuffer.prototype.getChannelData) {
    var rawGetChannelData = window.AudioBuffer.prototype.getChannelData;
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
      } catch (e) { }
      return data;
    };
  }

  function noiseAudio(array) {
    if (!enabled || !array || !array.length) return;
    try {
      var random = makeRandom(seed ^ array.length);
      for (var i = 0; i < array.length; i += 100) {
        array[i] = array[i] + (random() - 0.5) * AUDIO_NOISE;
      }
    } catch (e) { }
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
      } catch (e) { }
      return undefined;
    };
  }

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
