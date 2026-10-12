//! Downloads and caches translation models.
//!
//! Mirrors what `third_party/bergamot/fetch-model.ps1` prototyped: the index
//! lives in Mozilla's Remote Settings, each record carries a sha256, and the
//! files are served uncompressed from their CDN — so there is no decompression
//! step and the checksum needed for verification comes from the index itself.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;

const RECORDS_URL: &str = "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records";
const SERVER_URL: &str = "https://firefox.settings.services.mozilla.com/v1/";

/// Above this a model record is the larger "base" variant rather than "tiny".
/// The index has no quality field, so size is the only discriminator — the
/// same heuristic the PowerShell prototype uses, and equally approximate.
const BASE_MODEL_MIN_BYTES: u64 = 30 * 1024 * 1024;

#[derive(Debug, Deserialize)]
struct Attachment {
    location: String,
    hash: String,
    size: u64,
}

#[derive(Debug, Deserialize)]
struct Record {
    name: String,
    #[serde(rename = "fromLang")]
    from_lang: Option<String>,
    #[serde(rename = "toLang")]
    to_lang: Option<String>,
    #[serde(rename = "fileType")]
    file_type: Option<String>,
    /// Release the file belongs to ("1.0", "2.1"). A direction's model, vocab
    /// and shortlist only work as a set from the same release.
    #[serde(default)]
    version: Option<String>,
    attachment: Attachment,
}

#[derive(Debug, Deserialize)]
struct RecordsResponse {
    data: Vec<Record>,
}

/// One translation direction as the picker shows it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub from: String,
    pub to: String,
    /// Already on disk and usable without network.
    pub downloaded: bool,
    /// What a download would actually transfer -- the sum of exactly the files
    /// `select_files` picks, not of every record published for the pair. The
    /// index carries several versions and both quality tiers per direction, so
    /// summing all of them would quote a figure four times too large.
    pub size_bytes: u64,
}

#[derive(Debug, Deserialize)]
struct ServerInfo {
    capabilities: Capabilities,
}
#[derive(Debug, Deserialize)]
struct Capabilities {
    attachments: Attachments,
}
#[derive(Debug, Deserialize)]
struct Attachments {
    base_url: String,
}

#[derive(Debug, thiserror::Error)]
pub enum ModelError {
    #[error("network error: {0}")]
    Network(String),
    #[error("no model published for {0}-{1}")]
    NoSuchPair(String, String),
    #[error("checksum mismatch for {0}")]
    Checksum(String),
    #[error("io error: {0}")]
    Io(String),
}

/// Whether `code` can be part of a directory name: short and made of letters
/// (and `-`), so nothing the caller passes can be a path component such as
/// `..` or reach outside `translation-models`.
fn is_language_code(code: &str) -> bool {
    (1..=8).contains(&code.len()) && code.chars().all(|c| c.is_ascii_alphabetic() || c == '-')
}

/// Where a direction's files live once downloaded.
///
/// The codes come from IPC callers, and `remove` deletes this directory with
/// everything in it, so an invalid code maps to a name no model ever has
/// (`.invalid`) rather than being joined into the path.
pub fn model_dir(cache_root: &Path, source: &str, target: &str) -> PathBuf {
    let name = if is_language_code(source) && is_language_code(target) {
        format!("{source}{target}")
    } else {
        ".invalid".to_string()
    };
    cache_root.join("translation-models").join(name)
}

/// Written into a model directory once a complete, single-release set of
/// files is in it. Holds the release.
const COMPLETE_MARKER: &str = ".release";

/// Whether the files a direction needs are present *as one set*.
///
/// Only a presence check — the checksums were verified at download time, and
/// re-hashing 22 MB on every page load would be a needless cost. But it
/// requires the marker a complete download leaves: directories filled before
/// the marker existed may hold a model from one release beside a vocabulary
/// from another (see `select_files`), which translates into garbage, so they
/// count as not downloaded and are fetched again. A directory set up by hand
/// with `fetch-model.ps1` carries its own `config.yml` and is trusted as is.
pub fn is_downloaded(cache_root: &Path, source: &str, target: &str) -> bool {
    let dir = model_dir(cache_root, source, target);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return false;
    };
    let (mut model, mut vocab, mut complete) = (false, false, false);
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("model.") && name.ends_with(".bin") {
            model = true;
        } else if name.starts_with("vocab.") && name.ends_with(".spm") {
            vocab = true;
        } else if name == COMPLETE_MARKER || name == "config.yml" {
            complete = true;
        }
    }
    model && vocab && complete
}

/// How long a fetched catalogue is reused before going back to the network.
///
/// Mozilla publishes new models on the order of months, so an hour is already
/// far more current than it needs to be — and it is the difference between the
/// picker opening instantly and opening after a network round trip.
const CATALOGUE_TTL: Duration = Duration::from_secs(60 * 60);

/// Process-wide cache of the parsed catalogue.
///
/// The panel fetched it on every open, which showed a "loading" state each
/// time for data that had not changed since the last open a minute earlier.
static CATALOGUE: Mutex<Option<(Instant, Vec<RawEntry>)>> = Mutex::new(None);

/// The parts of a record the catalogue needs to keep, so the cache holds a
/// small owned structure rather than the whole 350 KB JSON response.
#[derive(Debug, Clone)]
struct RawEntry {
    from: String,
    to: String,
    size: u64,
}

/// Fetches the catalogue, or returns the cached copy when it is still fresh.
async fn catalogue() -> Result<Vec<RawEntry>, ModelError> {
    if let Ok(guard) = CATALOGUE.lock() {
        if let Some((fetched_at, entries)) = guard.as_ref() {
            if fetched_at.elapsed() < CATALOGUE_TTL {
                return Ok(entries.clone());
            }
        }
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .https_only(true)
        .build()
        .map_err(|e| ModelError::Network(e.to_string()))?;

    let records: RecordsResponse = client
        .get(RECORDS_URL)
        .send()
        .await
        .map_err(|e| ModelError::Network(e.to_string()))?
        .json()
        .await
        .map_err(|e| ModelError::Network(e.to_string()))?;

    let mut pairs: Vec<(String, String)> = records
        .data
        .iter()
        .filter_map(|r| Some((r.from_lang.clone()?, r.to_lang.clone()?)))
        .collect();
    pairs.sort();
    pairs.dedup();

    let mut entries = Vec::with_capacity(pairs.len());
    for (from, to) in pairs {
        let Some(files) = select_files(&records.data, &from, &to) else {
            continue;
        };
        entries.push(RawEntry {
            size: files.iter().map(|r| r.attachment.size).sum(),
            from,
            to,
        });
    }

    if let Ok(mut guard) = CATALOGUE.lock() {
        *guard = Some((Instant::now(), entries.clone()));
    }
    Ok(entries)
}

/// Fetches the catalogue into the cache ahead of the first use.
///
/// Called at startup so the picker never has to wait on the network: without
/// it the first open pays a round trip while showing a spinner.
pub async fn warm_catalogue() {
    match catalogue().await {
        Ok(entries) => log::info!("translation catalogue warmed: {} directions", entries.len()),
        Err(e) => log::warn!("could not warm translation catalogue: {e}"),
    }
}

/// Every direction Mozilla publishes, marked with whether it is already on
/// disk.
pub async fn list_available(cache_root: &Path) -> Result<Vec<ModelEntry>, ModelError> {
    let entries = catalogue().await?;
    Ok(entries
        .into_iter()
        .map(|e| ModelEntry {
            downloaded: is_downloaded(cache_root, &e.from, &e.to),
            size_bytes: e.size,
            from: e.from,
            to: e.to,
        })
        .collect())
}

/// How a direction can be served: directly, or through English.
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    /// One model handles it.
    Direct,
    /// Two models, via English. Every published model is to or from English,
    /// so anything else — Russian to German, say — has to go through it. Costs
    /// two passes and compounds the error of both, which is why a direct model
    /// is always preferred when one exists.
    Pivot,
}

/// Works out how `source` -> `target` can be translated, if at all.
pub async fn route(source: &str, target: &str) -> Option<Route> {
    if source == target {
        return None;
    }
    let entries = catalogue().await.ok()?;
    let has = |from: &str, to: &str| entries.iter().any(|e| e.from == from && e.to == to);

    if has(source, target) {
        return Some(Route::Direct);
    }
    if source != "en" && target != "en" && has(source, "en") && has("en", target) {
        return Some(Route::Pivot);
    }
    None
}

/// The directions that must be on disk to serve `route`.
pub fn legs(source: &str, target: &str, route: &Route) -> Vec<(String, String)> {
    match route {
        Route::Direct => vec![(source.to_string(), target.to_string())],
        Route::Pivot => vec![
            (source.to_string(), "en".to_string()),
            ("en".to_string(), target.to_string()),
        ],
    }
}

/// Directions already on disk, without touching the network.
///
/// The offline fallback for `list_available`: the pair is recovered from the
/// directory name, which is why that name is exactly `{from}{to}` with
/// two-letter codes.
pub fn list_downloaded(cache_root: &Path) -> Vec<ModelEntry> {
    let root = cache_root.join("translation-models");
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.len() != 4 || !name.chars().all(|c| c.is_ascii_lowercase()) {
            continue;
        }
        let (from, to) = name.split_at(2);
        if !is_downloaded(cache_root, from, to) {
            continue;
        }
        let size_bytes = std::fs::read_dir(entry.path())
            .map(|files| {
                files
                    .flatten()
                    .filter_map(|f| f.metadata().ok())
                    .map(|m| m.len())
                    .sum()
            })
            .unwrap_or(0);
        out.push(ModelEntry {
            from: from.to_string(),
            to: to.to_string(),
            downloaded: true,
            size_bytes,
        });
    }
    out.sort_by(|a, b| (&a.from, &a.to).cmp(&(&b.from, &b.to)));
    out
}

/// Deletes a downloaded direction, returning whether anything was removed.
pub fn remove(cache_root: &Path, source: &str, target: &str) -> Result<bool, ModelError> {
    let dir = model_dir(cache_root, source, target);
    if !dir.is_dir() {
        return Ok(false);
    }
    std::fs::remove_dir_all(&dir).map_err(|e| ModelError::Io(e.to_string()))?;
    Ok(true)
}

/// Downloads a direction into the cache, verifying each file's sha256.
///
/// `on_progress` is called with (downloaded_bytes, total_bytes) so the UI can
/// show something during a ~22 MB fetch rather than appearing frozen.
pub async fn download<F>(
    cache_root: &Path,
    source: &str,
    target: &str,
    mut on_progress: F,
) -> Result<PathBuf, ModelError>
where
    F: FnMut(u64, u64),
{
    // One download per direction at a time. The reverse of a fresh pair is
    // fetched in the background (`spawn_reverse_download`), so a reader can
    // ask for that same direction while it is still arriving — and the two
    // would write the same `.part` files, one renaming them out from under
    // the other. The second waits, then finds the model already there.
    let slot = {
        static IN_FLIGHT: std::sync::OnceLock<
            Mutex<std::collections::HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>,
        > = std::sync::OnceLock::new();
        let map = IN_FLIGHT.get_or_init(Default::default);
        let mut map = map.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(format!("{source}{target}")).or_default().clone()
    };
    let _guard = slot.lock().await;
    if is_downloaded(cache_root, source, target) {
        return Ok(model_dir(cache_root, source, target));
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .https_only(true)
        .build()
        .map_err(|e| ModelError::Network(e.to_string()))?;

    let records: RecordsResponse = client
        .get(RECORDS_URL)
        .send()
        .await
        .map_err(|e| ModelError::Network(e.to_string()))?
        .json()
        .await
        .map_err(|e| ModelError::Network(e.to_string()))?;

    let base_url = client
        .get(SERVER_URL)
        .send()
        .await
        .map_err(|e| ModelError::Network(e.to_string()))?
        .json::<ServerInfo>()
        .await
        .map_err(|e| ModelError::Network(e.to_string()))?
        .capabilities
        .attachments
        .base_url;

    let wanted = select_files(&records.data, source, target)
        .ok_or_else(|| ModelError::NoSuchPair(source.to_string(), target.to_string()))?;

    let dir = model_dir(cache_root, source, target);
    std::fs::create_dir_all(&dir).map_err(|e| ModelError::Io(e.to_string()))?;

    let total: u64 = wanted.iter().map(|r| r.attachment.size).sum();
    let mut done: u64 = 0;
    on_progress(0, total);

    // A leftover from an unfinished or mismatched set must not count.
    let _ = std::fs::remove_file(dir.join(COMPLETE_MARKER));

    for record in &wanted {
        let dest = dir.join(&record.name);
        // Every release names its files the same, so an existing file is only
        // the one wanted if its contents match — reusing on name alone is how
        // a 1.0 model came to sit beside a 2.1 vocabulary.
        let reusable = std::fs::read(&dest)
            .map(|bytes| {
                bytes.len() as u64 == record.attachment.size
                    && sha256_hex(&bytes) == record.attachment.hash
            })
            .unwrap_or(false);
        if reusable {
            done += record.attachment.size;
            on_progress(done, total);
            continue;
        }

        let url = format!("{base_url}{}", record.attachment.location);
        let bytes = client
            .get(&url)
            .send()
            .await
            .map_err(|e| ModelError::Network(e.to_string()))?
            .bytes()
            .await
            .map_err(|e| ModelError::Network(e.to_string()))?;

        let digest = sha256_hex(&bytes);
        if digest != record.attachment.hash {
            return Err(ModelError::Checksum(record.name.clone()));
        }

        let tmp = dest.with_extension("part");
        std::fs::write(&tmp, &bytes).map_err(|e| ModelError::Io(e.to_string()))?;
        std::fs::rename(&tmp, &dest).map_err(|e| ModelError::Io(e.to_string()))?;

        done += record.attachment.size;
        on_progress(done, total);
    }

    let release = wanted
        .first()
        .and_then(|r| r.version.clone())
        .unwrap_or_else(|| "unversioned".to_string());
    std::fs::write(dir.join(COMPLETE_MARKER), release).map_err(|e| ModelError::Io(e.to_string()))?;
    Ok(dir)
}

/// Picks the model, vocab and (if published) shortlist for one direction,
/// all from one release, preferring the smaller "tiny" model.
///
/// The index carries several releases of every direction, and each file was
/// once picked on its own — the first model, the first vocab, the first
/// shortlist. For English → German that paired the 1.0 model with the 2.1
/// vocabulary and shortlist, and the engine produced control characters and
/// `__source__` tokens instead of German. Files are now chosen as a set: the
/// model first, then the vocab and shortlist of that same release.
fn select_files<'a>(records: &'a [Record], source: &str, target: &str) -> Option<Vec<&'a Record>> {
    let pair: Vec<&Record> = records
        .iter()
        .filter(|r| {
            r.from_lang.as_deref() == Some(source)
                && r.to_lang.as_deref() == Some(target)
                && crate::safe_name::is_plain_file_name(&r.name)
        })
        .collect();
    let of = |kind: &str, version: &Option<String>| {
        pair.iter()
            .copied()
            .find(|r| r.file_type.as_deref() == Some(kind) && &r.version == version)
    };

    let mut models: Vec<&Record> = pair
        .iter()
        .copied()
        .filter(|r| r.file_type.as_deref() == Some("model"))
        .collect();
    // Tiny before base, then newest release first.
    models.sort_by(|a, b| {
        let tiny = |r: &Record| r.attachment.size < BASE_MODEL_MIN_BYTES;
        tiny(b)
            .cmp(&tiny(a))
            .then_with(|| release_key(&b.version).cmp(&release_key(&a.version)))
    });

    models.into_iter().find_map(|model| {
        let vocab = of("vocab", &model.version)?;
        let mut chosen = vec![model, vocab];
        if let Some(lex) = of("lex", &model.version) {
            chosen.push(lex);
        }
        Some(chosen)
    })
}

/// "2.1" → [2, 1], for ordering releases; anything unparsable sorts first.
fn release_key(version: &Option<String>) -> Vec<u32> {
    version
        .as_deref()
        .unwrap_or("")
        .split('.')
        .map(|part| part.trim_start_matches(|c: char| !c.is_ascii_digit()).parse().unwrap_or(0))
        .collect()
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_language_code_cannot_leave_the_models_directory() {
        let root = Path::new("cache");
        assert_eq!(model_dir(root, "ru", "en"), root.join("translation-models").join("ruen"));
        for (s, t) in [("..", "/.."), ("..", "\\.."), ("ru", "../.."), ("", "en"), ("r/u", "en"), ("ru", "e:n")] {
            let dir = model_dir(root, s, t);
            assert_eq!(dir, root.join("translation-models").join(".invalid"), "{s:?} {t:?}");
        }
    }

    fn record(name: &str, from: &str, to: &str, kind: &str, size: u64) -> Record {
        Record {
            name: name.to_string(),
            from_lang: Some(from.to_string()),
            to_lang: Some(to.to_string()),
            file_type: Some(kind.to_string()),
            version: Some("1.0".to_string()),
            attachment: Attachment {
                location: format!("loc/{name}"),
                hash: "deadbeef".to_string(),
                size,
            },
        }
    }

    /// The record's name becomes a path under the model directory. It
    /// arrives over the network, so a record that names something outside
    /// that directory is not a model this app will fetch — the checksum in
    /// the same record says what the bytes are, never where they may land.
    #[test]
    fn a_record_naming_a_path_outside_the_model_directory_is_not_selected() {
        let mut escaping = record("../../settings.json", "ru", "en", "model", 1);
        escaping.name = "../../settings.json".into();
        let records = vec![
            escaping,
            record("model.ruen.intgemm.alphas.bin", "ru", "en", "model", 1),
            record("vocab.ruen.spm", "ru", "en", "vocab", 1),
        ];

        let chosen = select_files(&records, "ru", "en").expect("the real pair is still usable");
        assert!(
            chosen.iter().all(|r| r.name != "../../settings.json"),
            "an escaping name was selected for download"
        );
    }

    #[test]
    fn selects_the_three_files_for_a_direction() {
        let records = vec![
            record("model.ruen.bin", "ru", "en", "model", 17_000_000),
            record("vocab.ruen.spm", "ru", "en", "vocab", 900_000),
            record("lex.ruen.bin", "ru", "en", "lex", 4_000_000),
            record("model.enru.bin", "en", "ru", "model", 17_000_000),
        ];
        let chosen = select_files(&records, "ru", "en").expect("found");
        assert_eq!(chosen.len(), 3);
        assert!(chosen.iter().all(|r| r.from_lang.as_deref() == Some("ru")));
    }

    #[test]
    fn prefers_the_tiny_model_over_base() {
        let records = vec![
            record("model.enru.base.bin", "en", "ru", "model", 45_000_000),
            record("model.enru.tiny.bin", "en", "ru", "model", 17_000_000),
            record("vocab.enru.spm", "en", "ru", "vocab", 900_000),
        ];
        let chosen = select_files(&records, "en", "ru").expect("found");
        let model = chosen
            .iter()
            .find(|r| r.file_type.as_deref() == Some("model"))
            .unwrap();
        assert_eq!(model.name, "model.enru.tiny.bin");
    }

    /// Some directions ship no shortlist; that must not make the pair
    /// unusable, only slower.
    #[test]
    fn a_missing_shortlist_is_not_fatal() {
        let records = vec![
            record("model.ruen.bin", "ru", "en", "model", 17_000_000),
            record("vocab.ruen.spm", "ru", "en", "vocab", 900_000),
        ];
        let chosen = select_files(&records, "ru", "en").expect("found");
        assert_eq!(chosen.len(), 2);
    }

    #[test]
    fn a_missing_model_means_the_pair_is_unavailable() {
        let records = vec![record("vocab.xxyy.spm", "xx", "yy", "vocab", 900_000)];
        assert!(select_files(&records, "xx", "yy").is_none());
    }

    #[test]
    fn is_downloaded_needs_both_model_and_vocab() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        assert!(!is_downloaded(root, "ru", "en"));

        let pair_dir = model_dir(root, "ru", "en");
        std::fs::create_dir_all(&pair_dir).unwrap();
        std::fs::write(pair_dir.join("model.ruen.intgemm.alphas.bin"), b"x").unwrap();
        assert!(!is_downloaded(root, "ru", "en"), "vocab still missing");

        std::fs::write(pair_dir.join("vocab.ruen.spm"), b"x").unwrap();
        assert!(
            !is_downloaded(root, "ru", "en"),
            "files without the completion marker may be a mixed set"
        );

        std::fs::write(pair_dir.join(COMPLETE_MARKER), b"2.1").unwrap();
        assert!(is_downloaded(root, "ru", "en"));
    }

    fn versioned(name: &str, kind: &str, version: &str, size: u64) -> Record {
        let mut r = record(name, "en", "de", kind, size);
        r.version = Some(version.to_string());
        r
    }

    /// The real English → German index: a tiny model only in 1.0, vocab and
    /// shortlist in 1.0, 2.0 and 2.1. Picking each file on its own paired the
    /// 1.0 model with 2.1 files and produced garbage.
    #[test]
    fn model_vocab_and_shortlist_come_from_one_release() {
        let records = vec![
            versioned("model.ende.intgemm.alphas.bin", "model", "2.1", 31_561_787),
            versioned("vocab.ende.spm", "vocab", "2.1", 810_073),
            versioned("lex.50.50.ende.s2t.bin", "lex", "2.1", 4_347_672),
            versioned("vocab.ende.spm", "vocab", "2.0", 810_073),
            versioned("model.ende.intgemm.alphas.bin", "model", "2.0", 31_561_787),
            versioned("lex.50.50.ende.s2t.bin", "lex", "2.0", 4_348_468),
            versioned("vocab.ende.spm", "vocab", "1.0", 784_269),
            versioned("model.ende.intgemm.alphas.bin", "model", "1.0", 17_140_835),
            versioned("lex.50.50.ende.s2t.bin", "lex", "1.0", 3_943_644),
        ];
        let chosen = select_files(&records, "en", "de").expect("found");
        assert_eq!(chosen.len(), 3);
        assert!(
            chosen.iter().all(|r| r.version.as_deref() == Some("1.0")),
            "mixed releases: {:?}",
            chosen.iter().map(|r| (&r.name, &r.version)).collect::<Vec<_>>()
        );
    }

    /// Among base models only, the newest release wins — as a whole set.
    #[test]
    fn the_newest_release_is_preferred_among_equals() {
        let records = vec![
            versioned("model.ende.bin", "model", "2.0", 31_000_000),
            versioned("vocab.ende.spm", "vocab", "2.0", 810_000),
            versioned("model.ende.bin", "model", "2.1", 31_000_000),
            versioned("vocab.ende.spm", "vocab", "2.1", 810_001),
        ];
        let chosen = select_files(&records, "en", "de").expect("found");
        assert!(chosen.iter().all(|r| r.version.as_deref() == Some("2.1")));
    }

    #[test]
    fn sha256_matches_a_known_value() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }
}
