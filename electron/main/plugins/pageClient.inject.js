(function () {
  var pending = {};
  var nextCall = 1;
  var storageHandlers = [];
  var themeHandlers = [];
  var resolveReady;
  var ready = new Promise(function (resolve) {
    resolveReady = resolve;
  });

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var callId = nextCall++;
      pending[callId] = { resolve: resolve, reject: reject };
      parent.postMessage({ kind: "drift-call", callId: callId, method: method, params: params || {} }, "*");
    });
  }

  window.driftPlugin = {
    storage: {
      get: function (key) {
        return call("storage.get", { key: key });
      },
    },
    runtime: {
      sendMessage: function (message) {
        return call("runtime.sendMessage", { message: message });
      },
    },
    onStorageChanged: function (handler) {
      storageHandlers.push(handler);
    },
    onTheme: function (handler) {
      themeHandlers.push(handler);
    },
    ready: ready,
  };

  window.addEventListener("message", function (event) {
    if (event.source !== parent) return;
    var data = event.data;
    if (!data || typeof data !== "object") return;

    if (data.kind === "drift-result") {
      var waiting = pending[data.callId];
      if (!waiting) return;
      delete pending[data.callId];
      if (data.ok) waiting.resolve(data.value);
      else waiting.reject(new Error(data.error || "failed"));
    } else if (data.kind === "drift-event" && data.name === "storage-changed") {
      storageHandlers.forEach(function (handler) {
        try {
          handler(data.key);
        } catch (e) {
          console.error(e);
        }
      });
    } else if (data.kind === "drift-init") {
      var root = document.documentElement;
      var vars = data.vars || {};
      Object.keys(vars).forEach(function (name) {
        if (vars[name]) root.style.setProperty(name, vars[name]);
      });
      root.setAttribute("data-theme", data.theme || "light");
      if (data.colorScheme) root.style.colorScheme = data.colorScheme;
      if (data.lang) root.lang = data.lang;
      resolveReady();
      themeHandlers.forEach(function (handler) {
        try {
          handler({ theme: data.theme, lang: data.lang });
        } catch (e) {
          console.error(e);
        }
      });
    }
  });

  parent.postMessage({ kind: "drift-call", method: "ready" }, "*");
})();
