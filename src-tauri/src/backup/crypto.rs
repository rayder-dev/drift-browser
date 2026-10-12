//! Turning the archive into a file only the password opens.
//!
//! ## What is used, and why
//!
//! * **Argon2id** turns the password into a key. Deliberately slow and
//!   deliberately memory-hungry: a backup holds a person's entire browsing
//!   history, and if it is ever stolen the only thing standing between the
//!   thief and it is how many passwords a second they can try. A plain hash
//!   would allow billions; this allows a handful.
//! * **ChaCha20-Poly1305** encrypts and *authenticates*. The authentication
//!   is the half people skip: without it, a file altered in transit decrypts
//!   into rubbish that a restore would then write over a real profile. With
//!   it, a single changed byte anywhere — header included — is refused.
//!
//! Neither is hand-written, and neither should be.
//!
//! ## The file
//!
//! ```text
//! magic    8   b"DRIFTBAK"
//! version  1   currently 1
//! kdf      1   1 = Argon2id
//! m_cost   4   Argon2 parameters, stored rather than assumed — see below
//! t_cost   4
//! p_cost   4
//! salt    16
//! nonce   12
//! ------------ everything above is the header, and is authenticated
//! body     …   ChaCha20-Poly1305(gzip(archive)), tag included
//! ```
//!
//! The Argon2 parameters travel *in the file* so that raising them later —
//! which will happen, as machines get faster — does not orphan every backup
//! written before the change. The header is passed to the cipher as
//! associated data, so weakening those numbers in a stolen file to make it
//! cheaper to attack breaks the tag instead.

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};

const MAGIC: &[u8; 8] = b"DRIFTBAK";
const VERSION: u8 = 1;
const KDF_ARGON2ID: u8 = 1;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const HEADER_LEN: usize = 8 + 1 + 1 + 4 + 4 + 4 + SALT_LEN + NONCE_LEN;

/// Argon2id's cost, as written into new backups.
///
/// 64 MB and three passes is the OWASP-recommended shape, and takes a few
/// tenths of a second on an ordinary machine — unnoticeable when it happens
/// once behind a file dialog, and ruinous to anybody trying passwords in
/// bulk. Reading uses whatever the file says instead of these.
const M_COST_KIB: u32 = 64 * 1024;
const T_COST: u32 = 3;
const P_COST: u32 = 1;

/// Refuses a password too short to be worth the ceremony around it. The file
/// is as strong as this and nothing else.
pub const MIN_PASSWORD_LEN: usize = 8;

fn random(bytes: &mut [u8]) -> Result<(), String> {
    getrandom::getrandom(bytes).map_err(|e| format!("Couldn’t get the randomness this needs: {e}"))
}

fn derive(
    password: &str,
    salt: &[u8],
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
) -> Result<Key, String> {
    // The cost comes from the file, and a sync folder is written to by others:
    // a header asking for a gigabyte and ten passes would make every sync cycle
    // spend that on one file. Room above what `seal` writes (64 MiB, 3 passes)
    // for raising it later, not for that.
    if !(8 * 1024..=256 * 1024).contains(&m_cost)
        || !(1..=6).contains(&t_cost)
        || !(1..=4).contains(&p_cost)
    {
        return Err("That backup asks for settings this version won’t run.".into());
    }
    let params = Params::new(m_cost, t_cost, p_cost, Some(32))
        .map_err(|e| format!("Couldn’t set up the key: {e}"))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| format!("Couldn’t turn that password into a key: {e}"))?;
    Ok(*Key::from_slice(&key))
}

/// Encrypts `plaintext` under `password`, producing the whole file.
pub fn seal(password: &str, plaintext: &[u8]) -> Result<Vec<u8>, String> {
    if password.chars().count() < MIN_PASSWORD_LEN {
        return Err(format!(
            "Use a password of at least {MIN_PASSWORD_LEN} characters – it is the only thing protecting this file."
        ));
    }
    let mut salt = [0u8; SALT_LEN];
    let mut nonce = [0u8; NONCE_LEN];
    random(&mut salt)?;
    random(&mut nonce)?;

    let mut header = Vec::with_capacity(HEADER_LEN);
    header.extend_from_slice(MAGIC);
    header.push(VERSION);
    header.push(KDF_ARGON2ID);
    header.extend_from_slice(&M_COST_KIB.to_be_bytes());
    header.extend_from_slice(&T_COST.to_be_bytes());
    header.extend_from_slice(&P_COST.to_be_bytes());
    header.extend_from_slice(&salt);
    header.extend_from_slice(&nonce);

    let key = derive(password, &salt, M_COST_KIB, T_COST, P_COST)?;
    let body = ChaCha20Poly1305::new(&key)
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad: &header,
            },
        )
        .map_err(|_| "Couldn’t encrypt the backup.".to_string())?;

    let mut out = header;
    out.extend_from_slice(&body);
    Ok(out)
}

/// Opens a file written by `seal`.
///
/// Every failure below says the same thing to the caller in different words,
/// and one of them is load-bearing: a wrong password and a tampered file are
/// indistinguishable to the cipher, so the message covers both rather than
/// claiming to know which.
pub fn open(password: &str, file: &[u8]) -> Result<Vec<u8>, String> {
    if file.len() < HEADER_LEN || !file.starts_with(MAGIC) {
        return Err("That isn’t a Drift backup file.".into());
    }
    let version = file[8];
    if version != VERSION {
        return Err(format!(
            "That backup was written by a newer version of Drift (format {version})."
        ));
    }
    if file[9] != KDF_ARGON2ID {
        return Err("That backup uses a key method this version doesn’t know.".into());
    }
    let number =
        |at: usize| u32::from_be_bytes([file[at], file[at + 1], file[at + 2], file[at + 3]]);
    let (m_cost, t_cost, p_cost) = (number(10), number(14), number(18));
    let salt = &file[22..22 + SALT_LEN];
    let nonce = &file[22 + SALT_LEN..HEADER_LEN];
    let (header, body) = file.split_at(HEADER_LEN);

    let key = derive(password, salt, m_cost, t_cost, p_cost)?;
    ChaCha20Poly1305::new(&key)
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: body,
                aad: header,
            },
        )
        .map_err(|_| {
            "Couldn’t open that backup – either the password is wrong or the file has been damaged."
                .to_string()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sealed() -> Vec<u8> {
        seal("correct horse battery", b"the profile").unwrap()
    }

    #[test]
    fn what_goes_in_under_a_password_comes_back_out_under_it() {
        let file = sealed();
        assert_eq!(
            open("correct horse battery", &file).unwrap(),
            b"the profile"
        );
    }

    #[test]
    fn the_wrong_password_opens_nothing() {
        let err = open("correct horse batteru", &sealed()).unwrap_err();
        assert!(err.contains("password is wrong"), "{err}");
    }

    /// The reason for an authenticated cipher rather than a plain one: a file
    /// altered anywhere — in the body, in the salt, in the cost parameters —
    /// must refuse to open rather than decrypt into rubbish that a restore
    /// would then write over somebody's profile.
    #[test]
    fn a_single_changed_byte_anywhere_is_refused() {
        let file = sealed();
        for at in [9usize, 12, 25, 40, HEADER_LEN, file.len() - 1] {
            let mut damaged = file.clone();
            damaged[at] ^= 0x01;
            assert!(
                open("correct horse battery", &damaged).is_err(),
                "accepted a file with byte {at} flipped"
            );
        }
    }

    #[test]
    fn something_that_is_not_a_backup_is_recognised_as_such() {
        assert!(open("correct horse battery", b"").is_err());
        assert!(open("correct horse battery", b"PK\x03\x04 and so on").is_err());
        let err = open("correct horse battery", &[0u8; 200]).unwrap_err();
        assert!(err.contains("isn’t a Drift backup"), "{err}");
    }

    /// Every file gets its own salt and nonce, so two backups of the same
    /// profile under the same password share no bytes — otherwise the pair
    /// would tell an observer they hold the same thing.
    #[test]
    fn two_backups_of_the_same_thing_look_nothing_alike() {
        let one = seal("correct horse battery", b"same").unwrap();
        let two = seal("correct horse battery", b"same").unwrap();
        assert_ne!(one, two);
        assert_eq!(open("correct horse battery", &two).unwrap(), b"same");
    }

    #[test]
    fn a_password_too_short_to_defend_anything_is_refused() {
        let err = seal("short", b"x").unwrap_err();
        assert!(err.contains("at least"), "{err}");
    }

    /// The parameters are read from the file, so a hostile one could ask for
    /// a memory cost that takes the machine down. It is bounded before use.
    #[test]
    fn absurd_cost_parameters_are_refused_rather_than_run() {
        let mut file = sealed();
        file[10..14].copy_from_slice(&u32::MAX.to_be_bytes());
        let err = open("correct horse battery", &file).unwrap_err();
        assert!(err.contains("won’t run"), "{err}");
    }
}
