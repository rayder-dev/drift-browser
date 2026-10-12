//! Keeps a secret out of plain sight in a file on disk.
//!
//! On Windows the text is sealed with DPAPI (`CryptProtectData`), which ties it
//! to the signed-in user account: a copy of `settings.json` taken from a
//! backup, a sync folder or another account no longer reveals it. A sealed
//! value is written as `dpapi:<base64>`; anything without that prefix is read
//! as it is, so files written before this existed still load (and are sealed
//! the next time they are saved).

const PREFIX: &str = "dpapi:";

/// `plain` sealed for writing to disk. Empty stays empty. If sealing fails the
/// text is returned unchanged rather than lost.
pub fn seal(plain: &str) -> String {
    if plain.is_empty() || plain.starts_with(PREFIX) {
        return plain.to_string();
    }
    match platform::protect(plain.as_bytes()) {
        Some(bytes) => {
            use base64::Engine as _;
            format!(
                "{PREFIX}{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            )
        }
        None => plain.to_string(),
    }
}

/// The reverse of `seal`. A value that is not sealed comes back as it is; one
/// that cannot be opened (another account, another machine) comes back empty.
pub fn open(stored: &str) -> String {
    let Some(encoded) = stored.strip_prefix(PREFIX) else {
        return stored.to_string();
    };
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()
        .and_then(|bytes| platform::unprotect(&bytes))
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .unwrap_or_default()
}

#[cfg(windows)]
mod platform {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    fn run(
        input: &[u8],
        f: impl FnOnce(&CRYPT_INTEGER_BLOB, &mut CRYPT_INTEGER_BLOB) -> windows::core::Result<()>,
    ) -> Option<Vec<u8>> {
        let blob_in = CRYPT_INTEGER_BLOB {
            cbData: input.len() as u32,
            pbData: input.as_ptr() as *mut u8,
        };
        let mut blob_out = CRYPT_INTEGER_BLOB::default();
        f(&blob_in, &mut blob_out).ok()?;
        if blob_out.pbData.is_null() {
            return None;
        }
        let out =
            unsafe { std::slice::from_raw_parts(blob_out.pbData, blob_out.cbData as usize) }
                .to_vec();
        unsafe {
            let _ = LocalFree(Some(HLOCAL(blob_out.pbData as *mut _)));
        }
        Some(out)
    }

    pub fn protect(data: &[u8]) -> Option<Vec<u8>> {
        run(data, |i, o| unsafe {
            CryptProtectData(i, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, o)
        })
    }

    pub fn unprotect(data: &[u8]) -> Option<Vec<u8>> {
        run(data, |i, o| unsafe {
            CryptUnprotectData(i, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, o)
        })
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn protect(_: &[u8]) -> Option<Vec<u8>> {
        None
    }
    pub fn unprotect(_: &[u8]) -> Option<Vec<u8>> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_text_from_an_old_file_is_read_as_it_is() {
        assert_eq!(open("old passphrase"), "old passphrase");
        assert_eq!(open(""), "");
    }

    #[test]
    fn an_unopenable_sealed_value_is_empty_not_garbage() {
        assert_eq!(open("dpapi:!!!not base64"), "");
        assert_eq!(open("dpapi:AAAA"), "");
    }

    #[cfg(windows)]
    #[test]
    fn sealed_text_round_trips_and_hides_the_original() {
        let sealed = seal("correct horse");
        assert!(sealed.starts_with(PREFIX));
        assert!(!sealed.contains("correct horse"));
        assert_eq!(open(&sealed), "correct horse");
        assert_eq!(seal(""), "");
    }
}
