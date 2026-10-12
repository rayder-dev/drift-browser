/// Wraps a plugin's background script with the full `window.driftPlugin`
/// API (`storage`, `tabs`, `ui`, `legacy`, `runtime.onMessage`/`onCommand`/
/// `onPageMessage`) and the `plugin-message`, `plugin-command` and
/// `plugin-page-message` event listeners. The first answers
/// `plugin_bridge_send` calls relayed from tab content scripts, the last
/// answers messages from the plugin's own page. Injected as a Tauri `initialization_script` when the
/// background webview is created (see `commands::plugins::spawn_plugin_background`)
/// rather than `webview.eval()`'d later, since it only needs to run once at
/// webview creation, not per-navigation. Like `content_bridge`, this relies
/// on `tauri.conf.json`'s `app.withGlobalTauri: true`.
pub fn background_script_wrapper(plugin_id: &str, script_body: &str) -> String {
    let plugin_id_json = serde_json::to_string(plugin_id).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(function(){{
  var PLUGIN_ID = {plugin_id_json};
  var invoke = window.__TAURI__.core.invoke;
  // What the browser addresses to this page arrives through `__driftDeliver`
  // (see `plugins::deliver`). This page has no event access at all: a page that
  // can listen hears everything the app broadcasts, settings and bookmarks
  // included, whatever permissions the plugin holds.
  var handlers = {{}};
  function on(name, handler) {{ handlers[name] = handler; }}
  Object.defineProperty(window, "__driftDeliver", {{
    value: function(name, payload) {{
      var handler = handlers[name];
      if (handler) {{ handler({{ payload: payload }}); }}
    }}
  }});
  window.driftPlugin = {{
    storage: {{
      get: function(key) {{ return invoke("plugin_storage_get", {{ key: key }}); }},
      set: function(key, value) {{ return invoke("plugin_storage_set", {{ key: key, value: value }}); }}
    }},
    tabs: {{
      getAll: function() {{ return invoke("plugin_get_tabs"); }},
      snapshot: function(options) {{ return invoke("plugin_tabs_snapshot", {{ windowLabel: options.windowLabel, scope: options.scope || "all" }}); }},
      open: function(options) {{ return invoke("plugin_tabs_open", {{ windowLabel: options.windowLabel, tabs: options.tabs, groups: options.groups || [] }}); }},
      close: function(options) {{ return invoke("plugin_tabs_close", {{ windowLabel: options.windowLabel, ids: options.ids }}); }}
    }},
    ui: {{
      openPage: function(options) {{ return invoke("plugin_open_page", {{ windowLabel: options.windowLabel }}); }},
      setButton: function(options) {{ return invoke("plugin_set_button", {{ title: options.title === undefined ? null : options.title, disabled: options.disabled === undefined ? null : options.disabled, visible: options.visible === undefined ? null : options.visible }}); }},
      setPaletteItems: function(items) {{ return invoke("plugin_set_palette_items", {{ items: items }}); }}
    }},
    legacy: {{
      getStashes: function() {{ return invoke("plugin_legacy_stashes"); }}
    }},
    bookmarks: {{
      getAll: function() {{ return invoke("plugin_bookmarks_get"); }},
      getFolders: function() {{ return invoke("plugin_bookmark_folders_get"); }},
      add: function(options) {{ return invoke("plugin_bookmarks_add", {{ url: options.url, title: options.title || "" }}); }},
      remove: function(url) {{ return invoke("plugin_bookmarks_remove", {{ url: url }}); }},
      rename: function(url, title) {{ return invoke("plugin_bookmarks_rename", {{ url: url, title: title }}); }}
    }},
    downloads: {{
      list: function() {{ return invoke("plugin_downloads_list"); }},
      pause: function(id) {{ return invoke("plugin_downloads_control", {{ id: id, action: "pause" }}); }},
      resume: function(id) {{ return invoke("plugin_downloads_control", {{ id: id, action: "resume" }}); }},
      cancel: function(id) {{ return invoke("plugin_downloads_control", {{ id: id, action: "cancel" }}); }},
      remove: function(id) {{ return invoke("plugin_downloads_control", {{ id: id, action: "remove" }}); }}
    }},
    notifications: {{
      show: function(options) {{ return invoke("plugin_notify", {{ title: options.title || "", body: options.body || "" }}); }}
    }},
    history: {{
      search: function(options) {{ options = options || {{}}; return invoke("plugin_history_search", {{ query: options.query === undefined ? null : options.query, limit: options.limit === undefined ? null : options.limit }}); }},
      remove: function(url) {{ return invoke("plugin_history_remove", {{ url: url }}); }}
    }},
    runtime: {{
      onMessage: function(handler) {{ window.__driftMessageHandler = handler; }},
      onCommand: function(handler) {{ window.__driftCommandHandler = handler; }},
      onPageMessage: function(handler) {{ window.__driftPageMessageHandler = handler; }}
    }}
  }};
  on("plugin-command", function(event) {{
    var payload = event.payload;
    try {{
      if (window.__driftCommandHandler) {{ window.__driftCommandHandler(payload.id, {{ windowLabel: payload.windowLabel, text: payload.text, context: payload.context || null }}); }}
    }} catch (e) {{
      console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
    }}
  }});
  on("plugin-page-message", function(event) {{
    var payload = event.payload;
    var result;
    try {{
      result = window.__driftPageMessageHandler ? window.__driftPageMessageHandler(payload.message) : null;
    }} catch (e) {{
      console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
      result = null;
    }}
    Promise.resolve(result).then(function(response) {{
      invoke("plugin_bridge_reply", {{ requestId: payload.requestId, response: response === undefined ? null : response }});
    }}, function(e) {{
      console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
      invoke("plugin_bridge_reply", {{ requestId: payload.requestId, response: null }});
    }});
  }});
  on("plugin-message", function(event) {{
    var payload = event.payload;
    var result;
    try {{
      result = window.__driftMessageHandler ? window.__driftMessageHandler(payload.message, {{ tabId: payload.tabId }}) : null;
    }} catch (e) {{
      console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
      result = null;
    }}
    Promise.resolve(result).then(function(response) {{
      invoke("plugin_bridge_reply", {{ requestId: payload.requestId, response: response === undefined ? null : response }});
    }}, function(e) {{
      // A handler that rejects still answers, or the content script would
      // wait out the whole reply timeout.
      console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
      invoke("plugin_bridge_reply", {{ requestId: payload.requestId, response: null }});
    }});
  }});
  try {{
{script_body}
  }} catch (e) {{
    console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
  }}
}})();"#
    )
}
