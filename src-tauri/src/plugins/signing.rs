//! Signed releases: an extension from the catalog is installed only if its
//! author signed exactly the files that were downloaded.
//!
//! The catalog fetches whatever a GitHub repository holds at its latest
//! release, so the repository (and the account behind it) was the whole of the
//! trust. A signature moves it: the author signs with a private key that never
//! leaves their machine, the browser carries the public half, and a release
//! that was altered, or published by someone who took over the account, has no
//! valid signature and is refused.
//!
//! A release carries `drift-signature.json` at its root:
//!
//! ```text
//! { "version": 1,
//!   "files": { "plugin.json": "<sha256 hex>", "background.js": "..." },
//!   "signature": "<base64 Ed25519>" }
//! ```
//!
//! The signature covers the extension's id and version and every file's hash
//! (see `message`), so it cannot be moved to another extension, and a file
//! cannot be swapped, added or left out. `scripts/sign-plugin.mjs` makes it.

use std::collections::BTreeMap;
use std::path::Path;

use base64::Engine;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::Deserialize;
use sha2::{Digest, Sha256};

/// The file a release carries its signature in.
pub const SIGNATURE_FILE: &str = "drift-signature.json";

/// Public keys whose signatures are accepted, base64 of the 32 raw bytes. A
/// second entry lets the key be replaced without a browser that trusts only the
/// old one being left unable to update.
const TRUSTED_KEYS: &[&str] = &["GkZsK/R/feWOD5AewLI/pqCDv2Pvt09R+h3uyhaJoMo="];

const PREFIX: &str = "drift-plugin-signature-v1";

#[derive(Deserialize)]
struct SignatureFile {
    version: u32,
    files: BTreeMap<String, String>,
    signature: String,
}

/// What is signed: the id and version, then `name hash` for every file in name
/// order. Built the same way by `scripts/sign-plugin.mjs`.
fn message(id: &str, version: &str, files: &BTreeMap<String, String>) -> Vec<u8> {
    let mut text = format!("{PREFIX}\n{id}\n{version}\n");
    for (name, hash) in files {
        text.push_str(&format!("{name} {hash}\n"));
    }
    text.into_bytes()
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Checks the extension unpacked in `dir` against its signature and the
/// browser's trusted keys.
pub fn verify_dir(dir: &Path) -> Result<(), String> {
    verify_dir_with(dir, TRUSTED_KEYS)
}

fn verify_dir_with(dir: &Path, trusted_keys: &[&str]) -> Result<(), String> {
    let raw = std::fs::read_to_string(dir.join(SIGNATURE_FILE))
        .map_err(|_| "this release is not signed by its author".to_string())?;
    let signed: SignatureFile = serde_json::from_str(crate::atomic_file::strip_bom(&raw))
        .map_err(|_| "the release's signature file is damaged".to_string())?;
    if signed.version != 1 {
        return Err("the release is signed in a format this browser does not know".to_string());
    }

    // What was actually downloaded, hashed.
    let mut found: BTreeMap<String, String> = BTreeMap::new();
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == SIGNATURE_FILE || !entry.path().is_file() {
            continue;
        }
        let bytes = std::fs::read(entry.path()).map_err(|e| e.to_string())?;
        found.insert(name, sha256_hex(&bytes));
    }
    // Exactly the signed files: none changed, none added, none missing.
    if found != signed.files {
        return Err("the release's files are not the ones its author signed".to_string());
    }

    let manifest: serde_json::Value = {
        let text = std::fs::read_to_string(dir.join("plugin.json")).map_err(|e| e.to_string())?;
        serde_json::from_str(crate::atomic_file::strip_bom(&text)).map_err(|e| e.to_string())?
    };
    let id = manifest.get("id").and_then(|v| v.as_str()).unwrap_or_default();
    let version = manifest.get("version").and_then(|v| v.as_str()).unwrap_or_default();

    let signature = base64::engine::general_purpose::STANDARD
        .decode(signed.signature.trim())
        .map_err(|_| "the release's signature is damaged".to_string())?;
    let text = message(id, version, &signed.files);
    let valid = trusted_keys.iter().any(|key| {
        base64::engine::general_purpose::STANDARD
            .decode(key)
            .is_ok_and(|public| UnparsedPublicKey::new(&ED25519, public).verify(&text, &signature).is_ok())
    });
    if valid {
        Ok(())
    } else {
        Err("the release's signature is not one this browser trusts".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    struct Signer {
        pair: Ed25519KeyPair,
    }

    impl Signer {
        fn new() -> Self {
            let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
            Signer {
                pair: Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap(),
            }
        }

        fn public(&self) -> String {
            base64::engine::general_purpose::STANDARD.encode(self.pair.public_key().as_ref())
        }

        /// Writes `files` and a signature for them into `dir`.
        fn release(&self, dir: &Path, files: &[(&str, &str)]) {
            let mut hashes = BTreeMap::new();
            for (name, body) in files {
                std::fs::write(dir.join(name), body).unwrap();
                hashes.insert(name.to_string(), sha256_hex(body.as_bytes()));
            }
            let manifest: serde_json::Value =
                serde_json::from_str(files.iter().find(|(n, _)| *n == "plugin.json").unwrap().1).unwrap();
            let text = message(manifest["id"].as_str().unwrap(), manifest["version"].as_str().unwrap(), &hashes);
            let signature = base64::engine::general_purpose::STANDARD.encode(self.pair.sign(&text).as_ref());
            let file = serde_json::json!({ "version": 1, "files": hashes, "signature": signature });
            std::fs::write(dir.join(SIGNATURE_FILE), file.to_string()).unwrap();
        }
    }

    const MANIFEST: &str = r#"{"id":"notes","version":"1.0.0"}"#;

    fn release_in(signer: &Signer) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        signer.release(dir.path(), &[("plugin.json", MANIFEST), ("background.js", "run()")]);
        dir
    }

    #[test]
    fn a_release_signed_by_a_trusted_key_is_accepted() {
        let signer = Signer::new();
        let dir = release_in(&signer);
        assert!(verify_dir_with(dir.path(), &[&signer.public()]).is_ok());
    }

    #[test]
    fn a_release_signed_by_another_key_is_refused() {
        let signer = Signer::new();
        let stranger = Signer::new();
        let dir = release_in(&stranger);
        assert!(verify_dir_with(dir.path(), &[&signer.public()]).is_err());
    }

    #[test]
    fn a_release_with_no_signature_is_refused() {
        let signer = Signer::new();
        let dir = release_in(&signer);
        std::fs::remove_file(dir.path().join(SIGNATURE_FILE)).unwrap();
        assert!(verify_dir_with(dir.path(), &[&signer.public()]).is_err());
    }

    #[test]
    fn a_changed_added_or_missing_file_is_refused() {
        let signer = Signer::new();
        let keys = [signer.public()];
        let keys: Vec<&str> = keys.iter().map(String::as_str).collect();

        let changed = release_in(&signer);
        std::fs::write(changed.path().join("background.js"), "steal()").unwrap();
        assert!(verify_dir_with(changed.path(), &keys).is_err());

        let added = release_in(&signer);
        std::fs::write(added.path().join("extra.js"), "steal()").unwrap();
        assert!(verify_dir_with(added.path(), &keys).is_err());

        let missing = release_in(&signer);
        std::fs::remove_file(missing.path().join("background.js")).unwrap();
        assert!(verify_dir_with(missing.path(), &keys).is_err());
    }

    #[test]
    fn a_signature_cannot_be_moved_to_another_extension_or_version() {
        let signer = Signer::new();
        let keys = [signer.public()];
        let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
        let source = release_in(&signer);
        let signature = std::fs::read_to_string(source.path().join(SIGNATURE_FILE)).unwrap();

        // The same signature file beside files that claim to be another
        // extension: the hashes no longer match, and even a forger who updated
        // them would find the id is part of what was signed.
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join("plugin.json"), r#"{"id":"evil","version":"1.0.0"}"#).unwrap();
        std::fs::write(other.path().join("background.js"), "run()").unwrap();
        std::fs::write(other.path().join(SIGNATURE_FILE), &signature).unwrap();
        assert!(verify_dir_with(other.path(), &keys).is_err());

        let hashes = {
            let parsed: SignatureFile = serde_json::from_str(&signature).unwrap();
            parsed.files
        };
        let signed_text = message("notes", "1.0.0", &hashes);
        assert_ne!(signed_text, message("evil", "1.0.0", &hashes));
        assert_ne!(signed_text, message("notes", "9.9.9", &hashes));
    }

    #[test]
    fn a_damaged_signature_file_is_refused() {
        let signer = Signer::new();
        let dir = release_in(&signer);
        std::fs::write(dir.path().join(SIGNATURE_FILE), "not json").unwrap();
        assert!(verify_dir_with(dir.path(), &[&signer.public()]).is_err());
    }

    /// Checks a real release against the keys the browser really trusts. Skipped
    /// unless `DRIFT_VERIFY_RELEASE` names an unpacked release (for example the
    /// output of `git archive HEAD`), so it is a tool for releasing, not a test
    /// that can fail on its own.
    #[test]
    fn a_release_named_in_the_environment_verifies() {
        let Ok(dir) = std::env::var("DRIFT_VERIFY_RELEASE") else {
            return;
        };
        verify_dir(Path::new(&dir)).unwrap();
    }

    /// The signing script is JavaScript and the check is Rust, and they have to
    /// build the signed text identically. This runs the real script, when Node is
    /// there to run it, and has the real check accept the result.
    #[test]
    fn the_signing_script_and_this_check_agree() {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/sign-plugin.mjs");
        let node = |args: &[&std::ffi::OsStr]| std::process::Command::new("node").args(args).output();
        let work = tempfile::tempdir().unwrap();
        let key = work.path().join("key.pem");
        let Ok(made) = node(&[script.as_os_str(), "keygen".as_ref(), key.as_os_str()]) else {
            return; // no Node on this machine
        };
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        let public = String::from_utf8(
            node(&[script.as_os_str(), "public".as_ref(), key.as_os_str()]).unwrap().stdout,
        )
        .unwrap()
        .trim()
        .to_string();

        let release = work.path().join("release");
        std::fs::create_dir(&release).unwrap();
        std::fs::write(release.join("plugin.json"), MANIFEST).unwrap();
        std::fs::write(release.join("background.js"), "run()").unwrap();
        std::fs::write(release.join("page.html"), "<p>é</p>").unwrap();
        let signed = node(&[
            script.as_os_str(),
            "sign".as_ref(),
            release.as_os_str(),
            "--key".as_ref(),
            key.as_os_str(),
            "--from-disk".as_ref(),
        ])
        .unwrap();
        assert!(signed.status.success(), "{}", String::from_utf8_lossy(&signed.stderr));

        assert!(verify_dir_with(&release, &[&public]).is_ok());
        assert!(verify_dir_with(&release, &[&Signer::new().public()]).is_err());
        std::fs::write(release.join("background.js"), "steal()").unwrap();
        assert!(verify_dir_with(&release, &[&public]).is_err());
    }
}
