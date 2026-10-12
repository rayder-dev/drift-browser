mod adblock;
mod alt_menu;
mod genie;
mod app_lock;
mod atomic_file;
mod autoplay;
mod backup;
mod bookmarks;
mod commands;
mod context_menu;
mod dark_mode;
#[cfg(windows)]
mod default_browser;
mod downloads;
mod error_page;
mod feeds;
mod external_scheme;
mod secret_store;
mod find;
mod fingerprint;
mod fullscreen;
mod history;
mod images;
mod insight;
mod ipc_scope;
mod launch;
mod link_status;
mod media_control;
mod memory;
mod newtab;
mod page_bridge;
mod page_dialogs;
mod page_index;
mod page_theme;
mod permissions;
mod privacy;
mod browser_window;
mod chrome_drop;
mod pip;
mod plugins;
mod profiles;
mod reader_mode;
mod safe_name;
mod saved_articles;
mod screenshot;
mod security;
mod settings;
mod shortcuts;
mod site_app;
mod state;
mod suspension;
mod sync;
mod tab_groups;
mod text;
mod themes;
mod throttle;
mod thumbnails;
/// Offline neural machine translation. Feature-gated -- see Cargo.toml and
/// third_party/bergamot/README.md.
#[cfg(feature = "translation")]
mod translation;
mod ui_text;
mod url_policy;
mod user_agent;
mod webrtc;
mod webview2_runtime;
mod workspaces;

use std::sync::Arc;

use tauri::{Emitter, Manager};

use adblock::engine::AdblockEngine;
use adblock::video_ads::report_video_ad;
use bookmarks::folders::BookmarkFoldersState;
use bookmarks::lock::HiddenLockState;
use bookmarks::storage::BookmarksState;
use commands::adblock::{
    clear_adblock_stats, get_adblock_site_stats, get_blocked_count, get_tab_blocked_count,
    get_tab_blocked_hosts,
};
use commands::backup::{
    export_profile_backup, inspect_profile_backup, profile_backup_summary, restore_profile_backup,
    PendingRestore,
};
use commands::app_lock::{get_app_lock_status, set_app_lock_password, unlock_app};
use commands::bookmarks::{
    add_bookmark, check_bookmark_links, create_bookmark_folder, delete_bookmark_folder,
    export_bookmarks, get_bookmark_folders, get_bookmarks, get_hidden_lock_status,
    import_bookmarks, import_from_browser, list_import_sources, lock_hidden_bookmarks,
    remove_bookmark, remove_bookmarks, rename_bookmark, rename_bookmark_folder, run_bookmarklet,
    set_bookmark_folder, set_bookmark_folder_hidden, set_bookmarks_hidden,
    set_hidden_lock_password, unlock_hidden_bookmarks,
};
use commands::downloads::{
    cancel_download, clear_downloads, get_downloads, get_tab_media, pause_download,
    pick_download_dir, probe_media, remove_download, resume_download, show_download_in_folder,
    start_media_download,
};
use commands::find::{clear_find, find_in_page, find_next, find_prev};
use commands::history::{
    clear_history, export_history, get_history, import_history, remove_history_entry,
    remove_history_visit,
};
use commands::insight::set_insight_panel_open;
use commands::media::{
    get_tab_media_settings, list_audible_tabs, pip_failed, pip_frame_allowed, pip_left, pip_opening,
    pip_start_drag, pip_accent,
    request_picture_in_picture, set_tab_muted, set_tab_playback_rate, set_tab_playing,
    set_tab_volume,
};
use commands::memory::{end_tab_process, get_tab_memory};
use commands::navigation::{
    expect_http_fallback, get_page_feeds, go_back, go_forward, navigate_to, reload,
    report_page_feeds, stop,
};
use commands::newtab::{
    add_new_tab_shortcut, clear_newtab_wallpaper, get_new_tab_shortcuts, get_newtab_wallpaper,
    remove_new_tab_shortcut, restore_newtab_wallpaper, set_newtab_wallpaper,
    set_newtab_wallpaper_position,
};
use commands::page_index::{clear_page_text_index, index_page_text, search_page_text};
use commands::permissions::{
    clear_site_data, get_permission, list_all_permissions, list_permissions,
    remove_all_permissions_for_origin, remove_permission, respond_to_permission, set_permission,
};
use commands::plugin_data::{
    plugin_bookmark_folders_get, plugin_bookmarks_add, plugin_bookmarks_get,
    plugin_bookmarks_remove, plugin_bookmarks_rename, plugin_downloads_control,
    plugin_downloads_list, plugin_history_remove, plugin_history_search, plugin_notify,
};
use commands::plugins::{
    install_available_plugin, install_plugin, list_available_plugins, list_plugin_ui,
    list_plugins, plugin_bridge_reply, plugin_bridge_send, plugin_frontend_reply,
    plugin_close_popup, plugin_get_tabs, plugin_legacy_stashes, plugin_open_page,
    plugin_open_popup, plugin_page_info, plugin_page_send, plugin_page_storage_get,
    plugin_set_button, plugin_set_palette_items,
    plugin_storage_get, plugin_storage_set, plugin_tabs_close, plugin_tabs_open,
    plugin_tabs_snapshot, run_plugin_command, set_plugin_enabled, spawn_plugin_background,
    uninstall_plugin,
};
use commands::print::{print_to_pdf, show_print_ui};
use commands::privacy::clear_browsing_data;
use commands::profiles::{
    clear_profile_avatar, create_profile, get_active_profile, get_profile_avatar, list_profiles,
    remove_profile, rename_profile, restore_profile_avatar, set_profile_avatar,
    set_profile_avatar_position, switch_profile, session_flushed,
};
use commands::saved_articles::{
    is_article_saved, list_saved_articles, remove_saved_article, save_article,
    update_saved_article_note,
};
use commands::screenshot::{
    capture_full_page_screenshot, capture_screenshot, save_screenshot, stash_screenshot,
    take_pending_screenshot, PendingScreenshot,
};
use commands::security::{bypass_filter_block, bypass_threat_warning};
use commands::settings::{get_settings, get_ui_language, update_settings};
use commands::site_data::{
    clear_site_cookies, delete_site_cookie, list_site_cookies, list_site_data,
    report_storage_estimate, request_site_storage_clear, request_site_storage_estimate,
    save_site_cookie,
};
use commands::suggestions::get_suggestions;
use commands::suspension::{
    report_tab_audio, report_tab_dirty, resume_tab, save_tab_snapshot, set_tab_pinned,
    set_tab_suspension_disabled, suspend_tab,
};
use commands::sync::{get_sync_status, pick_sync_folder, sync_now};
use commands::tab_groups::{list_tab_groups, save_tab_groups};
use commands::tabs::{
    clear_split_panes, close_tab, create_suspended_tab, create_tab, get_tab_auto_reload,
    hide_overlay, list_recently_closed, reopen_closed_tab, report_site_force_dark,
    request_site_force_dark_state, request_thumbnail, reset_tab_to_newtab,
    resize_overlay, set_content_overlay, set_split_panes, set_tab_auto_reload, set_webview_visible,
    show_overlay, switch_tab, take_launch_url, toggle_site_force_dark,
};
use commands::themes::{get_theme_preview, get_theme_scene, list_themes, pick_and_install_theme, remove_theme};
use commands::throttle::{get_throttled_tabs, release_tab_throttle};
#[cfg(feature = "translation")]
use commands::translation::{
    clear_translation_cache, list_translation_models, plan_translation, remove_translation_model,
    revert_translation, translate_page, translate_text, translation_cache_stats, TranslationState,
};
use commands::updates::{check_for_update, install_update};
use commands::window::{
    chrome_ready, create_site_app_shortcut, minimize_window, open_site_as_app, save_window_geometry,
};
use commands::workspaces::{clear_session, get_last_session, save_session};
use commands::zoom::{get_zoom, reset_zoom, set_zoom};
#[cfg(windows)]
use default_browser::make_default_browser;
use downloads::manager::DownloadManager;
use downloads::media::MediaSniffer;
use downloads::storage::DownloadsState;
use history::storage::HistoryState;
use newtab::storage::NewTabShortcutsState;
#[cfg(feature = "translation")]
use page_bridge::request_selection_translation;
use permissions::storage::PermissionsState;
use plugins::bridge::PendingRequests;
use plugins::storage::PluginsState;
use profiles::storage::{ProfileDataDir, ProfileWebviewDir, ProfilesRoot, ProfilesState};
use reader_mode::{close_reading_mode, open_reading_mode, reading_mode_extract};
use saved_articles::storage::SavedArticlesState;
use security::ThreatList;
use settings::storage::SettingsState;
use state::browser_state::BrowserState;
use tab_groups::storage::TabGroupsState;
use workspaces::session::SessionState;

/// Builds the logging sink: a rotating file in the OS log directory plus
/// stderr. The file is what makes a user-reported bug actionable — stderr
/// alone only exists while running from a terminal, which end users never
/// do. `Info` by default keeps the file small; `DRIFT_LOG=debug` (read by
/// `run()` below) turns on the verbose per-navigation/per-request traces
/// without a rebuild.
fn log_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let level = match std::env::var("DRIFT_LOG").as_deref() {
        Ok("trace") => log::LevelFilter::Trace,
        Ok("debug") => log::LevelFilter::Debug,
        Ok("warn") => log::LevelFilter::Warn,
        Ok("error") => log::LevelFilter::Error,
        _ => log::LevelFilter::Info,
    };
    tauri_plugin_log::Builder::new()
        .clear_targets()
        .level(level)
        .level_for("tao", log::LevelFilter::Warn)
        .level_for("wry", log::LevelFilter::Warn)
        .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
        .target(tauri_plugin_log::Target::new(
            tauri_plugin_log::TargetKind::LogDir {
                file_name: Some("drift".into()),
            },
        ))
        .target(tauri_plugin_log::Target::new(
            tauri_plugin_log::TargetKind::Stderr,
        ))
        .max_file_size(2 * 1024 * 1024)
        .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
        .build()
}

/// See `page_bridge.rs`'s module doc for why this has to live here (the
/// crate root) rather than in that module: `generate_handler!` needs each
/// command's hidden `__cmd__*`/`__tauri_command_name_*` macros in scope,
/// and those can't be `use`-imported into any other module.
fn page_bridge_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("page-bridge")
        .invoke_handler(tauri::generate_handler![
            reading_mode_extract,
            index_page_text,
            report_page_feeds,
            plugin_bridge_send,
            bypass_threat_warning,
            bypass_filter_block,
            report_tab_audio,
            report_tab_dirty,
            save_tab_snapshot,
            pip_left,
            report_site_force_dark,
            pip_start_drag,
            pip_accent,
            pip_opening,
            pip_frame_allowed,
            pip_failed,
            report_video_ad,
            report_storage_estimate,
            #[cfg(feature = "translation")]
            request_selection_translation,
        ])
        .build()
}

/// Gives the main window a large icon, so the taskbar has one to draw.
///
/// Windows renders the taskbar button from the window's ICON_BIG — SM_CXICON,
/// 32px at 100% scaling. Tauri only ever populates ICON_SMALL (measured: with
/// a stock build, ICON_BIG and both class-icon slots come back empty and
/// ICON_SMALL is 16x16), so the shell had nothing but a 16px icon to work
/// with and stretched it to 32. That upscale is what made the button look
/// blurry; no amount of resampling the source art could fix it, because the
/// icon reaching the taskbar was never larger than 16px.
///
/// `set_icon` on the Tauri window does not help — it lands in the same small
/// slot. The icon comes from the executable's own resource, so it always
/// matches whatever the current build embeds.
#[cfg(windows)]
pub(crate) fn set_large_window_icon(window: &tauri::Window) {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::Shell::ExtractIconExW;
    use windows::Win32::UI::WindowsAndMessaging::{
        SendMessageW, HICON, ICON_BIG, ICON_SMALL, WM_SETICON,
    };

    let Ok(handle) = window.hwnd() else {
        log::warn!("no window handle; leaving the taskbar icon to the shell");
        return;
    };
    let Ok(exe) = std::env::current_exe() else {
        return;
    };

    let path = HSTRING::from(exe.as_os_str());
    let mut large = HICON::default();
    let mut small = HICON::default();
    let found = unsafe { ExtractIconExW(&path, 0, Some(&mut large), Some(&mut small), 1) };
    if found == 0 {
        log::warn!("could not read an icon out of the executable");
        return;
    }

    let hwnd = HWND(handle.0);
    unsafe {
        if !large.is_invalid() {
            let _ = SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_BIG as usize)),
                Some(LPARAM(large.0 as isize)),
            );
        }
        if !small.is_invalid() {
            let _ = SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_SMALL as usize)),
                Some(LPARAM(small.0 as isize)),
            );
        }
    }
}

/// The identity the shell files this browser's windows under.
///
/// Set before any window exists — which is the whole point. Left unset,
/// Windows works out what a window belongs to by looking for a shortcut
/// whose target is this executable, and the site-app shortcuts point at
/// exactly that with a site's icon on them: making a YouTube shortcut was
/// enough to put YouTube's icon on the browser's own taskbar button. Setting
/// this from `setup()` was too late — Tauri has already created the main
/// window by then, and the taskbar button with it.
#[cfg(windows)]
fn claim_taskbar_identity() {
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    let id = HSTRING::from("com.rayder.my-browser");
    if let Err(e) = unsafe { SetCurrentProcessExplicitAppUserModelID(&id) } {
        eprintln!("could not set the taskbar identity: {e}");
    }
}

/// When this process began, for the startup timings logged below.
///
/// Startup is the one path where "it feels slow" is a bug report we cannot
/// act on without numbers, and the numbers have to come from the real
/// binary on the user's machine — so they are logged at info level rather
/// than hidden behind a debug build.
static PROCESS_START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

pub fn since_start_ms() -> u128 {
    PROCESS_START
        .get()
        .map(|t| t.elapsed().as_millis())
        .unwrap_or(0)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Pins the argument type of a `generate_handler!` closure bound to a
/// variable, which rustc cannot infer until the closure is called.
fn typed_handler<F>(handler: F) -> F
where
    F: Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool,
{
    handler
}

pub fn run() {
    let _ = PROCESS_START.set(std::time::Instant::now());

    #[cfg(windows)]
    claim_taskbar_identity();

    let app_commands = typed_handler(tauri::generate_handler![
        navigate_to,
        expect_http_fallback,
        go_back,
        go_forward,
        reload,
        stop,
        set_zoom,
        get_zoom,
        reset_zoom,
        list_themes,
        pick_and_install_theme,
        remove_theme,
        get_theme_scene,
        get_theme_preview,
        find_in_page,
        find_next,
        find_prev,
        clear_find,
        set_insight_panel_open,
        commands::insight::cdp_send,
        commands::insight::cdp_listen,
        commands::insight::cdp_unlisten,
        commands::insight::insight_heap_snapshot,
        commands::insight::insight_open_devtools,
        commands::insight::insight_start_resize,
        commands::navigation::hard_reload,
        page_dialogs::answer_page_dialog,
        commands::navigation::save_page_as,
        commands::navigation::read_clipboard_text,
        browser_window::open_new_window,
        show_print_ui,
        print_to_pdf,
        capture_screenshot,
        capture_full_page_screenshot,
        stash_screenshot,
        take_pending_screenshot,
        save_screenshot,
        save_article,
        list_saved_articles,
        is_article_saved,
        remove_saved_article,
        update_saved_article_note,
        get_suggestions,
        get_tab_memory,
        end_tab_process,
        get_new_tab_shortcuts,
        add_new_tab_shortcut,
        remove_new_tab_shortcut,
        get_newtab_wallpaper,
        profile_backup_summary,
        export_profile_backup,
        inspect_profile_backup,
        restore_profile_backup,
        set_newtab_wallpaper,
        set_newtab_wallpaper_position,
        clear_newtab_wallpaper,
        restore_newtab_wallpaper,
        request_picture_in_picture,
        set_tab_muted,
        set_tab_playing,
        list_audible_tabs,
        list_recently_closed,
        reopen_closed_tab,
        get_permission,
        set_permission,
        list_permissions,
        list_all_permissions,
        remove_permission,
        remove_all_permissions_for_origin,
        respond_to_permission,
        clear_site_data,
        list_site_data,
        list_site_cookies,
        request_site_storage_estimate,
        request_site_storage_clear,
        clear_site_cookies,
        create_tab,
        create_suspended_tab,
        switch_tab,
        browser_window::detach_tab,
        browser_window::list_window_tabs,
        close_tab,
        get_blocked_count,
        get_tab_blocked_count,
        get_tab_blocked_hosts,
        #[cfg(feature = "translation")]
        translate_page,
        #[cfg(feature = "translation")]
        revert_translation,
        #[cfg(feature = "translation")]
        plan_translation,
        #[cfg(feature = "translation")]
        list_translation_models,
        #[cfg(feature = "translation")]
        remove_translation_model,
        #[cfg(feature = "translation")]
        translate_text,
        #[cfg(feature = "translation")]
        translation_cache_stats,
        #[cfg(feature = "translation")]
        clear_translation_cache,
        get_adblock_site_stats,
        clear_adblock_stats,
        get_settings,
        get_ui_language,
        commands::bookmarks::reset_hidden_bookmarks,
        commands::tabs::navigate_internal,
        page_theme::set_page_theme,
        update_settings,
        get_sync_status,
        pick_sync_folder,
        sync_now,
        set_tab_playback_rate,
        set_tab_volume,
        get_tab_media_settings,
        set_tab_auto_reload,
        get_tab_auto_reload,
        get_page_feeds,
        delete_site_cookie,
        save_site_cookie,
        check_bookmark_links,
        run_bookmarklet,
        search_page_text,
        clear_page_text_index,
        request_thumbnail,
        set_webview_visible,
        set_content_overlay,
        show_overlay,
        take_launch_url,
        resize_overlay,
        hide_overlay,
        get_history,
        clear_history,
        remove_history_entry,
        remove_history_visit,
        get_bookmarks,
        add_bookmark,
        remove_bookmark,
        remove_bookmarks,
        get_hidden_lock_status,
        unlock_hidden_bookmarks,
        get_app_lock_status,
        unlock_app,
        set_app_lock_password,
        lock_hidden_bookmarks,
        set_hidden_lock_password,
        get_bookmark_folders,
        create_bookmark_folder,
        rename_bookmark,
        rename_bookmark_folder,
        delete_bookmark_folder,
        set_bookmark_folder,
        set_bookmark_folder_hidden,
        set_bookmarks_hidden,
        export_bookmarks,
        import_bookmarks,
        export_history,
        import_history,
        get_downloads,
        clear_downloads,
        remove_download,
        cancel_download,
        pause_download,
        resume_download,
        show_download_in_folder,
        get_tab_media,
        probe_media,
        start_media_download,
        pick_download_dir,
        clear_browsing_data,
        save_window_geometry,
        minimize_window,
        chrome_ready,
        open_site_as_app,
        create_site_app_shortcut,
        #[cfg(windows)]
        make_default_browser,
        list_import_sources,
        import_from_browser,
        set_split_panes,
        clear_split_panes,
        list_profiles,
        get_profile_avatar,
        set_profile_avatar,
        set_profile_avatar_position,
        clear_profile_avatar,
        restore_profile_avatar,
        get_active_profile,
        create_profile,
        rename_profile,
        remove_profile,
        switch_profile,
        session_flushed,
        list_plugins,
        list_available_plugins,
        install_available_plugin,
        install_plugin,
        set_plugin_enabled,
        uninstall_plugin,
        plugin_get_tabs,
        plugin_storage_get,
        plugin_storage_set,
        plugin_bridge_reply,
        plugin_tabs_snapshot,
        plugin_tabs_open,
        plugin_tabs_close,
        plugin_open_page,
        plugin_set_button,
        plugin_set_palette_items,
        plugin_legacy_stashes,
        plugin_frontend_reply,
        plugin_page_info,
        plugin_page_storage_get,
        plugin_page_send,
        plugin_open_popup,
        plugin_close_popup,
        plugin_bookmarks_get,
        plugin_bookmark_folders_get,
        plugin_bookmarks_add,
        plugin_bookmarks_remove,
        plugin_bookmarks_rename,
        plugin_history_search,
        plugin_history_remove,
        plugin_downloads_list,
        plugin_downloads_control,
        plugin_notify,
        list_plugin_ui,
        run_plugin_command,
        list_tab_groups,
        save_tab_groups,
        save_session,
        check_for_update,
        install_update,
        get_last_session,
        clear_session,
        open_reading_mode,
        close_reading_mode,
        set_tab_pinned,
        set_tab_suspension_disabled,
        suspend_tab,
        resume_tab,
        get_throttled_tabs,
        release_tab_throttle,
        reset_tab_to_newtab,
        toggle_site_force_dark,
        request_site_force_dark_state
    ]);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let target = launch::parse(argv);
            log::info!(
                "second launch handed over: {}",
                match &target {
                    Some(launch::LaunchTarget::Page(u)) =>
                        format!("page {}", crate::url_policy::normalize_host(u)),
                    Some(launch::LaunchTarget::SiteApp(u)) =>
                        format!("site app {}", crate::url_policy::normalize_host(u)),
                    None => "nothing".to_string(),
                }
            );
            // Brought back first, then asked to open the page. WebView2 will
            // not create a webview inside a minimized window (E_INVALIDARG),
            // and the tab this link asks for is created by the chrome in
            // response to the event below — when the window was restored
            // only afterwards, a link clicked in another program while the
            // browser sat minimized could lose that race and open nothing.
            if matches!(target, Some(launch::LaunchTarget::Page(_))) {
                if let Some(window) = app.get_window(&browser_window::focused(app)) {
                    let _ = window.unminimize();
                    let _ = window.show();
                }
            }
            match target {
                Some(launch::LaunchTarget::Page(url)) => {
                    let window = browser_window::focused(app);
                    let _ = app.emit_to(window.as_str(), "open-new-tab", serde_json::json!({ "url": url }));
                }
                Some(launch::LaunchTarget::SiteApp(url)) => {
                    if let Ok(url) = tauri::Url::parse(&url) {
                        if let Err(e) = site_app::open(app, &url, None, true) {
                            log::error!("could not open {url} as an app: {e}");
                        }
                        return;
                    }
                }
                None => {}
            }
            if let Some(window) = app.get_window(&browser_window::focused(app)) {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(log_plugin())
        // Its default script hands every `target=_blank` click to
        // `plugin:opener|open_url`, which tab webviews have no permission for —
        // each click logged an ACL error. Drift routes links itself.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(page_bridge_plugin())
        // The files of a plugin's own page, for the sandboxed frame inside
        // `plugin-page.html` (see `plugins::page`).
        .register_uri_scheme_protocol(plugins::page::SCHEME, |ctx, request| {
            plugins::page::respond(ctx.app_handle(), request)
        })
        .manage(BrowserState::default())
        .setup(|app| {
            let root_config_dir = app
                .path()
                .app_config_dir()
                .expect("no app config dir available");
            let profiles_state = ProfilesState::load(root_config_dir.clone());
            let active_profile_id = profiles_state.active_id();
            app.manage(profiles_state);

            let default_profile_dir = root_config_dir.join("profiles").join(&active_profile_id);
            if !default_profile_dir.exists() {
                let _ = std::fs::create_dir_all(&default_profile_dir);
                for file in [
                    "settings.json",
                    "history.json",
                    "bookmarks.json",
                    "downloads.json",
                    "permissions.json",
                ] {
                    let old_path = root_config_dir.join(file);
                    if old_path.exists() {
                        let _ = std::fs::rename(&old_path, default_profile_dir.join(file));
                    }
                }
            }

            log::info!("startup: setup entered at {}ms", since_start_ms());

            #[cfg(windows)]
            log::info!(
                "WebView2 runtime: {}",
                crate::webview2_runtime::installed_version()
                    .unwrap_or_else(|| "unknown".to_string())
            );

            let config_dir = root_config_dir.join("profiles").join(&active_profile_id);
            app.manage(ProfileWebviewDir(config_dir.join("webview2")));
            // Before anything opens the active profile: finishes deleting a
            // profile removed while it was the one in use.
            profiles::storage::sweep_removed_profiles(
                &root_config_dir.join("profiles"),
                &active_profile_id,
            );
            app.manage(ProfilesRoot(root_config_dir.join("profiles")));
            app.manage(ProfileDataDir(config_dir.clone()));
            app.manage(PendingRestore::default());
            let settings_state = SettingsState::load(config_dir.clone());
            app.manage(shortcuts::ShortcutMap(parking_lot::RwLock::new(
                shortcuts::build(&settings_state.settings.lock().custom_shortcuts),
            )));
            state::browser_state::init_browser_args(
                settings_state.settings.lock().minimum_font_size,
            );
            app.manage(settings_state);

            // The main window is built here, not by `tauri.conf.json` (its
            // entry says `"create": false`), because its WebView2 has to be
            // opened in the profile's own folder: webviews share browser, GPU
            // and utility processes only when they share a user-data folder,
            // and the chrome in a folder of its own cost a whole second set
            // of them. Arguments must be the session's for the same reason
            // as everywhere else (see `BROWSER_ARGS_FOR_SESSION`).
            let main_config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .expect("tauri.conf.json declares no main window");
            tauri::WebviewWindowBuilder::from_config(app.handle(), &main_config)?
                .additional_browser_args(state::browser_state::session_browser_args())
                .data_directory(config_dir.join("webview2"))
                .build()?;
            let main_window = app.get_window("main").expect("main window not found");

            #[cfg(windows)]
            set_large_window_icon(&main_window);
            // A lone Alt press must not park the window in menu mode (see
            // alt_menu).
            alt_menu::install(&main_window);
            // Minimising and restoring play the Genie animation (see genie).
            genie::install(&main_window, app.handle());
            #[cfg(windows)]
            if let Some(chrome) = app.get_webview("main") {
                shortcuts::disable_browser_keys(&chrome);
                chrome_drop::install(&chrome);
            }

            #[cfg(windows)]
            {
                use windows::Win32::Foundation::HWND;
                use windows::Win32::Graphics::Dwm::{
                    DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
                };
                if let Ok(hwnd) = main_window.hwnd() {
                    let preference = DWMWCP_DONOTROUND;
                    unsafe {
                        let _ = DwmSetWindowAttribute(
                            HWND(hwnd.0),
                            DWMWA_WINDOW_CORNER_PREFERENCE,
                            &preference as *const _ as *const std::ffi::c_void,
                            std::mem::size_of_val(&preference) as u32,
                        );
                    }
                }
            }

            app.manage(HistoryState::load(config_dir.clone()));
            app.manage(NewTabShortcutsState::load(config_dir.clone()));
            app.manage(BookmarksState::load(config_dir.clone()));
            app.manage(HiddenLockState::load(config_dir.clone()));
            app.manage(app_lock::AppLockState::load(config_dir.clone()));
            app.manage(BookmarkFoldersState::load(config_dir.clone()));
            app.manage(SavedArticlesState::load(config_dir.clone()));
            app.manage(DownloadsState::load(config_dir.clone()));
            app.manage(DownloadManager::default());
            app.manage(MediaSniffer::default());
            app.manage(TabGroupsState::load(config_dir.clone()));
            app.manage(SessionState::load(config_dir.clone()));
            app.manage(workspaces::stashes::StashesState::load(config_dir.clone()));
            app.manage(PermissionsState::load(config_dir.clone()));
            app.manage(sync::SyncState::load(config_dir.clone()));
            app.manage(page_index::storage::PageIndexState::load(
                config_dir.clone(),
            ));
            sync::spawn_interval(app.handle().clone());
            tauri::async_runtime::spawn(history::retention::run(app.handle().clone()));

            {
                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let mut interval = tokio::time::interval(std::time::Duration::from_secs(2));
                    interval.tick().await;
                    loop {
                        interval.tick().await;
                        commands::tabs::run_auto_reload_sweep(&app_handle);
                    }
                });
            }

            log::info!("startup: profile state loaded at {}ms", since_start_ms());

            app.manage(thumbnails::CaptureGate::default());
            app.manage(PendingScreenshot::default());
            app.manage(PendingRequests::default());
            app.manage(plugins::bridge::ContentScriptNonces::default());
            app.manage(plugins::ui::PluginUiState::default());
            app.manage(themes::ThemesState::new(&config_dir));
            let plugins_state = PluginsState::load(config_dir);
            let already_enabled: Vec<String> = plugins_state
                .list()
                .into_iter()
                .filter(|p| p.enabled)
                .map(|p| p.manifest.id)
                .collect();
            app.manage(plugins_state);
            // Each background page is a webview, ~70 ms apiece on the main
            // thread. Started from here they held the window back; started
            // from a task they run right after setup returns, and the page
            // loads asynchronously either way.
            // Each background page is a webview, ~70 ms apiece on the main
            // thread. Started from here they held the window back; started
            // from a task they run right after setup returns, and the page
            // loads asynchronously either way.
            let plugins_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                for plugin_id in already_enabled {
                    if let Err(e) = spawn_plugin_background(&plugins_app, &plugin_id) {
                        log::error!("failed to start background page for plugin {plugin_id}: {e}");
                    }
                }
                log::info!(
                    "startup: plugin background pages started at {}ms",
                    since_start_ms()
                );
            });

            commands::window::restore_geometry(app.handle());

            {
                let reveal_app = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
                    commands::window::reveal_main_window(&reveal_app);
                });
            }

            let sweep_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                const SWEEP_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);
                let mut interval = tokio::time::interval(SWEEP_INTERVAL);
                loop {
                    interval.tick().await;
                    commands::suspension::run_idle_sweep(&sweep_app).await;
                    commands::suspension::run_memory_pressure_sweep(&sweep_app).await;
                    permissions::native::release_expired_pending(&sweep_app);
                }
            });

            let budget_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(commands::throttle::BUDGET_SWEEP_INTERVAL);
                loop {
                    interval.tick().await;
                    commands::throttle::run_budget_sweep(&budget_app).await;
                }
            });

            crate::browser_window::install_layout_events(app.handle(), &main_window);
            let resize_app = app.handle().clone();
            main_window.on_window_event(move |event| if let tauri::WindowEvent::Destroyed = event {
                browser_window::close_all_for_exit(&resize_app);
                permissions::native::release_all_pending(&resize_app);
                resize_app.state::<DownloadManager>().abort_all();
                // The history file has a writer thread of its own, which the
                // flush below does not cover.
                resize_app.state::<history::storage::HistoryState>().flush();
                atomic_file::Persister::global().flush();
            });

            let engine = Arc::new(AdblockEngine::empty());
            app.manage(engine.clone());
            app.manage(Arc::new(adblock::cname::CnameResolver::new()));

            #[cfg(feature = "translation")]
            {
                app.manage(Arc::new(translation::SegmentCache::new()));
                app.manage(TranslationState::default());
                tauri::async_runtime::spawn(translation::models::warm_catalogue());
            }

            let baseline_engine = engine.clone();
            tauri::async_runtime::spawn_blocking(move || {
                baseline_engine.replace_rules(&adblock::filter_lists::bundled_baseline());
                log::info!(
                    "bundled adblock baseline installed, blocked_count={}",
                    baseline_engine.blocked_count()
                );
            });

            let cache_dir = app
                .path()
                .app_cache_dir()
                .expect("no app cache dir available");
            let cookie_banners_at_startup = app
                .state::<SettingsState>()
                .settings
                .lock()
                .block_cookie_banners;
            tauri::async_runtime::spawn(async move {
                if let Some((tag, resources)) =
                    adblock::scriptlet_updates::load_cached(&cache_dir)
                {
                    engine.install_extra_resources(&resources);
                    log::info!("uBO scriptlets from release {tag} installed from cache");
                }
                let rules = adblock::combined_rules(&cache_dir, cookie_banners_at_startup).await;
                if rules.is_empty() {
                    adblock::refresh_scriptlets(&engine, &cache_dir).await;
                    return;
                }
                log::info!(
                    "loaded filter rules: {} trusted / {} untrusted bytes",
                    rules.trusted.len(),
                    rules.untrusted.len()
                );
                let install_engine = engine.clone();
                let install_dir = cache_dir.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    install_engine.replace_rules_cached(&rules, &install_dir);
                    log::info!(
                        "comprehensive adblock rules installed, blocked_count={}",
                        install_engine.blocked_count()
                    );
                })
                .await;
                // After the rules, not before: a first run's download should
                // not hold up blocking that works without it.
                adblock::refresh_scriptlets(&engine, &cache_dir).await;
            });

            {
                let app_handle = app.handle().clone();
                let cache_dir = app
                    .path()
                    .app_cache_dir()
                    .expect("no app cache dir available");
                tauri::async_runtime::spawn(async move {
                    const REFRESH_CHECK_INTERVAL: std::time::Duration =
                        std::time::Duration::from_secs(60 * 60);
                    let mut interval = tokio::time::interval(REFRESH_CHECK_INTERVAL);
                    interval.tick().await;
                    loop {
                        interval.tick().await;

                        if adblock::filter_lists::refresh_filter_rules(&cache_dir)
                            .await
                            .is_some()
                        {
                            adblock::rebuild_engine(&app_handle);
                            log::info!("adblock rules refreshed from the network");
                        }
                        {
                            let engine =
                                app_handle.state::<Arc<AdblockEngine>>().inner().clone();
                            adblock::refresh_scriptlets(&engine, &cache_dir).await;
                        }

                        let phishing_on = app_handle
                            .state::<SettingsState>()
                            .settings
                            .lock()
                            .phishing_protection_enabled;
                        if phishing_on {
                            if let Some(text) = security::refresh_threat_list(&cache_dir).await {
                                let threat_list =
                                    app_handle.state::<Arc<ThreatList>>().inner().clone();
                                let _ = tauri::async_runtime::spawn_blocking(move || {
                                    threat_list.replace_domains(&text);
                                    log::info!(
                                        "threat list refreshed: {} domains",
                                        threat_list.len()
                                    );
                                })
                                .await;
                            }
                        }
                    }
                });
            }

            let threat_list = Arc::new(ThreatList::empty());
            app.manage(threat_list.clone());
            let phishing_enabled_at_startup = app
                .state::<SettingsState>()
                .settings
                .lock()
                .phishing_protection_enabled;
            if phishing_enabled_at_startup {
                let cache_dir = app
                    .path()
                    .app_cache_dir()
                    .expect("no app cache dir available");
                tauri::async_runtime::spawn(async move {
                    let text = security::load_threat_list(&cache_dir).await;
                    if text.trim().is_empty() {
                        return;
                    }
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        threat_list.replace_domains(&text);
                        log::info!(
                            "phishing/malware threat list loaded: {} domains",
                            threat_list.len()
                        );
                    })
                    .await;
                });
            }

            match launch::parse(std::env::args()) {
                Some(launch::LaunchTarget::SiteApp(url)) => {
                    if let Ok(url) = tauri::Url::parse(&url) {
                        let _ = main_window.hide();
                        if let Err(e) = site_app::open(app.handle(), &url, None, true) {
                            log::error!("could not open {url} as an app: {e}");
                            let _ = main_window.show();
                        }
                    }
                }
                Some(launch::LaunchTarget::Page(url)) => {
                    *app.state::<BrowserState>().launch_url.lock() = Some(url);
                }
                None => {}
            }

            {
                use tauri_plugin_global_shortcut::{
                    Code, GlobalShortcutExt, Shortcut, ShortcutState,
                };

                let play_pause = Shortcut::new(None, Code::MediaPlayPause);
                let stop = Shortcut::new(None, Code::MediaStop);
                let shortcuts = app.global_shortcut();
                let handler_app = app.handle().clone();
                if let Err(e) =
                    shortcuts.on_shortcuts([play_pause, stop], move |_app, shortcut, event| {
                        if event.state() != ShortcutState::Pressed {
                            return;
                        }
                        match shortcut.key {
                            Code::MediaPlayPause => commands::media::toggle_media_key(&handler_app),
                            Code::MediaStop => commands::media::stop_media_key(&handler_app),
                            _ => {}
                        }
                    })
                {
                    log::warn!("media keys are unavailable: {e}");
                } else {
                    log::info!(
                        "media keys registered: play/pause={} stop={}",
                        shortcuts.is_registered(play_pause),
                        shortcuts.is_registered(stop)
                    );
                }
            }

            log::info!("startup: setup finished at {}ms", since_start_ms());

            Ok(())
        })
        .invoke_handler(move |invoke| {
            // Tauri's ACL has already checked the calling webview; for a tab,
            // this narrows it to the page the tab is showing (see ipc_scope).
            if let Err(message) =
                ipc_scope::check(invoke.message.command(), invoke.message.webview_ref())
            {
                log::warn!("ipc: {message}");
                invoke.resolver.reject(message);
                return true;
            }
            app_commands(invoke)
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
