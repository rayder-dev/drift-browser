//! Pictures the user hands the browser: a profile avatar, a New Tab
//! wallpaper.
//!
//! Both are the same job — take a file the user picked, keep a copy in the
//! profile, and hand it back to a webview later — so both go through here.
//!
//! ## Why a copy rather than a path
//!
//! Remembering "the wallpaper is `D:\photos\holiday.jpg`" works until the
//! photo is renamed, moved to a phone, or lived on a memory card. A browser
//! whose New Tab page is blank because a folder was tidied has broken
//! something the user thought they had set. Copying costs a few megabytes
//! once and never breaks.
//!
//! ## Why a data URL rather than a file URL
//!
//! The pages are served from `http://tauri.localhost`, which cannot read
//! `file://`. The alternative is Tauri's asset protocol with a scope wide
//! enough to reach the profile directory — a permanent hole in the sandbox
//! for two images. Reading the file in Rust and returning a data URL keeps
//! the webview's reach exactly where it was.

use std::path::{Path, PathBuf};

use base64::Engine;
use serde::Serialize;

/// Which part of a picture to keep in view, as a percentage along each axis.
///
/// Both the New Tab wallpaper and a profile avatar are shown "cover": scaled
/// until they fill a frame of a different shape, with the overflow cropped
/// away. Something has to decide which overflow goes — and the browser used
/// to always answer "the edges", which is right for a landscape and wrong
/// for every photograph with a person standing off to one side.
///
/// The numbers mean exactly what CSS means by them, because that is where
/// they end up: 0 pins the left or top edge, 100 the right or bottom, 50 is
/// the centre this used to be stuck at. Nothing is done to the picture
/// itself — the file the user picked is still the file we kept.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Focus {
    pub x: f32,
    pub y: f32,
}

impl Default for Focus {
    fn default() -> Self {
        Focus { x: 50.0, y: 50.0 }
    }
}

impl Focus {
    /// Inside the frame, and a number. Percentages arrive from the chrome,
    /// which is ours — but a NaN reaching CSS silently disables the rule and
    /// leaves a picture that cannot be put back where it was without
    /// re-choosing it.
    fn clamped(self) -> Focus {
        fn ok(value: f32) -> f32 {
            if value.is_finite() {
                value.clamp(0.0, 100.0)
            } else {
                50.0
            }
        }
        Focus {
            x: ok(self.x),
            y: ok(self.y),
        }
    }
}

/// The largest picture we will take. Generous for a photograph, small
/// enough that the data URL doesn't stall the page that renders it — the
/// whole thing crosses the IPC boundary as text, roughly a third larger
/// than the file.
const MAX_BYTES: u64 = 12 * 1024 * 1024;

/// What the file actually is, from its leading bytes rather than its name.
///
/// A `.png` that is really something else is not a picture, and the browser
/// should not turn an arbitrary file into a data URL because its extension
/// was flattering. Returns the MIME type to label the data URL with.
fn sniff(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() > 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

/// `sniff` for other modules that take a picture from a file they were handed
/// (a theme's preview), and judge it by its bytes just the same.
pub(crate) fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    sniff(bytes)
}

/// Where the picture that `store` displaced is kept, so `restore` can put it
/// back.
///
/// A separate stem rather than an extra extension: the sidecars are derived
/// with `with_extension`, so `wallpaper.bak` would want `wallpaper.pos` —
/// the live picture's own sidecar — as its position file.
fn previous_of(image: &Path) -> PathBuf {
    let stem = image
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image");
    let extension = image.extension().and_then(|s| s.to_str()).unwrap_or("img");
    image.with_file_name(format!("{stem}-previous.{extension}"))
}

/// Moves a picture and both its sidecars, leaving nothing of the source
/// behind — including sidecars the destination had and the source doesn't,
/// which would otherwise describe the wrong picture.
fn move_image(from: &Path, to: &Path) {
    for extension in ["type", "pos"] {
        let (from, to) = (from.with_extension(extension), to.with_extension(extension));
        let _ = std::fs::remove_file(&to);
        let _ = std::fs::rename(&from, &to);
    }
    let _ = std::fs::remove_file(to);
    let _ = std::fs::rename(from, to);
}

/// Copies a picked image into the profile, replacing whatever was there.
///
/// The stored file keeps a fixed name (`destination`) regardless of what it
/// was called, so nothing downstream has to search a directory or parse a
/// name; the format is remembered in a sibling `.type` file, because the
/// bytes are what matter and the extension was never trustworthy.
///
/// Whatever was there is set aside rather than overwritten, so `restore` can
/// undo this. Choosing a picture drops the user straight into framing it,
/// and Cancel there has to mean "I didn't want this picture after all" —
/// which it cannot, if the one it replaced is already gone.
pub fn store(source: &Path, destination: &Path) -> Result<(), String> {
    let size = std::fs::metadata(source)
        .map_err(|e| format!("Couldn’t read that file: {e}"))?
        .len();
    if size > MAX_BYTES {
        return Err(format!(
            "That image is {} MB. The limit is {} MB.",
            size / 1_000_000,
            MAX_BYTES / 1_000_000
        ));
    }
    let bytes = std::fs::read(source).map_err(|e| format!("Couldn’t read that file: {e}"))?;
    let mime = sniff(&bytes).ok_or_else(|| {
        "That doesn’t look like a picture. PNG, JPEG, GIF and WebP work.".to_string()
    })?;

    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Couldn’t save the image: {e}"))?;
    }
    move_image(destination, &previous_of(destination));
    let written = std::fs::write(destination, &bytes)
        .and_then(|()| std::fs::write(destination.with_extension("type"), mime));
    if let Err(e) = written {
        restore(destination);
        return Err(format!("Couldn’t save the image: {e}"));
    }
    let _ = std::fs::remove_file(destination.with_extension("pos"));
    Ok(())
}

/// Where the stored picture is framed, or the centre when nothing says
/// otherwise — which covers every picture chosen before this existed.
///
/// A missing, empty or garbled file is not an error worth reporting: the
/// answer is the same default the browser used for years, and refusing to
/// show a wallpaper because a two-number sidecar went missing would be a
/// worse failure than showing it centred.
pub fn focus(image: &Path) -> Focus {
    let Ok(text) = std::fs::read_to_string(image.with_extension("pos")) else {
        return Focus::default();
    };
    let mut parts = text.split_whitespace();
    let (Some(Ok(x)), Some(Ok(y))) = (
        parts.next().map(str::parse::<f32>),
        parts.next().map(str::parse::<f32>),
    ) else {
        return Focus::default();
    };
    Focus { x, y }.clamped()
}

/// Records where a picture should be framed. Written beside the image rather
/// than into a settings file, so it travels, is removed and is replaced with
/// the picture it describes — the same reasoning as the `.type` marker.
pub fn set_focus(image: &Path, focus: Focus) -> Result<(), String> {
    if !image.is_file() {
        return Err("There is no picture to position.".into());
    }
    let Focus { x, y } = focus.clamped();
    std::fs::write(image.with_extension("pos"), format!("{x} {y}"))
        .map_err(|e| format!("Couldn’t save the position: {e}"))
}

/// The stored picture as a `data:` URL, or `None` if there isn't one.
pub fn as_data_url(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let mime = sniff(&bytes)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

/// Puts back the picture the last `store` displaced — bytes and framing
/// both. When there wasn't one, the right answer is "no picture", which is
/// what the user had before they picked this one.
pub fn restore(path: &Path) {
    let previous = previous_of(path);
    if previous.is_file() {
        move_image(&previous, path);
    } else {
        remove(path);
    }
}

/// Removes a stored picture and its type marker. Missing files are not an
/// error: the user asked for it to be gone, and it is.
///
/// The displaced copy goes too: nothing can undo a removal, so keeping it
/// would only leave a picture on disk that the user believes they deleted.
pub fn remove(path: &Path) {
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_file(path.with_extension("type"));
    let _ = std::fs::remove_file(path.with_extension("pos"));
    let previous = previous_of(path);
    let _ = std::fs::remove_file(&previous);
    let _ = std::fs::remove_file(previous.with_extension("type"));
    let _ = std::fs::remove_file(previous.with_extension("pos"));
}

/// A stored picture as the chrome needs it: the bytes to draw, and where to
/// frame them. One value rather than two commands, because a page that had
/// the picture but not its framing would draw it centred for a moment and
/// then jump — which is exactly the flicker the framing exists to avoid.
#[derive(Serialize)]
pub struct StoredImage {
    pub url: String,
    #[serde(flatten)]
    pub focus: Focus,
}

/// The picture at `path`, framed, or `None` when there isn't one.
pub fn stored(path: &Path) -> Option<StoredImage> {
    Some(StoredImage {
        url: as_data_url(path)?,
        focus: focus(path),
    })
}

/// Where a profile keeps its avatar.
pub fn avatar_path(profiles_root: &Path, profile_id: &str) -> PathBuf {
    profiles_root.join(profile_id).join("avatar.img")
}

/// Where the active profile keeps its New Tab wallpaper.
pub fn wallpaper_path(profile_dir: &Path) -> PathBuf {
    profile_dir.join("wallpaper.img")
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];
    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0];

    #[test]
    fn recognises_the_formats_it_accepts() {
        assert_eq!(sniff(PNG), Some("image/png"));
        assert_eq!(sniff(JPEG), Some("image/jpeg"));
        assert_eq!(sniff(b"GIF89a....."), Some("image/gif"));
        let mut webp = b"RIFF....WEBPVP8 ".to_vec();
        webp.extend_from_slice(&[0; 8]);
        assert_eq!(sniff(&webp), Some("image/webp"));
    }

    /// The point of sniffing: a name proves nothing, and one of these is a
    /// document that can carry script into the browser's own pages.
    #[test]
    fn refuses_anything_that_is_not_a_picture() {
        assert_eq!(sniff(b"<svg xmlns=\"http://www.w3.org/2000/svg\">"), None);
        assert_eq!(sniff(b"<!doctype html>"), None);
        assert_eq!(sniff(b"MZ\x90\x00"), None);
        assert_eq!(sniff(b""), None);
    }

    #[test]
    fn stores_and_reads_back_a_picture() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("picked.png");
        std::fs::write(&source, PNG).unwrap();
        let destination = dir.path().join("profile").join("avatar.img");

        store(&source, &destination).unwrap();
        assert!(destination.is_file());
        let url = as_data_url(&destination).unwrap();
        assert!(url.starts_with("data:image/png;base64,"));

        remove(&destination);
        assert!(!destination.exists());
        assert!(as_data_url(&destination).is_none());
    }

    /// Every picture chosen before framing existed — and every one chosen
    /// since that nobody moved — is centred, exactly as it was.
    #[test]
    fn a_picture_nobody_positioned_is_centred() {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("avatar.img");
        std::fs::write(&image, PNG).unwrap();
        assert_eq!(focus(&image), Focus { x: 50.0, y: 50.0 });
    }

    #[test]
    fn a_position_survives_being_written_and_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("wallpaper.img");
        std::fs::write(&image, PNG).unwrap();

        set_focus(&image, Focus { x: 12.5, y: 80.0 }).unwrap();
        assert_eq!(focus(&image), Focus { x: 12.5, y: 80.0 });

        let stored = stored(&image).unwrap();
        assert_eq!(stored.focus, Focus { x: 12.5, y: 80.0 });
        assert!(stored.url.starts_with("data:image/png;base64,"));
    }

    /// These end up in a CSS declaration. Out-of-range is merely wrong;
    /// NaN disables the rule outright, leaving a picture that cannot be put
    /// back without choosing it again.
    #[test]
    fn a_position_outside_the_frame_is_brought_back_into_it() {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("avatar.img");
        std::fs::write(&image, PNG).unwrap();

        set_focus(&image, Focus { x: -40.0, y: 900.0 }).unwrap();
        assert_eq!(focus(&image), Focus { x: 0.0, y: 100.0 });

        set_focus(
            &image,
            Focus {
                x: f32::NAN,
                y: f32::INFINITY,
            },
        )
        .unwrap();
        assert_eq!(focus(&image), Focus { x: 50.0, y: 50.0 });
    }

    /// A sidecar that was truncated, hand-edited or never finished being
    /// written must not cost the user their wallpaper.
    #[test]
    fn a_damaged_position_file_falls_back_to_the_centre() {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("avatar.img");
        std::fs::write(&image, PNG).unwrap();
        for junk in ["", "  ", "30", "left top", "30 ?"] {
            std::fs::write(image.with_extension("pos"), junk).unwrap();
            assert_eq!(focus(&image), Focus::default(), "for {junk:?}");
        }
    }

    /// The new picture is a different picture: a crop chosen for the last one
    /// would land somewhere arbitrary on it, with nothing on screen to
    /// explain why it came in askew.
    #[test]
    fn choosing_a_new_picture_recentres_it() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("picked.png");
        std::fs::write(&source, PNG).unwrap();
        let image = dir.path().join("avatar.img");

        store(&source, &image).unwrap();
        set_focus(&image, Focus { x: 0.0, y: 0.0 }).unwrap();
        store(&source, &image).unwrap();

        assert_eq!(focus(&image), Focus::default());
    }

    /// Removing the picture takes the sidecar with it, so a later picture
    /// cannot inherit a stranger's framing.
    #[test]
    fn removing_a_picture_removes_its_position() {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("avatar.img");
        std::fs::write(&image, PNG).unwrap();
        set_focus(&image, Focus { x: 10.0, y: 10.0 }).unwrap();

        remove(&image);
        assert!(!image.with_extension("pos").exists());
        assert_eq!(focus(&image), Focus::default());
    }

    /// Positioning something that isn't there means the picture was removed
    /// between the editor opening and Save — reported rather than leaving a
    /// sidecar for a file that no longer exists.
    #[test]
    fn there_is_nothing_to_position_without_a_picture() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("avatar.img");
        assert!(set_focus(&missing, Focus::default()).is_err());
        assert!(stored(&missing).is_none());
    }

    /// Cancelling out of framing a just-chosen picture has to give back the
    /// one it replaced — framing and all — not merely the old crop applied
    /// to the new photograph.
    #[test]
    fn cancelling_a_new_picture_brings_the_old_one_back() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.png");
        std::fs::write(&old, PNG).unwrap();
        let new = dir.path().join("new.jpg");
        std::fs::write(&new, JPEG).unwrap();
        let image = dir.path().join("avatar.img");

        store(&old, &image).unwrap();
        set_focus(&image, Focus { x: 10.0, y: 90.0 }).unwrap();
        store(&new, &image).unwrap();
        assert!(as_data_url(&image).unwrap().starts_with("data:image/jpeg"));

        restore(&image);
        assert!(as_data_url(&image).unwrap().starts_with("data:image/png"));
        assert_eq!(focus(&image), Focus { x: 10.0, y: 90.0 });
    }

    /// The first picture ever chosen replaced nothing, so cancelling it
    /// leaves nothing — the coloured initial or the plain New Tab page the
    /// user had a moment ago.
    #[test]
    fn cancelling_the_first_picture_leaves_none() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("picked.png");
        std::fs::write(&source, PNG).unwrap();
        let image = dir.path().join("avatar.img");

        store(&source, &image).unwrap();
        restore(&image);
        assert!(!image.exists());
        assert!(stored(&image).is_none());
    }

    /// The old picture is only set aside, so a write that fails after that
    /// point must put it back. Otherwise a full disk (or a profile folder
    /// that went read-only) costs the user the wallpaper they already had
    /// on top of the one they were trying to set.
    ///
    /// The failure is provoked with a directory where the `.type` sidecar
    /// belongs — writing a file over a directory fails on every platform —
    /// plus a directory the sidecar cannot be moved aside onto, so the image
    /// write succeeds and the one after it doesn't.
    #[test]
    fn a_write_that_fails_puts_the_old_picture_back() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.png");
        std::fs::write(&old, PNG).unwrap();
        let new = dir.path().join("new.jpg");
        std::fs::write(&new, JPEG).unwrap();
        let image = dir.path().join("avatar.img");

        store(&old, &image).unwrap();
        set_focus(&image, Focus { x: 25.0, y: 75.0 }).unwrap();

        std::fs::remove_file(image.with_extension("type")).unwrap();
        std::fs::create_dir(image.with_extension("type")).unwrap();
        let blocker = previous_of(&image).with_extension("type");
        std::fs::create_dir(&blocker).unwrap();
        std::fs::write(blocker.join("occupied"), b"x").unwrap();

        assert!(store(&new, &image).is_err());
        assert!(
            as_data_url(&image).unwrap().starts_with("data:image/png"),
            "the picture that was already there must survive a failed save"
        );
        assert_eq!(focus(&image), Focus { x: 25.0, y: 75.0 });
    }

    /// A picture the user deleted is deleted: the copy `store` set aside must
    /// not outlive it on disk.
    #[test]
    fn removing_a_picture_takes_the_displaced_copy_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("picked.png");
        std::fs::write(&source, PNG).unwrap();
        let image = dir.path().join("avatar.img");

        store(&source, &image).unwrap();
        store(&source, &image).unwrap();
        assert!(previous_of(&image).is_file());

        remove(&image);
        assert!(!previous_of(&image).exists());
        assert!(!previous_of(&image).with_extension("type").exists());
    }

    /// A file that was never going to be accepted must not cost the user the
    /// picture they already had.
    #[test]
    fn a_rejected_file_leaves_the_stored_picture_alone() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("picked.png");
        std::fs::write(&source, PNG).unwrap();
        let image = dir.path().join("avatar.img");
        store(&source, &image).unwrap();

        let junk = dir.path().join("not-really.png");
        std::fs::write(&junk, b"<!doctype html>").unwrap();
        assert!(store(&junk, &image).is_err());
        assert!(as_data_url(&image).unwrap().starts_with("data:image/png"));
    }

    #[test]
    fn refuses_a_file_that_only_looks_like_an_image_by_name() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("not-really.png");
        std::fs::write(&source, b"<!doctype html><script>alert(1)</script>").unwrap();
        let err = store(&source, &dir.path().join("avatar.img")).unwrap_err();
        assert!(err.contains("doesn’t look like a picture"), "{err}");
    }

    #[test]
    fn refuses_something_too_large_to_send_to_a_page() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("huge.png");
        let mut bytes = PNG.to_vec();
        bytes.resize((MAX_BYTES + 1) as usize, 0);
        std::fs::write(&source, bytes).unwrap();
        let err = store(&source, &dir.path().join("avatar.img")).unwrap_err();
        assert!(err.contains("limit"), "{err}");
    }
}
