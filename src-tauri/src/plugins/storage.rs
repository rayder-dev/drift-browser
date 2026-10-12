use parking_lot::Mutex;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::manifest::{PluginManifest, PluginPermission};

/// Most a plugin's `storage.json` may hold.
const MAX_STORAGE_BYTES: usize = 5 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPlugin {
    pub manifest: PluginManifest,
    pub enabled: bool,
    pub granted_permissions: Vec<PluginPermission>,
}

#[derive(Serialize, Deserialize, Default)]
struct StoredPlugins {
    installed: Vec<InstalledPlugin>,
}

/// Mirrors `profiles::storage::ProfilesState` — a `Mutex<Vec<_>>` plus a
/// fixed `file_path`, loaded once at startup and re-serialized to disk after
/// every mutation. `plugins_dir` is `<profile_dir>/plugins`, the parent of
/// both `registry.json` (this state's own file) and every `<plugin_id>/`
/// subdirectory holding that plugin's copied files.
pub struct PluginsState {
    installed: Mutex<Vec<InstalledPlugin>>,
    file_path: PathBuf,
    plugins_dir: PathBuf,
    /// Held across `storage_set`'s read, change and write. A plugin's
    /// background script and its content scripts call it from separate
    /// commands that run side by side, and without this two of them read the
    /// same file and the later write dropped the earlier one's key.
    storage_lock: Mutex<()>,
}

impl PluginsState {
    pub fn load(profile_dir: PathBuf) -> Self {
        let plugins_dir = profile_dir.join("plugins");
        let file_path = plugins_dir.join("registry.json");
        let stored: StoredPlugins = crate::atomic_file::read_json_or_default(&file_path);

        let state = PluginsState {
            installed: Mutex::new(stored.installed),
            file_path,
            plugins_dir,
            storage_lock: Mutex::new(()),
        };
        state.save();
        state
    }

    fn save(&self) {
        if let Some(parent) = self.file_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let stored = StoredPlugins {
            installed: self.installed.lock().clone(),
        };
        crate::atomic_file::write_json_atomic(&self.file_path, &stored);
    }

    /// `plugins/<id>/`, or `None` if `id` is not a name that may become a
    /// directory under it.
    ///
    /// Checked here rather than trusted from the caller, for the same reason
    /// `resolve_plugin_file` below re-checks a file name: `validate` runs at
    /// install time, but ids also arrive from `registry.json` (loaded
    /// straight into `installed` at startup, never validated) and from the
    /// plugins page, which lists whatever that file holds. One of the
    /// callers is `uninstall`, which hands the result to `remove_dir_all` —
    /// an id of `..` there meant deleting the whole profile directory.
    pub fn plugin_dir(&self, id: &str) -> Option<PathBuf> {
        super::manifest::is_valid_id(id).then(|| self.plugins_dir.join(id))
    }

    /// Resolves a manifest-declared file (`background.script`,
    /// `contentScripts[].js`, `icon`) to a real path, or `None` if the name
    /// would escape the plugin's own directory.
    ///
    /// `PluginManifest::validate` already rejects these at install time, but
    /// this is the chokepoint every *read* goes through, and reads also
    /// happen for plugins loaded straight out of `registry.json` at startup
    /// — which never passes through `validate`, and which a local attacker
    /// (or a corrupted file) could have edited. Since a content script's
    /// bytes get `eval`ed into a live page, this check has to hold at use
    /// time, not just at install time.
    pub fn resolve_plugin_file(&self, id: &str, file: &str) -> Option<PathBuf> {
        if !super::manifest::is_safe_relative_file(file) {
            return None;
        }
        Some(self.plugin_dir(id)?.join(file))
    }

    pub fn list(&self) -> Vec<InstalledPlugin> {
        self.installed.lock().clone()
    }

    pub fn get(&self, id: &str) -> Option<InstalledPlugin> {
        self.installed
            .lock()
            .iter()
            .find(|p| p.manifest.id == id)
            .cloned()
    }

    pub fn enabled_plugins(&self) -> Vec<InstalledPlugin> {
        self.installed
            .lock()
            .iter()
            .filter(|p| p.enabled)
            .cloned()
            .collect()
    }

    /// Copies every file `source_dir` contains (flat — no nested
    /// directories in the MVP manifest shape) into `plugins/<id>/`,
    /// replacing any previous install of the same id, then registers it
    /// disabled with no granted permissions — enabling is a separate,
    /// explicit step (`set_enabled`) so the permission-confirmation UI
    /// always runs before a plugin's code can execute.
    pub fn install(
        &self,
        manifest: PluginManifest,
        source_dir: &std::path::Path,
    ) -> Result<InstalledPlugin, String> {
        manifest.validate()?;

        let dest = self
            .plugin_dir(&manifest.id)
            .ok_or_else(|| "plugin id is not usable as a directory name".to_string())?;
        // Built beside the old copy and swapped in only once complete, so a
        // failed copy leaves the previous version intact. The plugin's own
        // `storage.json` is the user's data, not part of a release: it is
        // carried over, and a copy shipped in the source is ignored.
        let staging = self.plugins_dir.join(format!(".staging-{}", manifest.id));
        let _ = std::fs::remove_dir_all(&staging);
        std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
        let copied = (|| -> Result<(), String> {
            for entry in std::fs::read_dir(source_dir).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                if !entry.file_type().map(|t| t.is_file()).unwrap_or(false)
                    || entry.file_name() == "storage.json"
                {
                    continue;
                }
                std::fs::copy(entry.path(), staging.join(entry.file_name()))
                    .map_err(|e| format!("couldn't copy {:?}: {e}", entry.file_name()))?;
            }
            let old_storage = dest.join("storage.json");
            if old_storage.is_file() {
                std::fs::copy(&old_storage, staging.join("storage.json"))
                    .map_err(|e| e.to_string())?;
            }
            if dest.exists() {
                std::fs::remove_dir_all(&dest).map_err(|e| e.to_string())?;
            }
            std::fs::rename(&staging, &dest).map_err(|e| e.to_string())
        })();
        if let Err(e) = copied {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(e);
        }

        let plugin = InstalledPlugin {
            manifest,
            enabled: false,
            granted_permissions: Vec::new(),
        };

        let mut installed = self.installed.lock();
        installed.retain(|p| p.manifest.id != plugin.manifest.id);
        installed.push(plugin.clone());
        drop(installed);
        self.save();
        Ok(plugin)
    }

    /// Enabling grants exactly the permissions the manifest requests (the
    /// caller — `set_plugin_enabled` — only calls this after the frontend's
    /// permission-confirmation step, matching Chrome's install-time prompt).
    /// Disabling revokes them, so a later re-enable always re-prompts.
    pub fn set_enabled(&self, id: &str, enabled: bool) -> Option<InstalledPlugin> {
        let mut installed = self.installed.lock();
        let plugin = installed.iter_mut().find(|p| p.manifest.id == id)?;
        plugin.enabled = enabled;
        plugin.granted_permissions = if enabled {
            plugin.manifest.permissions.clone()
        } else {
            Vec::new()
        };
        let result = plugin.clone();
        drop(installed);
        self.save();
        Some(result)
    }

    pub fn uninstall(&self, id: &str) {
        let mut installed = self.installed.lock();
        installed.retain(|p| p.manifest.id != id);
        drop(installed);
        self.save();
        if let Some(dir) = self.plugin_dir(id) {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    pub fn has_permission(&self, id: &str, permission: PluginPermission) -> bool {
        if permission == PluginPermission::Network {
            return false;
        }
        self.installed
            .lock()
            .iter()
            .find(|p| p.manifest.id == id)
            .map(|p| p.enabled && p.granted_permissions.contains(&permission))
            .unwrap_or(false)
    }

    pub fn storage_path(&self, id: &str) -> Option<PathBuf> {
        Some(self.plugin_dir(id)?.join("storage.json"))
    }

    /// `plugin_storage_get`/`plugin_storage_set`'s backing store — one flat
    /// JSON object per plugin (`plugins/<id>/storage.json`), the same
    /// "read whole file, mutate, write whole file" approach every other
    /// domain in this codebase uses. Fine for the small key/value payloads
    /// a plugin is expected to keep (this is `chrome.storage.local`, not a
    /// database).
    pub fn storage_get(&self, id: &str, key: &str) -> Option<serde_json::Value> {
        let raw = std::fs::read_to_string(self.storage_path(id)?).ok()?;
        let map: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&raw).ok()?;
        map.get(key).cloned()
    }

    pub fn storage_set(&self, id: &str, key: &str, value: serde_json::Value) -> Result<(), String> {
        let path = self
            .storage_path(id)
            .ok_or_else(|| "plugin id is not usable as a directory name".to_string())?;
        let _writing = self.storage_lock.lock();
        let mut map: serde_json::Map<String, serde_json::Value> = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        map.insert(key.to_string(), value);
        let bytes = serde_json::to_vec(&map).map_err(|e| e.to_string())?;
        // The whole file is read and rewritten on every set, and nothing else
        // bounds what a plugin keeps: without a ceiling one could fill the
        // disk, or make each later write slower than the last.
        if bytes.len() > MAX_STORAGE_BYTES {
            return Err(format!(
                "this extension's storage is full ({} MB at most)",
                MAX_STORAGE_BYTES / (1024 * 1024)
            ));
        }
        crate::atomic_file::write_atomic(&path, &bytes).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The id becomes a directory name, and `uninstall` hands that directory
    /// to `remove_dir_all` — so an id that climbs out of `plugins/` has to be
    /// refused before it is ever joined, not after. Ids reach this from
    /// `registry.json`, which nothing validates on the way in.
    #[test]
    fn an_id_that_escapes_the_plugins_directory_has_no_directory() {
        let dir = tempfile::tempdir().unwrap();
        let state = PluginsState::load(dir.path().to_path_buf());

        for id in ["..", "../..", "a/b", "a\\b", "/etc", "C:", ""] {
            assert!(
                state.plugin_dir(id).is_none(),
                "{id:?} was accepted as a plugin directory name"
            );
            assert!(state.storage_path(id).is_none());
            assert!(state.resolve_plugin_file(id, "script.js").is_none());
        }
    }

    #[test]
    fn an_ordinary_id_still_resolves() {
        let dir = tempfile::tempdir().unwrap();
        let state = PluginsState::load(dir.path().to_path_buf());

        assert_eq!(
            state.plugin_dir("my-plugin_1"),
            Some(dir.path().join("plugins").join("my-plugin_1"))
        );
        assert_eq!(
            state.resolve_plugin_file("my-plugin_1", "content.js"),
            Some(
                dir.path()
                    .join("plugins")
                    .join("my-plugin_1")
                    .join("content.js")
            )
        );
    }

    #[test]
    fn reinstalling_keeps_the_plugins_stored_data_and_swaps_the_files() {
        use crate::plugins::manifest::{BackgroundEntry, PluginManifest};
        let dir = tempfile::tempdir().unwrap();
        let state = PluginsState::load(dir.path().to_path_buf());
        let manifest = || PluginManifest {
            id: "notes".into(),
            name: "Notes".into(),
            version: "1.0.0".into(),
            description: String::new(),
            names: Default::default(),
            descriptions: Default::default(),
            author: String::new(),
            min_browser_version: None,
            permissions: vec![],
            background: Some(BackgroundEntry { script: "background.js".into() }),
            content_scripts: vec![],
            icon: None,
            ui: None,
        };
        let source = dir.path().join("source");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join("background.js"), "v1").unwrap();
        state.install(manifest(), &source).unwrap();
        state.storage_set("notes", "k", serde_json::json!(1)).unwrap();

        std::fs::write(source.join("background.js"), "v2").unwrap();
        std::fs::write(source.join("storage.json"), "{\"k\":99}").unwrap();
        state.install(manifest(), &source).unwrap();

        let js = state.resolve_plugin_file("notes", "background.js").unwrap();
        assert_eq!(std::fs::read_to_string(js).unwrap(), "v2");
        assert_eq!(state.storage_get("notes", "k"), Some(serde_json::json!(1)));
    }

    /// The delete has to be a no-op for a refused id rather than falling back
    /// to some other directory.
    #[test]
    fn uninstalling_a_bad_id_deletes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let state = PluginsState::load(dir.path().to_path_buf());
        let sibling = dir.path().join("history.json");
        std::fs::write(&sibling, b"{}").unwrap();

        state.uninstall("..");

        assert!(sibling.exists(), "uninstall reached outside plugins/");
        assert!(dir.path().exists());
    }
}
