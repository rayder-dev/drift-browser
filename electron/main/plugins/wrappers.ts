export function backgroundScriptWrapper(pluginId: string, scriptBody: string): string {
  const id = JSON.stringify(pluginId);
  return `(function(){
  var PLUGIN_ID = ${id};
  var invoke = window.__DRIFT__.core.invoke;
  var handlers = {};
  function on(name, handler) { handlers[name] = handler; }
  Object.defineProperty(window, "__driftDeliver", {
    value: function(name, payload) {
      var handler = handlers[name];
      if (handler) { handler({ payload: payload }); }
    }
  });
  window.driftPlugin = {
    storage: {
      get: function(key) { return invoke("plugin_storage_get", { key: key }); },
      set: function(key, value) { return invoke("plugin_storage_set", { key: key, value: value }); }
    },
    tabs: {
      getAll: function() { return invoke("plugin_get_tabs"); },
      snapshot: function(options) { return invoke("plugin_tabs_snapshot", { windowLabel: options.windowLabel, scope: options.scope || "all" }); },
      open: function(options) { return invoke("plugin_tabs_open", { windowLabel: options.windowLabel, tabs: options.tabs, groups: options.groups || [] }); },
      close: function(options) { return invoke("plugin_tabs_close", { windowLabel: options.windowLabel, ids: options.ids }); }
    },
    ui: {
      openPage: function(options) { return invoke("plugin_open_page", { windowLabel: options.windowLabel }); },
      setButton: function(options) { return invoke("plugin_set_button", { title: options.title === undefined ? null : options.title, disabled: options.disabled === undefined ? null : options.disabled, visible: options.visible === undefined ? null : options.visible }); },
      setPaletteItems: function(items) { return invoke("plugin_set_palette_items", { items: items }); }
    },
    legacy: {
      getStashes: function() { return invoke("plugin_legacy_stashes"); }
    },
    bookmarks: {
      getAll: function() { return invoke("plugin_bookmarks_get"); },
      getFolders: function() { return invoke("plugin_bookmark_folders_get"); },
      add: function(options) { return invoke("plugin_bookmarks_add", { url: options.url, title: options.title || "" }); },
      remove: function(url) { return invoke("plugin_bookmarks_remove", { url: url }); },
      rename: function(url, title) { return invoke("plugin_bookmarks_rename", { url: url, title: title }); }
    },
    downloads: {
      list: function() { return invoke("plugin_downloads_list"); },
      pause: function(id) { return invoke("plugin_downloads_control", { id: id, action: "pause" }); },
      resume: function(id) { return invoke("plugin_downloads_control", { id: id, action: "resume" }); },
      cancel: function(id) { return invoke("plugin_downloads_control", { id: id, action: "cancel" }); },
      remove: function(id) { return invoke("plugin_downloads_control", { id: id, action: "remove" }); }
    },
    notifications: {
      show: function(options) { return invoke("plugin_notify", { title: options.title || "", body: options.body || "" }); }
    },
    history: {
      search: function(options) { options = options || {}; return invoke("plugin_history_search", { query: options.query === undefined ? null : options.query, limit: options.limit === undefined ? null : options.limit }); },
      remove: function(url) { return invoke("plugin_history_remove", { url: url }); }
    },
    runtime: {
      onMessage: function(handler) { window.__driftMessageHandler = handler; },
      onCommand: function(handler) { window.__driftCommandHandler = handler; },
      onPageMessage: function(handler) { window.__driftPageMessageHandler = handler; }
    }
  };
  on("plugin-command", function(event) {
    var payload = event.payload;
    try {
      if (window.__driftCommandHandler) { window.__driftCommandHandler(payload.id, { windowLabel: payload.windowLabel, text: payload.text, context: payload.context || null }); }
    } catch (e) {
      console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
    }
  });
  function answer(handlerName, payload, args) {
    var result;
    try {
      var handler = window[handlerName];
      result = handler ? handler.apply(null, args) : null;
    } catch (e) {
      console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
      result = null;
    }
    Promise.resolve(result).then(function(response) {
      invoke("plugin_bridge_reply", { requestId: payload.requestId, response: response === undefined ? null : response });
    }, function(e) {
      // A handler that rejects still answers, or the asker would wait out the whole timeout.
      console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
      invoke("plugin_bridge_reply", { requestId: payload.requestId, response: null });
    });
  }
  on("plugin-page-message", function(event) {
    answer("__driftPageMessageHandler", event.payload, [event.payload.message]);
  });
  on("plugin-message", function(event) {
    answer("__driftMessageHandler", event.payload, [event.payload.message, { tabId: event.payload.tabId }]);
  });
  try {
${scriptBody}
  } catch (e) {
    console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
  }
})();`;
}

export function contentScriptWrapper(pluginId: string, scriptBody: string, nonce: string): string {
  const id = JSON.stringify(pluginId);
  const n = JSON.stringify(nonce);
  return `(function(driftPlugin, PLUGIN_ID){
  try {
${scriptBody}
  } catch (e) {
    console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
  }
})({
  runtime: {
    sendMessage: function(message) {
      return window.__DRIFT__.core.invoke("plugin:page-bridge|plugin_bridge_send", { pluginId: ${id}, message: message, nonce: ${n} });
    }
  }
}, ${id});`;
}
