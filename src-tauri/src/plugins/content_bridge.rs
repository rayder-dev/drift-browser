/// Wraps a plugin's own content-script source with a `driftPlugin` bridge
/// object before `webview.eval()`-ing it into a tab (see
/// `commands::tabs::create_tab`'s `on_page_load` `Finished` handler). This
/// is the *only* API surface offered to page-context JS —
/// `sendMessage` is the sole call it makes, via the `page-bridge` plugin's
/// `plugin_bridge_send` command (see `page_bridge.rs`), granted to tab
/// webviews — including real, remote-loaded pages — by
/// `capabilities/page-bridge.json`. Requires `tauri.conf.json`'s
/// `app.withGlobalTauri: true` so `window.__TAURI__` is present for this
/// hand-injected script — the rest of the frontend uses `@tauri-apps/api`'s
/// ESM import instead, since it goes through Vite.
///
/// `driftPlugin` is a *parameter of the wrapper function*, not a property of
/// `window`. WebView2 offers no isolated world, so the script shares a JS
/// realm with the page either way — but a global handed out on `window` was
/// reachable by every other script on that page (a third-party ad tag on an
/// otherwise-legitimate site, or anything that got a foothold via XSS),
/// which turned "this plugin runs here" into "everything running here can
/// message this plugin". As a local binding it is only in scope inside the
/// plugin's own source.
///
/// This narrows the surface, it does not close it: `window.__TAURI__` itself
/// is global to every tab, so a page can always call
/// `plugin_bridge_send` directly. What actually bounds that is the command's
/// own checks (see `commands::plugins::plugin_bridge_send`): the calling
/// tab's URL must match a content-script pattern the plugin declared, *and*
/// the call must carry the per-navigation nonce below — the bridge object's
/// reachability is defence in depth on top of both.
///
/// # On turning `withGlobalTauri` off
///
/// Tempting, and worth writing down as a dead end so it is not re-proposed:
/// it would buy nothing here and break every injected script in this
/// codebase. `withGlobalTauri` controls only whether Tauri *also* injects
/// the `window.__TAURI__` convenience bundle. The transport underneath it —
/// `window.__TAURI_INTERNALS__` and the invoke bootstrap that carries the
/// invoke key — is pushed unconditionally by `tauri::manager::webview`,
/// independent of the flag. So a hostile document that lost `__TAURI__`
/// would simply call `window.__TAURI_INTERNALS__.invoke(cmd, args)` instead,
/// while the fifteen Rust modules that inject page scripts through this
/// mechanism would all have to be rewritten to thread the transport in by
/// hand. The boundary that actually holds is the origin one — see
/// `url_policy::is_app_host` and `commands::tabs`'s `on_navigation`.
///
/// IIFE-scoped and rebuilt per invocation rather than defined once, so
/// re-injection on a fresh document (SPA navigations, redirects) doesn't
/// leak the previous page's closures.
/// `nonce` is minted per tab per navigation by
/// `plugins::bridge::ContentScriptNonces` and proves, to
/// `plugin_bridge_send`, that the caller is the document this wrapper was
/// injected into.
///
/// It has to be a closure parameter for the same reason `driftPlugin` is —
/// but here it matters much more. `webview.eval()` reaches only the top
/// frame, so a subframe never sees this source; what a subframe *does* see
/// is `window.__TAURI__`, which wry injects into every frame on Windows
/// whatever Tauri asks for. Putting the nonce on `window` would hand it
/// straight back to the frames it exists to exclude, and to every other
/// script on the page besides.
pub fn content_script_wrapper(plugin_id: &str, script_body: &str, nonce: &str) -> String {
    let plugin_id_json = serde_json::to_string(plugin_id).unwrap_or_else(|_| "\"\"".to_string());
    let nonce_json = serde_json::to_string(nonce).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(function(driftPlugin, PLUGIN_ID){{
  try {{
{script_body}
  }} catch (e) {{
    console.error("[drift-plugin:" + PLUGIN_ID + "]", e);
  }}
}})({{
  runtime: {{
    sendMessage: function(message) {{
      return window.__TAURI__.core.invoke("plugin:page-bridge|plugin_bridge_send", {{ pluginId: {plugin_id_json}, message: message, nonce: {nonce_json} }});
    }}
  }}
}}, {plugin_id_json});"#
    )
}
