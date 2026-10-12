//! The plugins published on the maintainer's GitHub account.
//!
//! A repository under [`OWNER`] with the [`TOPIC`] topic and at least one
//! release is an installable plugin: its `plugin.json` at the release tag is
//! what the Plugins page shows, and the release's source archive is what gets
//! installed. Nothing here is configurable by the user -- the account is fixed
//! in the binary, so the page can only ever offer code from one place, and
//! nothing is installed or enabled without a click.

use std::io::{Cursor, Read};
use std::path::Path;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;

use super::manifest::{is_safe_relative_file, PluginManifest};

pub const OWNER: &str = "rayder-dev";
const TOPIC: &str = "drift-plugin";

const MAX_REPOS: usize = 30;
const MAX_ZIP_BYTES: usize = 5 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 300;
/// GitHub's unauthenticated API allows 60 requests an hour; the listing costs
/// one per plugin, so it is remembered rather than redone on every page open.
const CACHE_TTL: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailablePlugin {
    pub repo: String,
    pub tag: String,
    pub manifest: PluginManifest,
}

static CACHE: Mutex<Option<(Instant, Vec<AvailablePlugin>)>> = Mutex::new(None);

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        // GitHub's API refuses requests without one.
        .user_agent("Drift-Browser")
        .https_only(true)
        .build()
        .map_err(|e| e.to_string())
}

/// Repo names and tags are interpolated into URLs; anything but a plain token
/// is refused rather than escaped.
fn is_plain_token(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && !s.starts_with('.')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

async fn get_json(client: &reqwest::Client, url: &str) -> Result<serde_json::Value, String> {
    let response = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("{url}: {e}"))?;
    if response.status() == reqwest::StatusCode::FORBIDDEN
        || response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS
    {
        return Err("GitHub is limiting requests right now, try again later".to_string());
    }
    if !response.status().is_success() {
        return Err(format!("{url}: HTTP {}", response.status()));
    }
    response.json().await.map_err(|e| format!("{url}: {e}"))
}

async fn latest_tag(client: &reqwest::Client, repo: &str) -> Result<String, String> {
    let release = get_json(
        client,
        &format!("https://api.github.com/repos/{OWNER}/{repo}/releases/latest"),
    )
    .await?;
    let tag = release
        .get("tag_name")
        .and_then(|t| t.as_str())
        .ok_or("release has no tag")?;
    if !is_plain_token(tag, 64) {
        return Err(format!("unexpected release tag {tag:?}"));
    }
    Ok(tag.to_string())
}

async fn manifest_at(
    client: &reqwest::Client,
    repo: &str,
    tag: &str,
) -> Result<PluginManifest, String> {
    let url = format!("https://raw.githubusercontent.com/{OWNER}/{repo}/{tag}/plugin.json");
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("{url}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("{url}: HTTP {}", response.status()));
    }
    let bytes = response.bytes().await.map_err(|e| format!("{url}: {e}"))?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("plugin.json is implausibly large".to_string());
    }
    let text = String::from_utf8(bytes.to_vec()).map_err(|_| "plugin.json is not UTF-8")?;
    if let Some(min) = crate::plugins::manifest::requires_newer_browser(&text, env!("CARGO_PKG_VERSION")) {
        return Err(format!("needs browser version {min} or newer"));
    }
    let manifest: PluginManifest = serde_json::from_str(crate::atomic_file::strip_bom(&text))
        .map_err(|e| format!("invalid plugin.json: {e}"))?;
    manifest.validate()?;
    Ok(manifest)
}

/// Every plugin on the account that this build can run.
pub async fn list_available(refresh: bool) -> Result<Vec<AvailablePlugin>, String> {
    if !refresh {
        if let Some((at, plugins)) = CACHE.lock().as_ref() {
            if at.elapsed() < CACHE_TTL {
                return Ok(plugins.clone());
            }
        }
    }

    let client = client()?;
    // The account's own repository list rather than the search API: search
    // answers 422 for an account with no public repositories yet, while this
    // simply returns an empty list.
    let found = get_json(
        &client,
        &format!("https://api.github.com/users/{OWNER}/repos?type=owner&per_page=100"),
    )
    .await?;

    let mut out = Vec::new();
    for item in found
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| {
            item.get("topics")
                .and_then(|t| t.as_array())
                .is_some_and(|topics| topics.iter().any(|t| t.as_str() == Some(TOPIC)))
        })
        .take(MAX_REPOS)
    {
        let owner = item
            .pointer("/owner/login")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let Some(repo) = item.get("name").and_then(|v| v.as_str()) else {
            continue;
        };
        let archived = item.get("archived").and_then(|v| v.as_bool()).unwrap_or(false);
        if !owner.eq_ignore_ascii_case(OWNER) || archived || !is_plain_token(repo, 100) {
            continue;
        }
        let entry = async {
            let tag = latest_tag(&client, repo).await?;
            let manifest = manifest_at(&client, repo, &tag).await?;
            Ok::<_, String>(AvailablePlugin {
                repo: repo.to_string(),
                tag,
                manifest,
            })
        }
        .await;
        match entry {
            Ok(plugin) if plugin.manifest.is_compatible_with(env!("CARGO_PKG_VERSION")) => {
                out.push(plugin)
            }
            Ok(plugin) => log::info!("plugin {} needs a newer browser", plugin.repo),
            // A repo with no release yet is normal while someone is writing it.
            Err(err) => log::info!("plugin {repo} skipped: {err}"),
        }
    }

    *CACHE.lock() = Some((Instant::now(), out.clone()));
    Ok(out)
}

/// Downloads `repo`'s latest release into `dest` (an empty directory) as the
/// flat set of files `PluginsState::install` expects.
pub async fn download_latest(repo: &str, dest: &Path) -> Result<(), String> {
    if !is_plain_token(repo, 100) {
        return Err("invalid repository name".to_string());
    }
    let client = client()?;
    let tag = latest_tag(&client, repo).await?;

    let url = format!("https://api.github.com/repos/{OWNER}/{repo}/zipball/{tag}");
    let mut response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("{url}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("{url}: HTTP {}", response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > MAX_ZIP_BYTES {
            return Err("plugin archive is implausibly large".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    extract_flat(&bytes, dest)?;
    // Only what the author signed is installed: a repository that was changed,
    // or taken over, has no valid signature.
    crate::plugins::signing::verify_dir(dest)
}

/// Writes the files at the archive's root (under GitHub's single wrapper
/// folder) into `dest`. Subfolders are skipped, as installing is flat anyway,
/// and every name must pass the same plain-file-name check manifests do, so
/// nothing can land outside `dest`.
fn extract_flat(zip_bytes: &[u8], dest: &Path) -> Result<(), String> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(zip_bytes)).map_err(|e| format!("bad archive: {e}"))?;
    if archive.len() > MAX_ENTRIES {
        return Err("plugin archive has too many files".to_string());
    }
    let mut wrote_manifest = false;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        if !file.is_file() {
            continue;
        }
        let name = file.name().to_string();
        let mut parts = name.split('/');
        let (Some(_wrapper), Some(leaf), None) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        if !is_safe_relative_file(leaf) {
            continue;
        }
        if file.size() > MAX_FILE_BYTES {
            return Err(format!("{leaf} is implausibly large"));
        }
        let mut data = Vec::new();
        (&mut file)
            .take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut data)
            .map_err(|e| e.to_string())?;
        if data.len() as u64 > MAX_FILE_BYTES {
            return Err(format!("{leaf} is implausibly large"));
        }
        std::fs::write(dest.join(leaf), data).map_err(|e| e.to_string())?;
        wrote_manifest |= leaf == "plugin.json";
    }
    if wrote_manifest {
        Ok(())
    } else {
        Err("the release has no plugin.json at its top level".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zip_of(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, body) in entries {
            writer
                .start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn root_files_are_extracted_and_everything_else_is_skipped() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = zip_of(&[
            ("owner-repo-abc/plugin.json", "{}"),
            ("owner-repo-abc/background.js", "1"),
            ("owner-repo-abc/src/deep.js", "2"),
            ("owner-repo-abc/../escape.js", "3"),
            ("owner-repo-abc/..\\escape2.js", "4"),
        ]);
        extract_flat(&bytes, dir.path()).unwrap();
        assert!(dir.path().join("plugin.json").exists());
        assert!(dir.path().join("background.js").exists());
        assert!(!dir.path().join("deep.js").exists());
        assert!(!dir.path().join("escape.js").exists());
        assert!(!dir.path().parent().unwrap().join("escape.js").exists());
    }

    #[test]
    fn an_archive_without_a_manifest_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = zip_of(&[("owner-repo-abc/background.js", "1")]);
        assert!(extract_flat(&bytes, dir.path()).is_err());
    }

    #[test]
    fn repo_names_with_path_or_query_characters_are_refused() {
        for bad in ["", "a/b", "a?b", "..", ".hidden", "a b", "a#b"] {
            assert!(!is_plain_token(bad, 100), "{bad:?}");
        }
        assert!(is_plain_token("my-plugin_1.0", 100));
    }
}
