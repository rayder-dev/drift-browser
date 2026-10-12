//! Themes that come from outside the browser: a folder with a `theme.json`
//! (colours, name, description), a `scene.svg` drawn behind the New Tab page and
//! an optional picture for the preview card.
//!
//! A theme is somebody else's file, so nothing in it is trusted to be what it
//! says:
//!
//! * the manifest is checked field by field (see [`ThemeManifest::validate`]),
//!   and its file names must be plain names, never paths;
//! * the scene is shown only through an `<img>` (see `commands::themes`), where
//!   an SVG cannot run script or fetch anything -- and is *also* refused here if
//!   it asks for either, so a theme that tries is not installed at all;
//! * every size is capped, and so is the number of themes.
//!
//! Installed themes live in `<profile>/themes/<id>/`. There is no registry
//! file: the list is whatever valid themes are in that directory, so a theme is
//! removed by deleting its folder and cannot be left half-listed.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// A scene is a drawing, not a video: a few hundred kilobytes is generous.
pub const MAX_SCENE_BYTES: u64 = 3 * 1024 * 1024;
/// The preview picture is only ever shown as a card thumbnail.
pub const MAX_PREVIEW_BYTES: u64 = 8 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 64 * 1024;
const MAX_INSTALLED: usize = 40;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Palette {
    pub panel: String,
    pub text: String,
    pub accent: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Localized {
    pub en: String,
    pub ru: String,
}

/// An accent that applies between two times of day (`from` inclusive, `to`
/// exclusive, either may wrap past midnight).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AccentWindow {
    pub from: String,
    pub to: String,
    pub accent: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeManifest {
    pub format: u32,
    pub id: String,
    pub name: Localized,
    pub description: Localized,
    /// `"dark"` or `"light"`: what the engine's own controls are drawn in.
    pub mode: String,
    pub palette: Palette,
    #[serde(default)]
    pub accent_by_time: Vec<AccentWindow>,
    /// What moves in the scene, for the card ("fog drifts sideways").
    #[serde(default)]
    pub motion: Vec<Localized>,
    #[serde(default)]
    pub scene: Option<String>,
    #[serde(default)]
    pub wallpaper: Option<String>,
}

fn is_hex(color: &str) -> bool {
    color.len() == 7 && color.starts_with('#') && color[1..].chars().all(|c| c.is_ascii_hexdigit())
}

fn is_clock(time: &str) -> bool {
    let Some((h, m)) = time.split_once(':') else { return false };
    matches!((h.parse::<u32>(), m.parse::<u32>()), (Ok(h), Ok(m)) if h < 24 && m < 60) && time.len() == 5
}

fn is_theme_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    (1..=40).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

fn text_ok(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= max && !text.chars().any(char::is_control)
}

impl ThemeManifest {
    pub fn validate(&self) -> Result<(), String> {
        if self.format != 1 {
            return Err("This theme is written for a different version of the theme format.".into());
        }
        if !is_theme_id(&self.id) {
            return Err("A theme's id may only hold lowercase letters, digits and dashes.".into());
        }
        for (what, value, max) in [
            ("name", &self.name.en, 60),
            ("name", &self.name.ru, 60),
            ("description", &self.description.en, 300),
            ("description", &self.description.ru, 300),
        ] {
            if !text_ok(value, max) {
                return Err(format!("The theme's {what} is empty, too long or has control characters."));
            }
        }
        if self.mode != "dark" && self.mode != "light" {
            return Err("A theme's mode must be \"dark\" or \"light\".".into());
        }
        for color in [&self.palette.panel, &self.palette.text, &self.palette.accent] {
            if !is_hex(color) {
                return Err(format!("\"{color}\" is not a colour written as #rrggbb."));
            }
        }
        if self.accent_by_time.len() > 8 {
            return Err("A theme may change its accent at most eight times a day.".into());
        }
        for window in &self.accent_by_time {
            if !is_clock(&window.from) || !is_clock(&window.to) || !is_hex(&window.accent) {
                return Err("An accent window needs times as HH:MM and a colour as #rrggbb.".into());
            }
        }
        if self.motion.len() > 12 || self.motion.iter().any(|m| !text_ok(&m.en, 80) || !text_ok(&m.ru, 80)) {
            return Err("The list of what moves is too long or has an unusable line.".into());
        }
        for file in [&self.scene, &self.wallpaper].into_iter().flatten() {
            if !crate::safe_name::is_plain_file_name(file) {
                return Err(format!("\"{file}\" is not a plain file name."));
            }
        }
        Ok(())
    }
}

/// Whether an SVG may be installed: no script, no foreign content, nothing
/// that reaches the network or the disk.
///
/// Shown through an `<img>` none of that would run anyway; refusing it is so a
/// theme that tries is turned away at the door rather than quietly tolerated,
/// and so the file is still safe if it is ever drawn some other way.
pub fn svg_is_safe(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    if !lower.contains("<svg") {
        return false;
    }
    const FORBIDDEN: &[&str] = &[
        "<script",
        "<foreignobject",
        "<iframe",
        "<embed",
        "<object",
        "<!entity",
        "javascript:",
        "@import",
        "href=\"http",
        "href='http",
        "href=\"//",
        "href='//",
        "href=\"file",
        "href='file",
        "url(http",
        "url(\"http",
        "url('http",
        "url(//",
        "url(file",
    ];
    // An event handler is an attribute, so "on…=" after whitespace or a quote.
    let has_handler = lower.match_indices("on").any(|(i, _)| {
        let before = lower[..i].chars().next_back();
        let after = &lower[i + 2..];
        let name_len = after.chars().take_while(|c| c.is_ascii_alphabetic()).count();
        matches!(before, Some(c) if c.is_whitespace() || c == '"' || c == '\'')
            && name_len > 0
            && after[name_len..].trim_start().starts_with('=')
    });
    !has_handler && !FORBIDDEN.iter().any(|bad| lower.contains(bad))
}

fn read_capped(path: &Path, max: u64) -> Result<Vec<u8>, String> {
    let size = std::fs::metadata(path)
        .map_err(|e| format!("Couldn’t read {}: {e}", path.display()))?
        .len();
    if size > max {
        return Err(format!(
            "{} is {} KB; a theme file may be at most {} KB.",
            path.file_name().and_then(|n| n.to_str()).unwrap_or("A file"),
            size / 1024,
            max / 1024
        ));
    }
    std::fs::read(path).map_err(|e| format!("Couldn’t read {}: {e}", path.display()))
}

/// What is read out of a theme folder before anything is copied.
struct Candidate {
    manifest: ThemeManifest,
    scene: Option<String>,
    preview: Option<Vec<u8>>,
}

fn read_candidate(dir: &Path) -> Result<Candidate, String> {
    let raw = read_capped(&dir.join("theme.json"), MAX_MANIFEST_BYTES)
        .map_err(|_| "That folder has no theme.json.".to_string())?;
    let text = String::from_utf8(raw).map_err(|_| "theme.json is not UTF-8 text.".to_string())?;
    let manifest: ThemeManifest =
        serde_json::from_str(crate::atomic_file::strip_bom(&text)).map_err(|e| format!("theme.json is not valid: {e}"))?;
    manifest.validate()?;

    let scene = match &manifest.scene {
        Some(name) => {
            let bytes = read_capped(&dir.join(name), MAX_SCENE_BYTES)?;
            let svg = String::from_utf8(bytes).map_err(|_| format!("{name} is not text."))?;
            if !svg_is_safe(&svg) {
                return Err(format!("{name} is not a plain picture: it has script, embedded pages or links to other places."));
            }
            Some(svg)
        }
        None => None,
    };
    let preview = match &manifest.wallpaper {
        Some(name) => {
            let bytes = read_capped(&dir.join(name), MAX_PREVIEW_BYTES)?;
            if crate::images::sniff_image(&bytes).is_none() {
                return Err(format!("{name} is not a PNG, JPEG, GIF or WebP picture."));
            }
            Some(bytes)
        }
        None => None,
    };
    Ok(Candidate { manifest, scene, preview })
}

pub struct ThemesState {
    dir: PathBuf,
}

impl ThemesState {
    /// `profile_dir/themes`.
    pub fn new(profile_dir: &Path) -> Self {
        ThemesState { dir: profile_dir.join("themes") }
    }

    fn theme_dir(&self, id: &str) -> Option<PathBuf> {
        is_theme_id(id).then(|| self.dir.join(id))
    }

    /// Every installed theme that is still valid, by id. A folder that was
    /// edited into something invalid, or is not a theme at all, is skipped.
    pub fn list(&self) -> Vec<ThemeManifest> {
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return Vec::new() };
        let mut found: Vec<ThemeManifest> = entries
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                let raw = read_capped(&e.path().join("theme.json"), MAX_MANIFEST_BYTES).ok()?;
                let manifest: ThemeManifest =
                    serde_json::from_str(crate::atomic_file::strip_bom(&String::from_utf8(raw).ok()?)).ok()?;
                (manifest.validate().is_ok() && manifest.id == name).then_some(manifest)
            })
            .collect();
        found.sort_by(|a, b| a.id.cmp(&b.id));
        found
    }

    pub fn get(&self, id: &str) -> Option<ThemeManifest> {
        self.list().into_iter().find(|m| m.id == id)
    }

    /// Checks the folder `source` and copies its theme in, replacing an
    /// installed theme of the same id.
    pub fn install(&self, source: &Path) -> Result<ThemeManifest, String> {
        let candidate = read_candidate(source)?;
        let id = candidate.manifest.id.clone();
        let target = self.theme_dir(&id).ok_or("That theme's id cannot be used.")?;
        if !target.exists() && self.list().len() >= MAX_INSTALLED {
            return Err(format!("Only {MAX_INSTALLED} themes can be installed; remove one first."));
        }

        // Built beside the target and moved into place, so an interruption
        // leaves either the old theme or the new one, never half of each.
        let staging = self.dir.join(format!(".{id}.new"));
        let _ = std::fs::remove_dir_all(&staging);
        std::fs::create_dir_all(&staging).map_err(|e| format!("Couldn’t create the theme folder: {e}"))?;
        let write = || -> Result<(), String> {
            let manifest_json = serde_json::to_string_pretty(&candidate.manifest).map_err(|e| e.to_string())?;
            std::fs::write(staging.join("theme.json"), manifest_json).map_err(|e| e.to_string())?;
            if let (Some(name), Some(svg)) = (&candidate.manifest.scene, &candidate.scene) {
                std::fs::write(staging.join(name), svg).map_err(|e| e.to_string())?;
            }
            if let (Some(name), Some(bytes)) = (&candidate.manifest.wallpaper, &candidate.preview) {
                std::fs::write(staging.join(name), bytes).map_err(|e| e.to_string())?;
            }
            Ok(())
        };
        if let Err(e) = write() {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(format!("Couldn’t save the theme: {e}"));
        }
        let _ = std::fs::remove_dir_all(&target);
        if let Err(e) = std::fs::rename(&staging, &target) {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(format!("Couldn’t save the theme: {e}"));
        }
        Ok(candidate.manifest)
    }

    pub fn remove(&self, id: &str) -> bool {
        match self.theme_dir(id) {
            Some(dir) if dir.is_dir() => std::fs::remove_dir_all(dir).is_ok(),
            _ => false,
        }
    }

    /// The scene as a `data:` URL, checked again on the way out: the file sits
    /// in a folder other programs can write to.
    pub fn scene_data_url(&self, id: &str) -> Option<String> {
        let manifest = self.get(id)?;
        let name = manifest.scene?;
        let bytes = read_capped(&self.theme_dir(id)?.join(name), MAX_SCENE_BYTES).ok()?;
        let svg = String::from_utf8(bytes).ok()?;
        svg_is_safe(&svg).then(|| to_data_url("image/svg+xml", svg.as_bytes()))
    }

    /// The card's picture: the wallpaper if the theme has one, else the scene.
    pub fn preview_data_url(&self, id: &str) -> Option<String> {
        let manifest = self.get(id)?;
        if let Some(name) = manifest.wallpaper {
            let bytes = read_capped(&self.theme_dir(id)?.join(name), MAX_PREVIEW_BYTES).ok()?;
            let mime = crate::images::sniff_image(&bytes)?;
            return Some(to_data_url(mime, &bytes));
        }
        self.scene_data_url(id)
    }
}

fn to_data_url(mime: &str, bytes: &[u8]) -> String {
    use base64::Engine as _;
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.a{animation:x 1s}</style><rect class="a" width="10" height="10" fill="#123456"/></svg>"##;

    fn manifest_json(id: &str) -> String {
        format!(
            r##"{{"format":1,"id":"{id}","name":{{"en":"Night","ru":"Ночь"}},"description":{{"en":"Dark.","ru":"Тёмная."}},"mode":"dark","palette":{{"panel":"#0e1d16","text":"#d9e9de","accent":"#7fd1a0"}},"scene":"scene.svg"}}"##
        )
    }

    fn folder(id: &str, svg: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("theme.json"), manifest_json(id)).unwrap();
        std::fs::write(dir.path().join("scene.svg"), svg).unwrap();
        dir
    }

    #[test]
    fn a_plain_animated_drawing_is_safe() {
        assert!(svg_is_safe(SVG));
    }

    #[test]
    fn script_pages_and_links_out_are_not() {
        for bad in [
            r#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div/></foreignObject></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg" onload="x()"></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg"><rect onclick = "x()"/></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg"><image href="http://evil.test/a.png"/></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="https://evil.test/a.png"/></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(http://evil.test/x)"/></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg"><style>@import 'x.css';</style></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"/></svg>"#,
            "not an svg at all",
        ] {
            assert!(!svg_is_safe(bad), "{bad}");
        }
    }

    #[test]
    fn a_word_that_merely_contains_on_is_not_a_handler() {
        assert!(svg_is_safe(r#"<svg xmlns="http://www.w3.org/2000/svg"><g class="motion"><text>Station = 5</text></g></svg>"#));
    }

    #[test]
    fn the_manifest_is_checked_field_by_field() {
        let good: ThemeManifest = serde_json::from_str(&manifest_json("night-forest")).unwrap();
        assert!(good.validate().is_ok());
        let mut bad = good.clone();
        bad.id = "../x".into();
        assert!(bad.validate().is_err());
        let mut bad = good.clone();
        bad.palette.accent = "red".into();
        assert!(bad.validate().is_err());
        let mut bad = good.clone();
        bad.mode = "sepia".into();
        assert!(bad.validate().is_err());
        let mut bad = good.clone();
        bad.scene = Some("../scene.svg".into());
        assert!(bad.validate().is_err());
        let mut bad = good.clone();
        bad.format = 2;
        assert!(bad.validate().is_err());
        let mut bad = good;
        bad.accent_by_time = vec![AccentWindow { from: "25:00".into(), to: "05:00".into(), accent: "#ffffff".into() }];
        assert!(bad.validate().is_err());
    }

    #[test]
    fn installing_copies_a_theme_and_lists_it() {
        let profile = tempfile::tempdir().unwrap();
        let state = ThemesState::new(profile.path());
        let source = folder("night-forest", SVG);
        let installed = state.install(source.path()).unwrap();
        assert_eq!(installed.id, "night-forest");
        assert_eq!(state.list().len(), 1);
        assert!(state.scene_data_url("night-forest").unwrap().starts_with("data:image/svg+xml;base64,"));
        assert!(state.remove("night-forest"));
        assert!(state.list().is_empty());
    }

    #[test]
    fn a_theme_with_a_script_in_its_scene_is_refused() {
        let profile = tempfile::tempdir().unwrap();
        let state = ThemesState::new(profile.path());
        let source = folder("evil", r#"<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>"#);
        assert!(state.install(source.path()).is_err());
        assert!(state.list().is_empty());
    }

    #[test]
    fn a_scene_edited_after_install_is_not_served() {
        let profile = tempfile::tempdir().unwrap();
        let state = ThemesState::new(profile.path());
        state.install(folder("quiet", SVG).path()).unwrap();
        std::fs::write(
            profile.path().join("themes/quiet/scene.svg"),
            r#"<svg xmlns="http://www.w3.org/2000/svg" onload="x()"></svg>"#,
        )
        .unwrap();
        assert!(state.scene_data_url("quiet").is_none());
    }

    #[test]
    fn an_id_cannot_leave_the_themes_folder() {
        let profile = tempfile::tempdir().unwrap();
        let state = ThemesState::new(profile.path());
        assert!(!state.remove(".."));
        assert!(!state.remove("../plugins"));
        assert!(state.scene_data_url("..").is_none());
    }

    #[test]
    fn a_reinstall_replaces_the_old_copy() {
        let profile = tempfile::tempdir().unwrap();
        let state = ThemesState::new(profile.path());
        state.install(folder("same", SVG).path()).unwrap();
        let newer = folder("same", &SVG.replace("#123456", "#abcdef"));
        state.install(newer.path()).unwrap();
        assert_eq!(state.list().len(), 1);
        let url = state.scene_data_url("same").unwrap();
        assert_ne!(url, to_data_url("image/svg+xml", SVG.as_bytes()));
    }
}
