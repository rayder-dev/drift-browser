//! Guards the untyped IPC surface.
//!
//! Nine commands are never called through the typed `src/lib/tauriApi.ts`
//! wrapper. They are invoked from JavaScript that Rust *generates* and
//! injects into page or plugin webviews — the suspension script, the
//! reader-mode extractor, and the plugin content/background bridges — where
//! `tauriApi.ts` isn't reachable because that code runs in a page's own
//! context, not the chrome document's.
//!
//! Those call sites are plain string literals inside Rust string constants,
//! so nothing checks them: renaming a `#[tauri::command]` compiles cleanly
//! and breaks the feature silently at runtime, and `tsc` cannot help because
//! there is no TypeScript involved. This test closes that gap by parsing the
//! injected scripts and asserting every command name they invoke is really
//! registered in `generate_handler!`.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

fn src_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

/// Command names passed to `generate_handler!` in lib.rs — across *every*
/// list, not just the first one.
///
/// lib.rs has two: the `page-bridge` plugin's (`page_bridge_plugin`, the
/// commands untrusted page context may call) and the main app's. Reading
/// only the first made both assertions below vacuous-in-reverse — every
/// ordinary app command looked "unregistered", so the test failed on a
/// perfectly healthy tree and stopped saying anything about the injected-JS
/// surface it exists to guard.
fn registered_commands() -> BTreeSet<String> {
    let lib = std::fs::read_to_string(src_dir().join("lib.rs")).expect("read lib.rs");
    let mut out = BTreeSet::new();
    for (idx, _) in lib.match_indices("generate_handler![") {
        let rest = &lib[idx + "generate_handler![".len()..];
        let mut depth = 1usize;
        let mut end = rest.len();
        for (offset, ch) in rest.char_indices() {
            match ch {
                '[' => depth += 1,
                ']' => {
                    depth -= 1;
                    if depth == 0 {
                        end = offset;
                        break;
                    }
                }
                _ => {}
            }
        }
        assert!(end < rest.len(), "generate_handler! list is closed");
        out.extend(
            rest[..end]
                .split(',')
                .map(|token| {
                    token
                        .lines()
                        .map(str::trim)
                        .rfind(|line| {
                            !line.is_empty() && !line.starts_with('#') && !line.starts_with("//")
                        })
                        .unwrap_or_default()
                        // A path-qualified entry (`commands::tabs::navigate_internal`)
                        // registers the function by its own name.
                        .rsplit("::")
                        .next()
                        .unwrap_or_default()
                        .to_string()
                })
                .filter(|token| !token.is_empty()),
        );
    }
    assert!(!out.is_empty(), "lib.rs has no generate_handler! list");
    out
}

/// Function names carrying `#[tauri::command]`, across the whole crate.
fn defined_commands() -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut stack = vec![src_dir()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).expect("read source dir").flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let text = std::fs::read_to_string(&path).expect("read source file");
            let mut lines = text.lines().peekable();
            while let Some(line) = lines.next() {
                let attr = line.trim();
                if attr != "#[tauri::command]"
                    && !(attr.starts_with("#[tauri::command(") && attr.ends_with(")]"))
                {
                    continue;
                }
                for candidate in lines.clone().take(16) {
                    let candidate = candidate.trim();
                    if candidate.is_empty() {
                        break;
                    }
                    let Some(rest) = candidate
                        .strip_prefix("pub async fn ")
                        .or_else(|| candidate.strip_prefix("pub fn "))
                    else {
                        continue;
                    };
                    let name: String = rest
                        .chars()
                        .take_while(|c| c.is_alphanumeric() || *c == '_')
                        .collect();
                    if !name.is_empty() {
                        out.insert(name);
                    }
                    break;
                }
            }
        }
    }
    out
}

/// Command names invoked from Rust-generated JavaScript, i.e. every
/// `invoke("name"` / `invoke('name'` occurrence in the crate's sources.
fn commands_invoked_from_injected_js() -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut stack = vec![src_dir()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).expect("read source dir").flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let text = std::fs::read_to_string(&path).expect("read source file");
            for (idx, _) in text.match_indices("invoke(") {
                let rest = &text[idx + "invoke(".len()..];
                let mut chars = rest.chars();
                let mut quote = chars.next();
                if quote == Some('\\') {
                    quote = chars.next();
                }
                let Some(q) = quote else { continue };
                if q != '"' && q != '\'' {
                    continue; // e.g. `invoke(cmd, args)` — a variable, not a literal
                }
                // A page-context call site names its command through the
                // plugin ACL (`plugin:page-bridge|save_tab_snapshot`);
                // chrome-context ones are bare. Keep whatever follows the
                // last `|`, so both shapes yield the command's real name
                // rather than the literal "plugin".
                let literal: String = chars.take_while(|c| *c != q).collect();
                let name = literal.rsplit('|').next().unwrap_or_default();
                let name: String = name
                    .chars()
                    .take_while(|c| c.is_alphanumeric() || *c == '_')
                    .collect();
                if !name.is_empty() {
                    out.insert(name);
                }
            }
        }
    }
    out
}

#[test]
fn every_command_is_registered_exactly_once() {
    let defined = defined_commands();
    let registered = registered_commands();

    let missing: Vec<_> = defined.difference(&registered).collect();
    assert!(
        missing.is_empty(),
        "these #[tauri::command] functions are not in generate_handler! and are \
         therefore unreachable from the frontend: {missing:?}"
    );

    let unknown: Vec<_> = registered.difference(&defined).collect();
    assert!(
        unknown.is_empty(),
        "generate_handler! lists names with no #[tauri::command] definition: {unknown:?}"
    );
}

#[test]
fn injected_javascript_only_invokes_real_commands() {
    let registered = registered_commands();
    let invoked = commands_invoked_from_injected_js();

    assert!(
        !invoked.is_empty(),
        "found no invoke(\"...\") call sites — the scanner is broken, not the code"
    );

    let unknown: Vec<_> = invoked.difference(&registered).collect();
    assert!(
        unknown.is_empty(),
        "Rust-generated JavaScript invokes commands that are not registered: {unknown:?}. \
         These call sites are plain strings, so a renamed command breaks them silently \
         at runtime with nothing failing at compile time."
    );
}

/// The specific commands that exist *only* for the injected-JS surface.
/// Pinned by name so that deleting one without removing its call site — or
/// renaming one and updating only the Rust side — fails here.
#[test]
fn untyped_bridge_commands_are_present() {
    let registered = registered_commands();
    for name in [
        "report_tab_audio",
        "report_tab_dirty",
        "save_tab_snapshot",
        "reading_mode_extract",
        "plugin_bridge_send",
    ] {
        assert!(
            registered.contains(name),
            "{name} is invoked from injected JavaScript but is no longer registered"
        );
    }
}
