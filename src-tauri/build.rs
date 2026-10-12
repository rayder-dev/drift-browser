/// Builds and links the Marian/bergamot translation engine.
///
/// Only under the `translation` feature: the engine needs a prebuilt bergamot
/// tree (see third_party/bergamot/README.md), which a plain checkout does not
/// have and which takes ~15 minutes to produce. Without the feature the
/// browser builds exactly as before and no translation code is compiled in.
///
/// The bergamot tree is located through two environment variables rather than
/// guessed, because there is no sane default: it lives outside the project (a
/// deep path breaks the build on Windows -- MAX_PATH) and its location is a
/// property of the machine, not the repository.
#[cfg(feature = "translation")]
fn build_translation_engine() {
    use std::path::PathBuf;

    println!("cargo:rerun-if-env-changed=BERGAMOT_SRC");
    println!("cargo:rerun-if-env-changed=BERGAMOT_BUILD");
    println!("cargo:rerun-if-changed=third_party/bergamot/engine");

    let src = std::env::var("BERGAMOT_SRC").unwrap_or_else(|_| {
        panic!(
            "BERGAMOT_SRC is not set. Build the engine with \
             third_party/bergamot/fetch-and-build.ps1, then set BERGAMOT_SRC and \
             BERGAMOT_BUILD to its source and build directories."
        )
    });
    let build = std::env::var("BERGAMOT_BUILD")
        .unwrap_or_else(|_| panic!("BERGAMOT_BUILD is not set (see BERGAMOT_SRC above)"));

    let bergamot_lib = PathBuf::from(&build).join("src/translator/Release/bergamot-translator.lib");
    if !bergamot_lib.exists() {
        panic!(
            "bergamot-translator.lib not found at {}. Run fetch-and-build.ps1 first.",
            bergamot_lib.display()
        );
    }

    if std::env::var_os("CMAKE").is_none() && which_on_path("cmake.exe").is_none() {
        if let Some(path) = cmake_in_visual_studio() {
            std::env::set_var("CMAKE", path);
        }
    }

    let mut config = cmake::Config::new("third_party/bergamot/engine");
    config
        .define("BERGAMOT_SRC", &src)
        .define("BERGAMOT_BUILD", &build)
        .profile("Release")
        .build_target("translation_engine");

    if std::env::var_os("CMAKE_GENERATOR").is_none() {
        if let Some(generator) = visual_studio_generator() {
            config.generator(generator);
        }
    }

    let dst = config.build();

    println!(
        "cargo:rustc-link-search=native={}",
        dst.join("build/Release").display()
    );
    println!("cargo:rustc-link-lib=static=translation_engine");

    let link_libs = dst.join("build/link_libs.txt");
    let listed = std::fs::read_to_string(&link_libs)
        .unwrap_or_else(|e| panic!("could not read {}: {e}", link_libs.display()));
    for line in listed.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if line.ends_with(".lib") {
            println!("cargo:rustc-link-arg={line}");
        } else {
            println!("cargo:rustc-link-lib=dylib={line}");
        }
    }
}

/// CMake generator name for the installed Visual Studio, e.g.
/// "Visual Studio 17 2022".
#[cfg(feature = "translation")]
fn visual_studio_generator() -> Option<String> {
    use std::path::PathBuf;
    use std::process::Command;

    let program_files_x86 = std::env::var_os("ProgramFiles(x86)")?;
    let vswhere =
        PathBuf::from(program_files_x86).join("Microsoft Visual Studio/Installer/vswhere.exe");
    if !vswhere.is_file() {
        return None;
    }
    let output = Command::new(&vswhere)
        .args([
            "-latest",
            "-products",
            "*",
            "-property",
            "installationVersion",
        ])
        .output()
        .ok()?;
    let version = String::from_utf8_lossy(&output.stdout);
    let major: u32 = version.trim().split('.').next()?.parse().ok()?;
    let year = match major {
        15 => "2017",
        16 => "2019",
        17 => "2022",
        18 => "2026",
        _ => return None,
    };
    Some(format!("Visual Studio {major} {year}"))
}

/// First match for `name` on PATH, if any.
#[cfg(feature = "translation")]
fn which_on_path(name: &str) -> Option<std::path::PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

/// CMake as shipped inside a Visual Studio / Build Tools installation.
///
/// Located through vswhere rather than hardcoded, since the install path
/// differs between Community, Professional and Build Tools, and between
/// versions.
#[cfg(feature = "translation")]
fn cmake_in_visual_studio() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    use std::process::Command;

    let program_files_x86 = std::env::var_os("ProgramFiles(x86)")?;
    let vswhere =
        PathBuf::from(program_files_x86).join("Microsoft Visual Studio/Installer/vswhere.exe");
    if !vswhere.is_file() {
        return None;
    }

    let output = Command::new(&vswhere)
        .args(["-latest", "-products", "*", "-property", "installationPath"])
        .output()
        .ok()?;
    let install = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if install.is_empty() {
        return None;
    }

    let candidate = PathBuf::from(install)
        .join("Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe");
    candidate.is_file().then_some(candidate)
}

#[cfg(not(feature = "translation"))]
fn build_translation_engine() {}

/// Every command in lib.rs's app `generate_handler!`, for the app ACL manifest.
///
/// Declaring these is what turns on Tauri's ACL for the app's own commands:
/// without an app manifest, a command invoked from a local page (anything
/// on tauri.localhost) skips the ACL entirely, so every internal page and
/// every plugin background webview could call all of them. With it, a
/// command runs only where a capability grants its `allow-<name>` permission
/// (see capabilities/). A command missing from this list has no permission to
/// grant and is refused everywhere -- `lib.rs`'s `app_manifest_lists_every_command`
/// test catches that.
const APP_COMMANDS: &[&str] = &[
    "add_bookmark",
    "add_new_tab_shortcut",
    "cancel_download",
    "capture_full_page_screenshot",
    "capture_screenshot",
    "check_bookmark_links",
    "check_for_update",
    "chrome_ready",
    "clear_adblock_stats",
    "clear_browsing_data",
    "clear_downloads",
    "clear_find",
    "clear_history",
    "clear_newtab_wallpaper",
    "clear_page_text_index",
    "clear_profile_avatar",
    "clear_session",
    "clear_site_cookies",
    "clear_site_data",
    "clear_split_panes",
    "clear_translation_cache",
    "close_reading_mode",
    "close_tab",
    "create_bookmark_folder",
    "create_profile",
    "create_site_app_shortcut",
    "create_suspended_tab",
    "create_tab",
    "delete_bookmark_folder",
    "delete_site_cookie",
    "export_bookmarks",
    "export_history",
    "export_profile_backup",
    "find_in_page",
    "find_next",
    "expect_http_fallback",
    "find_prev",
    "get_active_profile",
    "get_adblock_site_stats",
    "get_blocked_count",
    "get_bookmark_folders",
    "get_bookmarks",
    "get_downloads",
    "get_tab_media",
    "get_hidden_lock_status",
    "get_history",
    "get_last_session",
    "get_new_tab_shortcuts",
    "get_newtab_wallpaper",
    "get_page_feeds",
    "get_permission",
    "get_profile_avatar",
    "get_settings",
    "get_suggestions",
    "get_sync_status",
    "get_tab_auto_reload",
    "get_tab_blocked_count",
    "get_tab_blocked_hosts",
    "get_tab_media_settings",
    "get_tab_memory",
    "end_tab_process",
    "get_throttled_tabs",
    "get_ui_language",
    "reset_hidden_bookmarks",
    "navigate_internal",
    "set_page_theme",
    "get_zoom",
    "go_back",
    "go_forward",
    "hide_overlay",
    "import_bookmarks",
    "import_from_browser",
    "import_history",
    "inspect_profile_backup",
    "install_available_plugin",
    "install_plugin",
    "install_update",
    "is_article_saved",
    "list_all_permissions",
    "list_audible_tabs",
    "list_available_plugins",
    "list_import_sources",
    "list_permissions",
    "list_plugin_ui",
    "list_plugins",
    "list_profiles",
    "list_recently_closed",
    "list_saved_articles",
    "list_site_cookies",
    "list_site_data",
    "list_tab_groups",
    "list_translation_models",
    "lock_hidden_bookmarks",
    "make_default_browser",
    "navigate_to",
    "open_reading_mode",
    "open_site_as_app",
    "pause_download",
    "pick_download_dir",
    "pick_sync_folder",
    "plan_translation",
    "plugin_bookmark_folders_get",
    "plugin_bookmarks_add",
    "plugin_bookmarks_get",
    "plugin_bookmarks_remove",
    "plugin_bookmarks_rename",
    "plugin_bridge_reply",
    "plugin_close_popup",
    "plugin_downloads_control",
    "plugin_downloads_list",
    "plugin_frontend_reply",
    "plugin_get_tabs",
    "plugin_history_remove",
    "plugin_history_search",
    "plugin_legacy_stashes",
    "plugin_notify",
    "plugin_open_page",
    "plugin_open_popup",
    "plugin_page_info",
    "plugin_page_send",
    "plugin_page_storage_get",
    "plugin_set_button",
    "plugin_set_palette_items",
    "plugin_storage_get",
    "plugin_storage_set",
    "plugin_tabs_close",
    "plugin_tabs_open",
    "plugin_tabs_snapshot",
    "print_to_pdf",
    "profile_backup_summary",
    "release_tab_throttle",
    "reload",
    "remove_all_permissions_for_origin",
    "remove_bookmark",
    "remove_bookmarks",
    "remove_download",
    "remove_history_entry",
    "remove_history_visit",
    "remove_new_tab_shortcut",
    "remove_permission",
    "remove_profile",
    "remove_saved_article",
    "remove_translation_model",
    "rename_bookmark",
    "rename_bookmark_folder",
    "rename_profile",
    "reopen_closed_tab",
    "request_picture_in_picture",
    "request_site_force_dark_state",
    "request_site_storage_clear",
    "request_site_storage_estimate",
    "request_thumbnail",
    "reset_tab_to_newtab",
    "reset_zoom",
    "list_themes",
    "pick_and_install_theme",
    "remove_theme",
    "get_theme_scene",
    "get_theme_preview",
    "resize_overlay",
    "respond_to_permission",
    "restore_newtab_wallpaper",
    "restore_profile_avatar",
    "restore_profile_backup",
    "probe_media",
    "resume_download",
    "resume_tab",
    "revert_translation",
    "run_bookmarklet",
    "run_plugin_command",
    "save_article",
    "save_screenshot",
    "save_session",
    "save_site_cookie",
    "save_tab_groups",
    "save_window_geometry",
    "minimize_window",
    "search_page_text",
    "set_bookmark_folder",
    "set_bookmark_folder_hidden",
    "set_bookmarks_hidden",
    "set_content_overlay",
    "set_hidden_lock_password",
    "set_insight_panel_open",
    "set_newtab_wallpaper",
    "set_newtab_wallpaper_position",
    "set_permission",
    "set_plugin_enabled",
    "set_profile_avatar",
    "set_profile_avatar_position",
    "set_split_panes",
    "set_tab_auto_reload",
    "set_tab_muted",
    "set_tab_pinned",
    "set_tab_playback_rate",
    "set_tab_playing",
    "set_tab_suspension_disabled",
    "set_tab_volume",
    "set_webview_visible",
    "set_zoom",
    "show_download_in_folder",
    "start_media_download",
    "show_overlay",
    "show_print_ui",
    "stash_screenshot",
    "stop",
    "suspend_tab",
    "switch_profile",
    "session_flushed",
    "switch_tab",
    "insight_open_devtools",
    "cdp_send",
    "cdp_listen",
    "cdp_unlisten",
    "insight_heap_snapshot",
    "insight_start_resize",
    "hard_reload",
    "answer_page_dialog",
    "save_page_as",
    "read_clipboard_text",
    "open_new_window",
    "detach_tab",
    "list_window_tabs",
    "sync_now",
    "take_launch_url",
    "take_pending_screenshot",
    "toggle_site_force_dark",
    "translate_page",
    "translate_text",
    "translation_cache_stats",
    "uninstall_plugin",
    "unlock_hidden_bookmarks",
    "get_app_lock_status",
    "unlock_app",
    "set_app_lock_password",
    "update_saved_article_note",
    "update_settings",
];

fn main() {
    build_translation_engine();

    println!("cargo:rerun-if-changed=../dist");

    let attributes = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS))
        .plugin(
            "page-bridge",
            tauri_build::InlinedPlugin::new()
                .commands(&[
                    "reading_mode_extract",
                    // Registered in the page-bridge handler but missing here, so
                    // every page's call was refused by the ACL: full-text history
                    // indexing, RSS feed detection and the site storage figure
                    // silently never worked.
                    "index_page_text",
                    "report_page_feeds",
                    "report_storage_estimate",
                    "plugin_bridge_send",
                    "bypass_threat_warning",
                    "bypass_filter_block",
                    "report_tab_audio",
                    "report_tab_dirty",
                    "save_tab_snapshot",
                    "pip_left",
                    "report_site_force_dark",
                    "pip_start_drag",
                    "pip_accent",
                    "pip_opening",
                    "pip_frame_allowed",
                    "pip_failed",
                    "report_video_ad",
                    "request_selection_translation",
                ])
                .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
        );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
