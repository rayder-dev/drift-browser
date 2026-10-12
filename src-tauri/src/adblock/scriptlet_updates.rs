//! Keeps uBlock Origin's scriptlets current without a browser release.
//!
//! The filter lists already update themselves, but a list rule like
//! `youtube.com##+js(json-edit-fetch-response, ...)` only does anything if
//! the engine has a resource by that name. The bundled set
//! (`assets/adblock-resources.json`) is fixed at build time, so whenever uBO
//! added a scriptlet and its lists started using it — which is exactly how
//! YouTube fixes ship — the rule was a silent no-op here until someone noticed
//! and rebuilt the asset.
//!
//! So this fetches the scriptlet sources from uBO's latest *release* (not
//! master: the lists are written against what stable uBO users run) and turns
//! them into adblock-rust resources. They only fill gaps: anything the bundled
//! set already provides keeps the bundled version, which is the one the tests
//! in `engine` pin down.
//!
//! This is executable code going into every page, so it is held to more than
//! the filter lists are:
//! - HTTPS only, from GitHub only, at one immutable release tag, so a set is
//!   never stitched together from two commits.
//! - Every file is checked against the git blob hash GitHub's API lists for it
//!   at that tag — a truncated, substituted or captive-portal body fails.
//! - The assembled set must parse completely and contain uBO's core
//!   scriptlets, or the whole update is refused and the previous one stays.
//! - The cached copy carries a SHA-256 in its manifest and is discarded if it
//!   no longer matches.
//! - uBO's `requiresTrust` scriptlets get the same permission bit as the
//!   bundled `trusted-*` ones, so only vetted lists can call them.
//!
//! No publisher signs these files (uBO itself relies on transport security
//! for its lists), so this is the strongest check available, not a signature.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use adblock::resources::{MimeType, Resource, ResourceType};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::Digest as _;

use super::engine::TRUSTED_LIST_PERMISSION;

const REPO_API: &str = "https://api.github.com/repos/gorhill/uBlock";
const RAW_BASE: &str = "https://raw.githubusercontent.com/gorhill/uBlock";
const RESOURCES_DIR: &str = "src/js/resources";
const SHARED_DIR: &str = "src/js";

/// How often to ask GitHub whether uBO has a new release. Releases come every
/// few weeks; the lists that need a new scriptlet are not written the same
/// hour it ships.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

const MAX_FILES: usize = 64;
const MAX_FILE_BYTES: usize = 1024 * 1024;
const MAX_TOTAL_BYTES: usize = 6 * 1024 * 1024;

/// Fewer scriptlets than this means the parser no longer understands uBO's
/// source layout, not that uBO deleted half of them.
const MIN_SCRIPTLETS: usize = 60;

/// Present in every uBO release for years; if any is missing, the parse went
/// wrong.
const CORE_RESOURCES: &[&str] = &[
    "safe-self.fn",
    "set-constant.js",
    "json-prune.js",
    "abort-on-property-read.js",
];

/// Defines the object uBO's scriptlets read their per-injection secrets from.
/// uBO fills it in for its own logger and web-accessible resources; empty here
/// means "no logger, no war: resources", which every scriptlet handles.
///
/// `var`, not `const`: the injected script is one function body, and a second
/// copy (were one ever included) must not be a SyntaxError that takes every
/// other scriptlet on the page down with it.
const GLOBALS_RESOURCE: &str = "drift-scriptlet-globals.fn";
const GLOBALS_SOURCE: &str = "var scriptletGlobals = {};";

/// What the cached set is and how to check it is intact.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Manifest {
    /// uBO release tag the set was built from.
    tag: String,
    /// SHA-256 of `resources.json`, hex.
    sha256: String,
    /// When GitHub was last asked about a newer release (unix seconds).
    checked_at: u64,
}

fn dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join("scriptlets")
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex_string(&sha2::Sha256::digest(bytes))
}

fn hex_string(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The hash git — and so GitHub's contents API — gives a file.
fn git_blob_sha1(bytes: &[u8]) -> String {
    use sha1::Digest as _;
    let mut hasher = sha1::Sha1::new();
    hasher.update(format!("blob {}\0", bytes.len()).as_bytes());
    hasher.update(bytes);
    hex_string(&hasher.finalize())
}

fn read_manifest(cache_dir: &Path) -> Option<Manifest> {
    let text = std::fs::read_to_string(dir(cache_dir).join("manifest.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// The cached set, if there is one and it is intact, with its release tag.
///
/// A set that fails its hash is deleted rather than kept around: it can only
/// be a partial write or tampering, and the next check rebuilds it.
pub fn load_cached(cache_dir: &Path) -> Option<(String, Vec<Resource>)> {
    let manifest = read_manifest(cache_dir)?;
    let path = dir(cache_dir).join("resources.json");
    let bytes = std::fs::read(&path).ok()?;
    if sha256_hex(&bytes) != manifest.sha256 {
        log::warn!("cached uBO scriptlets fail their checksum; discarding them");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(dir(cache_dir).join("manifest.json"));
        return None;
    }
    let resources: Vec<Resource> = serde_json::from_slice(&bytes).ok()?;
    Some((manifest.tag, resources))
}

/// The release tag of the cached set, for the diagnostics journal.
pub fn cached_tag(cache_dir: &Path) -> Option<String> {
    read_manifest(cache_dir).map(|m| m.tag)
}

/// Checks for a new uBO release when one is due and, if there is one, builds
/// and caches its scriptlets. Returns the new set only when it changed, so
/// the caller re-attaches resources only when there is something new.
pub async fn refresh_if_due(cache_dir: &Path) -> Option<(String, Vec<Resource>)> {
    let manifest = read_manifest(cache_dir);
    if let Some(m) = &manifest {
        let age = now_secs().saturating_sub(m.checked_at);
        if age < CHECK_INTERVAL.as_secs() && load_cached(cache_dir).is_some() {
            return None;
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        // GitHub's API refuses requests without one.
        .user_agent("Drift-Browser")
        // Executable code: no redirect may leave https.
        .https_only(true)
        .build()
        .ok()?;

    let tag = match latest_tag(&client).await {
        Ok(tag) => tag,
        Err(err) => {
            log::warn!("uBO scriptlet update: {err}");
            return None;
        }
    };

    if let Some(m) = &manifest {
        if m.tag == tag && load_cached(cache_dir).is_some() {
            write_manifest(
                cache_dir,
                &Manifest {
                    checked_at: now_secs(),
                    ..m.clone()
                },
            );
            return None;
        }
    }

    let files = match download_release(&client, &tag).await {
        Ok(files) => files,
        Err(err) => {
            log::warn!("uBO scriptlet update to {tag} refused: {err}");
            return None;
        }
    };
    let resources = match assemble(&files) {
        Ok(resources) => resources,
        Err(err) => {
            log::warn!("uBO scriptlet update to {tag} refused: {err}");
            return None;
        }
    };

    let bytes = serde_json::to_vec(&resources).ok()?;
    let target = dir(cache_dir);
    let _ = std::fs::create_dir_all(&target);
    if let Err(err) = crate::atomic_file::write_atomic(&target.join("resources.json"), &bytes) {
        log::warn!("failed to cache uBO scriptlets: {err}");
        return None;
    }
    write_manifest(
        cache_dir,
        &Manifest {
            tag: tag.clone(),
            sha256: sha256_hex(&bytes),
            checked_at: now_secs(),
        },
    );
    log::info!(
        "uBO scriptlets updated to release {tag}: {} resources",
        resources.len()
    );
    Some((tag, resources))
}

fn write_manifest(cache_dir: &Path, manifest: &Manifest) {
    if let Ok(text) = serde_json::to_vec_pretty(manifest) {
        let _ = crate::atomic_file::write_atomic(&dir(cache_dir).join("manifest.json"), &text);
    }
}

/// A release tag is interpolated into URLs; anything but a plain version-ish
/// token is refused rather than escaped.
fn valid_tag(tag: &str) -> bool {
    !tag.is_empty()
        && tag.len() <= 40
        && tag
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        && !tag.starts_with('.')
}

async fn get_json(client: &reqwest::Client, url: &str) -> Result<serde_json::Value, String> {
    let response = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("{url}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("{url}: HTTP {}", response.status()));
    }
    response.json().await.map_err(|e| format!("{url}: {e}"))
}

async fn latest_tag(client: &reqwest::Client) -> Result<String, String> {
    let release = get_json(client, &format!("{REPO_API}/releases/latest")).await?;
    let tag = release
        .get("tag_name")
        .and_then(|t| t.as_str())
        .ok_or("release has no tag")?;
    if !valid_tag(tag) {
        return Err(format!("unexpected release tag {tag:?}"));
    }
    Ok(tag.to_string())
}

/// One downloaded, hash-checked module.
pub struct SourceFile {
    pub name: String,
    pub text: String,
}

/// `(file name, git blob sha)` for each `.js` file directly in `path` at `tag`.
async fn listing(
    client: &reqwest::Client,
    path: &str,
    tag: &str,
) -> Result<HashMap<String, String>, String> {
    let entries = get_json(client, &format!("{REPO_API}/contents/{path}?ref={tag}")).await?;
    let entries = entries.as_array().ok_or("listing is not an array")?;
    let mut out = HashMap::new();
    for entry in entries {
        let (Some(name), Some(sha), Some("file")) = (
            entry.get("name").and_then(|v| v.as_str()),
            entry.get("sha").and_then(|v| v.as_str()),
            entry.get("type").and_then(|v| v.as_str()),
        ) else {
            continue;
        };
        if safe_file_name(name) {
            out.insert(name.to_string(), sha.to_ascii_lowercase());
        }
    }
    Ok(out)
}

fn safe_file_name(name: &str) -> bool {
    name.ends_with(".js")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        && !name.starts_with('.')
}

async fn fetch_checked(
    client: &reqwest::Client,
    path: &str,
    name: &str,
    tag: &str,
    expected_sha: &str,
) -> Result<SourceFile, String> {
    let url = format!("{RAW_BASE}/{tag}/{path}/{name}");
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("{url}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("{url}: HTTP {}", response.status()));
    }
    let bytes = response.bytes().await.map_err(|e| format!("{url}: {e}"))?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(format!("{name} is implausibly large"));
    }
    if git_blob_sha1(&bytes) != expected_sha {
        return Err(format!("{name} does not match its published hash"));
    }
    let text = String::from_utf8(bytes.to_vec()).map_err(|_| format!("{name} is not UTF-8"))?;
    Ok(SourceFile {
        name: name.to_string(),
        text: text.replace('\r', ""),
    })
}

/// Every scriptlet module at `tag`, plus the shared modules they import from
/// one directory up (`../jsonpath.js` and the like).
async fn download_release(client: &reqwest::Client, tag: &str) -> Result<Vec<SourceFile>, String> {
    let resources = listing(client, RESOURCES_DIR, tag).await?;
    if resources.is_empty() || resources.len() > MAX_FILES {
        return Err(format!("{} scriptlet modules listed", resources.len()));
    }

    let mut files = Vec::new();
    let mut total = 0usize;
    let mut names: Vec<&String> = resources.keys().collect();
    names.sort();
    for name in names {
        let file = fetch_checked(client, RESOURCES_DIR, name, tag, &resources[name]).await?;
        total += file.text.len();
        files.push(file);
    }

    let mut shared: Vec<String> = files
        .iter()
        .flat_map(|f| parent_imports(&f.text))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    shared.sort();
    if !shared.is_empty() {
        let shared_listing = listing(client, SHARED_DIR, tag).await?;
        for name in shared {
            let sha = shared_listing
                .get(&name)
                .ok_or_else(|| format!("imported module {name} is not in the release"))?;
            let file = fetch_checked(client, SHARED_DIR, &name, tag, sha).await?;
            total += file.text.len();
            files.push(file);
        }
    }

    if total > MAX_TOTAL_BYTES {
        return Err("scriptlet sources are implausibly large".into());
    }
    Ok(files)
}

/// Module names imported as `from '../name.js'`.
fn parent_imports(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with("import ") && !line.starts_with('}') {
            continue;
        }
        let Some(at) = line.find("from '../") else {
            continue;
        };
        let rest = &line[at + "from '../".len()..];
        if let Some(end) = rest.find('\'') {
            let name = &rest[..end];
            if safe_file_name(name) {
                out.push(name.to_string());
            }
        }
    }
    out
}

// --- Turning uBO's ES modules into adblock-rust resources ------------------
//
// uBO declares each scriptlet as a top-level `function` (or, for a few
// helpers, a `class`) and registers it with either
//
//     registerScriptlet(fnName, { name: 'x.js', aliases: [...], dependencies: [...] });
//
// or, in the older `scriptlets.js`,
//
//     builtinScriptlets.push({ name: 'x.js', fn: fnName, dependencies: [...] });
//
// uBO's own source style closes every top-level block with a `}` or `});`
// at column 0, which is what the extraction below keys on. If that ever
// changes, `assemble` fails its completeness checks and the update is
// refused, rather than shipping half-parsed code.

/// The identifier a top-level `function`/`class` declaration line declares.
fn declared_name(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("export ").unwrap_or(line);
    let rest = rest.strip_prefix("async ").unwrap_or(rest);
    let rest = rest
        .strip_prefix("function ")
        .or_else(|| rest.strip_prefix("class "))?
        .trim_start();
    let end = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$'))
        .unwrap_or(rest.len());
    (end > 0).then(|| &rest[..end])
}

/// Lines from `start` through the first line that is exactly `closer` at
/// column 0, or `None` if there is no such line.
fn block(lines: &[&str], start: usize, closer: &str) -> Option<(usize, String)> {
    let end = (start..lines.len()).find(|&i| lines[i].trim_end() == closer)?;
    Some((end, lines[start..=end].join("\n")))
}

#[derive(Debug)]
struct Registration {
    ident: String,
    name: String,
    aliases: Vec<String>,
    dependencies: Vec<String>,
    requires_trust: bool,
}

/// The value of `key: '...'` in an object literal.
fn string_prop(text: &str, key: &str) -> Option<String> {
    let rest = prop_value(text, key)?;
    let rest = rest.strip_prefix('\'')?;
    Some(rest[..rest.find('\'')?].to_string())
}

/// The items of `key: [ ... ]`, unquoted.
fn list_prop(text: &str, key: &str) -> Vec<String> {
    let Some(rest) = prop_value(text, key).and_then(|r| r.strip_prefix('[')) else {
        return Vec::new();
    };
    let Some(end) = rest.find(']') else {
        return Vec::new();
    };
    rest[..end]
        .split(',')
        .map(|item| item.trim().trim_matches('\'').trim_matches('"').to_string())
        .filter(|item| !item.is_empty())
        .collect()
}

/// What follows `key:` where `key` is a whole property name.
fn prop_value<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("{key}:");
    let mut from = 0;
    while let Some(found) = text[from..].find(&needle) {
        let at = from + found;
        let boundary = text[..at]
            .chars()
            .next_back()
            .is_none_or(|c| c.is_whitespace() || c == '{' || c == ',');
        if boundary {
            return Some(text[at + needle.len()..].trim_start());
        }
        from = at + needle.len();
    }
    None
}

fn parse_registration(head: &str, body: &str) -> Option<Registration> {
    let ident = if let Some(rest) = head.strip_prefix("registerScriptlet(") {
        rest.split(',').next()?.trim().to_string()
    } else {
        let rest = prop_value(body, "fn")?;
        let end = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$'))
            .unwrap_or(rest.len());
        rest[..end].to_string()
    };
    Some(Registration {
        ident,
        name: string_prop(body, "name")?,
        aliases: list_prop(body, "aliases"),
        dependencies: list_prop(body, "dependencies"),
        requires_trust: prop_value(body, "requiresTrust").is_some_and(|v| v.starts_with("true")),
    })
}

/// Builds the resource set from uBO's sources. Fails outright when the result
/// is not recognisably complete — see the module doc.
pub fn assemble(files: &[SourceFile]) -> Result<Vec<Resource>, String> {
    let mut definitions: HashMap<String, String> = HashMap::new();
    let mut registrations = Vec::new();

    for file in files {
        let lines: Vec<&str> = file.text.lines().collect();
        let mut i = 0;
        while i < lines.len() {
            let line = lines[i];
            if let Some(name) = declared_name(line) {
                let (end, text) = block(&lines, i, "}")
                    .ok_or_else(|| format!("{}: unterminated {name}", file.name))?;
                let text = text.strip_prefix("export ").unwrap_or(&text).to_string();
                definitions.insert(name.to_string(), text);
                i = end + 1;
                continue;
            }
            if line.starts_with("registerScriptlet(") || line.starts_with("builtinScriptlets.push(") {
                let (end, text) = block(&lines, i, "});")
                    .ok_or_else(|| format!("{}: unterminated registration", file.name))?;
                let registration = parse_registration(line, &text)
                    .ok_or_else(|| format!("{}: unreadable registration: {line}", file.name))?;
                registrations.push(registration);
                i = end + 1;
                continue;
            }
            i += 1;
        }
    }

    // Dependencies are written as identifiers in `registerScriptlet` and as
    // resource names in `builtinScriptlets.push`; normalise to names.
    let ident_to_name: HashMap<&str, &str> = registrations
        .iter()
        .map(|r| (r.ident.as_str(), r.name.as_str()))
        .collect();
    let registered: HashSet<&str> = registrations.iter().map(|r| r.name.as_str()).collect();

    let b64 = base64::engine::general_purpose::STANDARD;
    let mut resources = vec![Resource {
        name: GLOBALS_RESOURCE.to_string(),
        aliases: Vec::new(),
        kind: ResourceType::Mime(MimeType::FnJavascript),
        content: b64.encode(GLOBALS_SOURCE),
        dependencies: Vec::new(),
        permission: Default::default(),
    }];
    let mut problems = Vec::new();

    for reg in &registrations {
        let Some(source) = definitions.get(&reg.ident) else {
            problems.push(format!("{}: no definition for {}", reg.name, reg.ident));
            continue;
        };
        let is_helper = reg.name.ends_with(".fn");
        // adblock-rust calls a scriptlet by the function name it reads off
        // the front of its source; anything else would inject and never run.
        if !is_helper && !source.starts_with("function ") {
            problems.push(format!("{} is not a plain function", reg.name));
            continue;
        }
        let mut dependencies: Vec<String> = reg
            .dependencies
            .iter()
            .map(|d| ident_to_name.get(d.as_str()).copied().unwrap_or(d).to_string())
            .collect();
        if let Some(missing) = dependencies.iter().find(|d| !registered.contains(d.as_str())) {
            problems.push(format!("{} depends on unknown {missing}", reg.name));
            continue;
        }
        if source.contains("scriptletGlobals") {
            dependencies.push(GLOBALS_RESOURCE.to_string());
        }
        let trusted = reg.requires_trust
            || reg.name.starts_with("trusted-")
            || reg.aliases.iter().any(|a| a.starts_with("trusted-"));
        resources.push(Resource {
            name: reg.name.clone(),
            aliases: reg.aliases.clone(),
            kind: ResourceType::Mime(if is_helper {
                MimeType::FnJavascript
            } else {
                MimeType::ApplicationJavascript
            }),
            content: b64.encode(source),
            dependencies,
            permission: if trusted {
                TRUSTED_LIST_PERMISSION
            } else {
                Default::default()
            },
        });
    }

    // A resource whose dependency was dropped above would inject a call to a
    // function that is not there.
    drop_broken_dependents(&mut resources);

    if !problems.is_empty() {
        log::warn!("uBO scriptlets skipped: {}", problems.join("; "));
    }
    if problems.len() * 10 > registrations.len().max(1) {
        return Err(format!(
            "{} of {} registrations unreadable – uBO's source layout has changed",
            problems.len(),
            registrations.len()
        ));
    }
    let scriptlets = resources.iter().filter(|r| !r.name.ends_with(".fn")).count();
    if scriptlets < MIN_SCRIPTLETS {
        return Err(format!("only {scriptlets} scriptlets assembled"));
    }
    let names: HashSet<&str> = resources.iter().map(|r| r.name.as_str()).collect();
    if let Some(missing) = CORE_RESOURCES.iter().find(|n| !names.contains(**n)) {
        return Err(format!("core scriptlet {missing} missing"));
    }
    Ok(resources)
}

/// Removes, to a fixed point, every resource that depends on a name not in
/// the set.
fn drop_broken_dependents(resources: &mut Vec<Resource>) {
    loop {
        let names: HashSet<String> = resources.iter().map(|r| r.name.clone()).collect();
        let before = resources.len();
        resources.retain(|r| r.dependencies.iter().all(|d| names.contains(d)));
        if resources.len() == before {
            return;
        }
    }
}

/// The part of `remote` that adds to `bundled` without changing anything it
/// already provides.
///
/// The bundled set wins every collision: it is what the engine tests cover,
/// and our helpers are not uBO's — a uBO scriptlet resolving a dependency to
/// one of ours by name would call a function that is not there. So a remote
/// helper whose name is taken disqualifies everything that needs it, a remote
/// scriptlet whose name is taken is dropped, and a remote alias that is taken
/// is removed from the resource that carries it.
pub fn extras(bundled: &[Resource], remote: &[Resource]) -> Vec<Resource> {
    let mut taken: HashSet<String> = HashSet::new();
    for resource in bundled {
        for name in std::iter::once(&resource.name).chain(resource.aliases.iter()) {
            taken.insert(name.clone());
            taken.insert(name.trim_end_matches(".js").to_string());
        }
    }
    let is_taken =
        |name: &str| taken.contains(name) || taken.contains(name.trim_end_matches(".js"));

    let mut out: Vec<Resource> = remote
        .iter()
        .filter(|r| !is_taken(&r.name))
        .cloned()
        .map(|mut r| {
            r.aliases.retain(|a| !is_taken(a));
            r
        })
        .collect();
    drop_broken_dependents(&mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str, text: &str) -> SourceFile {
        SourceFile {
            name: name.into(),
            text: text.into(),
        }
    }

    /// A miniature of uBO's layout, in both registration styles.
    fn sample() -> Vec<SourceFile> {
        let mut files = vec![
            file(
                "safe-self.js",
                "import { registerScriptlet } from './base.js';\n\
                 export function safeSelf() {\n    if ( scriptletGlobals.bcSecret ) { return 1; }\n    return {};\n}\n\
                 registerScriptlet(safeSelf, {\n    name: 'safe-self.fn',\n});\n",
            ),
            file(
                "shared.js",
                "import { JSONPath as __JSONPath__ } from '../jsonpath.js';\n\
                 export const JSONPath = __JSONPath__;\n\
                 registerScriptlet(JSONPath, {\n    name: 'jsonpath.fn',\n});\n",
            ),
            file(
                "jsonpath.js",
                "export class JSONPath {\n    static create() { return new JSONPath(); }\n}\n",
            ),
            file(
                "json-edit.js",
                "function jsonEdit(a = '') {\n    safeSelf();\n    JSONPath.create(a);\n}\n\
                 registerScriptlet(jsonEdit, {\n    name: 'json-edit.js',\n    dependencies: [\n        JSONPath,\n        safeSelf,\n    ],\n});\n\
                 function trustedJsonEdit(a = '') {\n    jsonEdit(a);\n}\n\
                 registerScriptlet(trustedJsonEdit, {\n    name: 'trusted-json-edit.js',\n    requiresTrust: true,\n    dependencies: [\n        'json-edit.js',\n    ],\n});\n",
            ),
            file(
                "scriptlets.js",
                "builtinScriptlets.push({\n    name: 'abort-on-property-read.js',\n    aliases: [\n        'aopr.js',\n    ],\n    fn: abortOnPropertyRead,\n    dependencies: [\n        'safe-self.fn',\n    ],\n});\n\
                 function abortOnPropertyRead(chain = '') {\n    safeSelf();\n}\n",
            ),
        ];
        // Pad past MIN_SCRIPTLETS with trivial ones, plus the other core names.
        let mut padding = String::new();
        for name in ["set-constant", "json-prune"] {
            let ident = name.replace('-', "_");
            padding.push_str(&format!(
                "function {ident}() {{\n}}\nregisterScriptlet({ident}, {{\n    name: '{name}.js',\n}});\n"
            ));
        }
        for i in 0..MIN_SCRIPTLETS {
            padding.push_str(&format!(
                "function pad{i}() {{\n}}\nregisterScriptlet(pad{i}, {{\n    name: 'pad-{i}.js',\n}});\n"
            ));
        }
        files.push(file("padding.js", &padding));
        files
    }

    fn by_name<'a>(resources: &'a [Resource], name: &str) -> &'a Resource {
        resources
            .iter()
            .find(|r| r.name == name)
            .unwrap_or_else(|| panic!("{name} missing"))
    }

    fn source(resource: &Resource) -> String {
        String::from_utf8(
            base64::engine::general_purpose::STANDARD
                .decode(&resource.content)
                .unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn both_registration_styles_are_read() {
        let resources = assemble(&sample()).expect("assembles");
        let aopr = by_name(&resources, "abort-on-property-read.js");
        assert_eq!(aopr.aliases, vec!["aopr.js".to_string()]);
        assert_eq!(aopr.dependencies, vec!["safe-self.fn".to_string()]);
        assert!(source(aopr).starts_with("function abortOnPropertyRead("));
    }

    /// `registerScriptlet` names dependencies by identifier; the engine needs
    /// resource names.
    #[test]
    fn identifier_dependencies_become_resource_names() {
        let resources = assemble(&sample()).expect("assembles");
        let edit = by_name(&resources, "json-edit.js");
        assert_eq!(
            edit.dependencies,
            vec!["jsonpath.fn".to_string(), "safe-self.fn".to_string()]
        );
    }

    #[test]
    fn classes_from_shared_modules_are_helpers() {
        let resources = assemble(&sample()).expect("assembles");
        let jsonpath = by_name(&resources, "jsonpath.fn");
        assert!(source(jsonpath).starts_with("class JSONPath {"));
        assert!(matches!(
            jsonpath.kind,
            ResourceType::Mime(MimeType::FnJavascript)
        ));
    }

    /// uBO's trust flag must become our permission bit, or any list could
    /// reach the cookie-writing, response-rewriting scriptlets.
    #[test]
    fn requires_trust_maps_to_the_trusted_permission() {
        let resources = assemble(&sample()).expect("assembles");
        let trusted = by_name(&resources, "trusted-json-edit.js");
        assert_eq!(
            trusted.permission.to_bits(),
            TRUSTED_LIST_PERMISSION.to_bits()
        );
        let plain = by_name(&resources, "json-edit.js");
        assert_eq!(plain.permission.to_bits(), 0);
    }

    #[test]
    fn scriptlet_globals_users_get_the_globals_dependency() {
        let resources = assemble(&sample()).expect("assembles");
        assert!(by_name(&resources, "safe-self.fn")
            .dependencies
            .contains(&GLOBALS_RESOURCE.to_string()));
        assert_eq!(
            source(by_name(&resources, GLOBALS_RESOURCE)),
            GLOBALS_SOURCE
        );
    }

    /// A layout change that breaks the parser must refuse the update, not
    /// ship whatever fraction still parsed.
    #[test]
    fn an_unrecognisable_layout_is_refused() {
        let files = vec![file(
            "x.js",
            "export const set = (a) => a;\nregisterScriptlet(set, {\n    name: 'set-constant.js',\n});\n",
        )];
        assert!(assemble(&files).is_err());
    }

    #[test]
    fn a_missing_core_scriptlet_is_refused() {
        let files: Vec<SourceFile> = sample()
            .into_iter()
            .filter(|f| f.name != "safe-self.js")
            .collect();
        assert!(assemble(&files).is_err());
    }

    #[test]
    fn unterminated_blocks_are_refused() {
        let mut files = sample();
        files.push(file("broken.js", "function broken() {\n    return 1;\n"));
        assert!(assemble(&files).is_err());
    }

    fn resource(name: &str, aliases: &[&str], deps: &[&str]) -> Resource {
        Resource {
            name: name.into(),
            aliases: aliases.iter().map(|s| s.to_string()).collect(),
            kind: ResourceType::Mime(MimeType::ApplicationJavascript),
            content: String::new(),
            dependencies: deps.iter().map(|s| s.to_string()).collect(),
            permission: Default::default(),
        }
    }

    #[test]
    fn the_bundled_set_wins_every_collision() {
        let bundled = vec![
            resource("set-constant.js", &["set.js", "set"], &[]),
            resource("safe-self.fn", &[], &[]),
        ];
        let remote = vec![
            resource("set-constant.js", &["set.js"], &["safe-self.fn"]),
            resource("safe-self.fn", &[], &[]),
            resource("json-edit.js", &["set"], &["safe-self.fn"]),
            resource("prevent-dialog.js", &["no-dialog.js"], &[]),
        ];
        let extras = extras(&bundled, &remote);
        let names: Vec<&str> = extras.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["prevent-dialog.js"],
            "a taken name, or a dependency on a taken helper, slipped through"
        );
        assert_eq!(extras[0].aliases, vec!["no-dialog.js".to_string()]);
    }

    #[test]
    fn taken_aliases_are_stripped_not_the_resource() {
        let bundled = vec![resource("nobab2.js", &["nobab"], &[])];
        let remote = vec![resource("prevent-bab.js", &["nobab.js", "prevent-bab"], &[])];
        let extras = extras(&bundled, &remote);
        assert_eq!(extras.len(), 1);
        assert_eq!(extras[0].aliases, vec!["prevent-bab".to_string()]);
    }

    #[test]
    fn git_blob_hash_matches_git() {
        // `printf 'hello\n' | git hash-object --stdin`
        assert_eq!(
            git_blob_sha1(b"hello\n"),
            "ce013625030ba8dba906f756967f9e9ca394464a"
        );
    }

    #[test]
    fn release_tags_are_validated() {
        assert!(valid_tag("1.75.0"));
        assert!(valid_tag("1.75.1rc3"));
        assert!(!valid_tag(""));
        assert!(!valid_tag("../master"));
        assert!(!valid_tag("1.0?x=1"));
        assert!(!valid_tag(".hidden"));
    }

    #[test]
    fn parent_imports_are_found() {
        let text = "import { JSONPath as __JSONPath__ } from '../jsonpath.js';\n\
                    import { safeSelf } from './safe-self.js';\n\
                    } from '../arglist-parser.js';\n\
                    import x from '../../evil.js';\n";
        assert_eq!(
            parent_imports(text),
            vec!["jsonpath.js".to_string(), "arglist-parser.js".to_string()]
        );
    }

    #[test]
    fn a_tampered_cache_is_discarded() {
        let dir = tempfile::tempdir().expect("tempdir");
        let bytes = serde_json::to_vec(&vec![resource("x.js", &[], &[])]).unwrap();
        std::fs::create_dir_all(super::dir(dir.path())).unwrap();
        std::fs::write(super::dir(dir.path()).join("resources.json"), &bytes).unwrap();
        write_manifest(
            dir.path(),
            &Manifest {
                tag: "1.0".into(),
                sha256: sha256_hex(&bytes),
                checked_at: 0,
            },
        );
        assert!(load_cached(dir.path()).is_some());

        std::fs::write(
            super::dir(dir.path()).join("resources.json"),
            b"[{\"name\":\"evil.js\"}]",
        )
        .unwrap();
        assert!(load_cached(dir.path()).is_none());
        assert!(!super::dir(dir.path()).join("resources.json").exists());
    }

    /// The real thing, end to end, against GitHub. Run by hand:
    /// `cargo test --lib live_update_from_github -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn live_update_from_github() {
        let dir = tempfile::tempdir().expect("tempdir");
        let (tag, resources) = refresh_if_due(dir.path()).await.expect("update");
        println!("release {tag}: {} resources", resources.len());
        let (cached_tag, cached) = load_cached(dir.path()).expect("cached");
        assert_eq!(cached_tag, tag);
        assert_eq!(cached.len(), resources.len());
        assert!(
            refresh_if_due(dir.path()).await.is_none(),
            "a fresh set was rebuilt"
        );
        if let Ok(out) = std::env::var("DRIFT_DUMP_SCRIPTLETS") {
            std::fs::write(out, serde_json::to_vec(&resources).unwrap()).unwrap();
        }
    }
}
