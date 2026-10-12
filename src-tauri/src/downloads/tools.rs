//! The two programs that do what a plain request cannot: ffmpeg, which joins
//! the pieces of a stream (and a video's separate sound) into one file, and
//! yt-dlp, which knows how hundreds of sites hide their video.
//!
//! Neither is shipped with the browser. They are looked for next to it, in the
//! app's `tools` folder and on `PATH`, and when they are nowhere the first job
//! that needs one fetches it — from the projects' own GitHub releases, over
//! https, and **only after the SHA-256 the release publishes matches**. A file
//! that does not match is deleted, never run. The download is announced to the
//! person through the entry's `note` (see `DownloadsState::set_note`), not done
//! behind their back.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime};

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::io::AsyncWriteExt;
use tokio_stream::StreamExt;

use super::failure::Failure;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Tool {
    Ffmpeg,
    YtDlp,
}

impl Tool {
    pub fn exe(self) -> &'static str {
        match (self, cfg!(windows)) {
            (Tool::Ffmpeg, true) => "ffmpeg.exe",
            (Tool::Ffmpeg, false) => "ffmpeg",
            (Tool::YtDlp, true) => "yt-dlp.exe",
            (Tool::YtDlp, false) => "yt-dlp",
        }
    }

    /// The word used in failure codes: `tool_missing_ffmpeg`, `tool_failed_ytdlp`.
    pub fn slug(self) -> &'static str {
        match self {
            Tool::Ffmpeg => "ffmpeg",
            Tool::YtDlp => "ytdlp",
        }
    }

    /// The entry note shown while it is being fetched.
    pub fn fetching_note(self) -> &'static str {
        match self {
            Tool::Ffmpeg => "fetching-ffmpeg",
            Tool::YtDlp => "fetching-ytdlp",
        }
    }
}

const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
const YTDLP_SUMS_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS";
const FFMPEG_URL: &str =
    "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip";
const FFMPEG_SUMS_URL: &str =
    "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/checksums.sha256";
const FFMPEG_ZIP_NAME: &str = "ffmpeg-master-latest-win64-gpl.zip";

/// A yt-dlp older than this is asked to update itself before it is used: sites
/// change their players constantly and an old yt-dlp is a broken one.
const YTDLP_MAX_AGE: Duration = Duration::from_secs(7 * 24 * 3600);

/// Where fetched tools live — beside the profiles, shared by all of them.
pub fn tools_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("tools")
}

fn in_path(exe: &str, path: Option<OsString>) -> Option<PathBuf> {
    std::env::split_paths(&path?)
        .map(|dir| dir.join(exe))
        .find(|candidate| candidate.is_file())
}

/// The tool, if it is anywhere it is looked for.
pub fn find(app: &AppHandle, tool: Tool) -> Option<PathBuf> {
    let exe = tool.exe();
    let mut candidates = vec![tools_dir(app).join(exe)];
    if let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        candidates.push(dir.join(exe));
        candidates.push(dir.join("tools").join(exe));
    }
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .or_else(|| in_path(exe, std::env::var_os("PATH")))
}

/// A child process for a tool: no console window flashing up, nothing on
/// stdin, and killed if the task running it is dropped — which is how
/// cancelling a download stops its ffmpeg.
pub fn command(program: &Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    command.stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
}

/// The hash a release's checksum file lists for `file` (`<hex>  <name>` or
/// `<hex> *<name>` per line).
pub fn expected_hash(sums: &str, file: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let hash = parts.next()?;
        let name = parts.next()?.trim_start_matches('*');
        let valid = hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit());
        (valid && name == file).then(|| hash.to_ascii_lowercase())
    })
}

/// Serialises fetches: two jobs that both need ffmpeg must not both pull
/// two hundred megabytes into the same file.
static PROVISION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The tool, fetched first when it is not there. `on_fetch` is called once, just
/// before a download starts, so the caller can say so.
pub async fn ensure(app: &AppHandle, tool: Tool, on_fetch: impl FnOnce()) -> Result<PathBuf, Failure> {
    if let Some(found) = find(app, tool) {
        return Ok(found);
    }
    let _only_one = PROVISION.lock().await;
    if let Some(found) = find(app, tool) {
        return Ok(found);
    }
    if !cfg!(windows) {
        return Err(Failure::tool_missing(
            tool.slug(),
            "not installed, and automatic installation is only available on Windows",
        ));
    }
    on_fetch();
    provision(app, tool)
        .await
        .map_err(|detail| Failure::tool_missing(tool.slug(), &detail))
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("drift-browser-tool-fetch")
        .connect_timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::limited(10))
        // Programs are fetched here; no hop of the chain may be plain http.
        .https_only(true)
        .build()
        .map_err(|e| e.to_string())
}

async fn fetch_text(client: &reqwest::Client, url: &str) -> Result<String, String> {
    let response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("{url}: {}", response.status()));
    }
    response.text().await.map_err(|e| e.to_string())
}

/// Streams `url` into `dest`, returning the SHA-256 of what was written.
async fn fetch_to_file(client: &reqwest::Client, url: &str, dest: &Path) -> Result<String, String> {
    let response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("{url}: {}", response.status()));
    }
    let mut file = tokio::fs::File::create(dest).await.map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        hasher.update(&chunk);
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    file.flush().await.map_err(|e| e.to_string())?;
    Ok(format!("{:x}", hasher.finalize()))
}

async fn provision(app: &AppHandle, tool: Tool) -> Result<PathBuf, String> {
    let dir = tools_dir(app);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let client = client()?;
    let target = dir.join(tool.exe());

    let (url, sums_url, sums_name) = match tool {
        Tool::YtDlp => (YTDLP_URL, YTDLP_SUMS_URL, "yt-dlp.exe"),
        Tool::Ffmpeg => (FFMPEG_URL, FFMPEG_SUMS_URL, FFMPEG_ZIP_NAME),
    };
    let sums = fetch_text(&client, sums_url).await?;
    let expected = expected_hash(&sums, sums_name)
        .ok_or_else(|| format!("no checksum for {sums_name} in the release"))?;

    let part = dir.join(format!("{sums_name}.part"));
    let actual = match fetch_to_file(&client, url, &part).await {
        Ok(actual) => actual,
        Err(e) => {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(e);
        }
    };
    if actual != expected {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(format!("checksum mismatch for {sums_name}; the download was discarded"));
    }

    match tool {
        Tool::YtDlp => {
            tokio::fs::rename(&part, &target).await.map_err(|e| e.to_string())?;
        }
        Tool::Ffmpeg => {
            let zip_path = part.clone();
            let out = target.clone();
            let extracted = tokio::task::spawn_blocking(move || extract_ffmpeg(&zip_path, &out))
                .await
                .map_err(|e| e.to_string())?;
            let _ = tokio::fs::remove_file(&part).await;
            extracted?;
        }
    }
    log::info!("fetched {} into {}", tool.exe(), dir.display());
    Ok(target)
}

fn extract_ffmpeg(zip_path: &Path, out: &Path) -> Result<(), String> {
    let file = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
        let name = entry.name().replace('\\', "/");
        if !name.ends_with("/bin/ffmpeg.exe") {
            continue;
        }
        let partial = out.with_extension("exe.part");
        let mut written = std::fs::File::create(&partial).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut written).map_err(|e| e.to_string())?;
        drop(written);
        std::fs::rename(&partial, out).map_err(|e| e.to_string())?;
        return Ok(());
    }
    Err("ffmpeg.exe was not in the archive".to_string())
}

/// Asks a yt-dlp that this app fetched (never one the person installed) to
/// update itself when it is a week old. Best effort, bounded, silent.
pub async fn refresh_ytdlp_if_stale(app: &AppHandle, path: &Path) {
    if path.parent() != Some(tools_dir(app).as_path()) {
        return;
    }
    let age = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok());
    if !age.is_some_and(|age| age > YTDLP_MAX_AGE) {
        return;
    }
    let mut update = command(path);
    update.arg("-U").stdout(Stdio::null()).stderr(Stdio::null());
    let _ = tokio::time::timeout(Duration::from_secs(90), async {
        if let Ok(mut child) = update.spawn() {
            let _ = child.wait().await;
        }
    })
    .await;
    // Say "checked" whether or not there was anything newer, or every job
    // from now on would ask again.
    if let Ok(file) = std::fs::OpenOptions::new().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HASH: &str = "66674953fe251b89f4d08c5f0e35e0728679bd67ab3d7d05c0562af101dd3e7a";

    #[test]
    fn a_checksum_is_read_for_the_named_file_only() {
        let sums = format!("{}  yt-dlp\n{HASH}  yt-dlp.exe\n{}  other.exe\n", "a".repeat(64), "b".repeat(64));
        assert_eq!(expected_hash(&sums, "yt-dlp.exe").as_deref(), Some(HASH));
        assert_eq!(expected_hash(&sums, "yt-dlp").as_deref(), Some("a".repeat(64).as_str()));
        assert_eq!(expected_hash(&sums, "missing.exe"), None);
        // The binary-mode marker some checksum files carry.
        let starred = format!("{} *ffmpeg.zip", "C".repeat(64));
        assert_eq!(expected_hash(&starred, "ffmpeg.zip").as_deref(), Some("c".repeat(64).as_str()));
    }

    #[test]
    fn a_malformed_checksum_line_is_never_trusted() {
        assert_eq!(expected_hash("deadbeef  yt-dlp.exe", "yt-dlp.exe"), None);
        assert_eq!(expected_hash(&format!("{}  yt-dlp.exe", "z".repeat(64)), "yt-dlp.exe"), None);
    }

    #[test]
    fn path_lookup_finds_a_file_and_ignores_directories() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("thing.exe"), b"").unwrap();
        std::fs::create_dir(dir.path().join("dir.exe")).unwrap();
        let path = std::env::join_paths([dir.path()]).unwrap();
        assert_eq!(in_path("thing.exe", Some(path.clone())), Some(dir.path().join("thing.exe")));
        assert_eq!(in_path("dir.exe", Some(path.clone())), None);
        assert_eq!(in_path("nope.exe", Some(path)), None);
        assert_eq!(in_path("thing.exe", None), None);
    }

    #[test]
    fn the_extracted_binary_is_the_one_in_a_bin_folder() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("a.zip");
        {
            let mut writer = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
            let options = zip::write::SimpleFileOptions::default();
            writer.start_file("ffmpeg-x/doc/ffmpeg.exe.txt", options).unwrap();
            writer.write_all(b"no").unwrap();
            writer.start_file("ffmpeg-x/bin/ffmpeg.exe", options).unwrap();
            writer.write_all(b"MZ-binary").unwrap();
            writer.finish().unwrap();
        }
        let out = dir.path().join("ffmpeg.exe");
        extract_ffmpeg(&zip_path, &out).unwrap();
        assert_eq!(std::fs::read(&out).unwrap(), b"MZ-binary");
        assert!(extract_ffmpeg(&dir.path().join("missing.zip"), &out).is_err());
    }
}
