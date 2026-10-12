//! The container the backup's files travel in.
//!
//! A flat, length-prefixed list of `(path, bytes)`. Nothing clever, and
//! deliberately not tar or zip: the only reader this format will ever have is
//! the browser that wrote it — the bytes are inside an authenticated cipher,
//! so nobody is going to open one with an archiver anyway — and a format
//! written out here is one whose every parse step can be checked against a
//! hostile input in a few lines.
//!
//! That matters more than it sounds. The dangerous half of any archive is the
//! *reader*: a path of `..\..\Windows\System32\...` in an archive that a
//! restore obediently writes out is the whole vulnerability, and it has been
//! found in real archivers repeatedly. Here the reader takes paths only from
//! a caller-supplied allowlist (see `backup::INCLUDED`), so a crafted entry is
//! rejected by name rather than by a traversal check that has to be right.
//!
//! ## The bytes
//!
//! ```text
//! entries, repeated to the end of the buffer:
//!   u16  path length, big-endian
//!   ..   path, UTF-8, '/' separated, relative
//!   u32  data length, big-endian
//!   ..   data
//! ```
//!
//! Big-endian because a format is a wire format even when it never leaves the
//! machine, and lengths are bounded on read: a truncated file must come back
//! as an error rather than as an allocation of four gigabytes.

/// The largest single file the archive will carry, and the largest archive it
/// will read. A profile's data is a few hundred kilobytes plus a wallpaper;
/// these are generous by a wide margin and exist only so a corrupt length
/// cannot ask for memory that isn't there.
pub const MAX_FILE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_TOTAL_BYTES: usize = 256 * 1024 * 1024;

#[derive(Debug)]
pub struct Entry {
    pub path: String,
    pub data: Vec<u8>,
}

/// Packs entries in the order given.
pub fn pack(entries: &[Entry]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    for entry in entries {
        let path = entry.path.as_bytes();
        let length = u16::try_from(path.len())
            .map_err(|_| format!("The name “{}” is too long to store.", entry.path))?;
        if entry.data.len() > MAX_FILE_BYTES {
            return Err(format!("“{}” is too large to put in a backup.", entry.path));
        }
        out.extend_from_slice(&length.to_be_bytes());
        out.extend_from_slice(path);
        out.extend_from_slice(&(entry.data.len() as u32).to_be_bytes());
        out.extend_from_slice(&entry.data);
    }
    Ok(out)
}

/// Reads entries back.
///
/// Every length is checked against what is actually left in the buffer before
/// it is used, so a file that was truncated — or that says it holds a
/// four-gigabyte entry — is an error rather than a panic or an allocation.
pub fn unpack(bytes: &[u8]) -> Result<Vec<Entry>, String> {
    if bytes.len() > MAX_TOTAL_BYTES {
        return Err("That backup is larger than this can read.".into());
    }
    let mut entries = Vec::new();
    let mut rest = bytes;

    while !rest.is_empty() {
        let (path_len, after) = take_u16(rest)?;
        let (path, after) = take(after, path_len as usize)?;
        let path = std::str::from_utf8(path)
            .map_err(|_| "That backup holds a name that isn’t text.".to_string())?
            .to_string();
        let (data_len, after) = take_u32(after)?;
        if data_len as usize > MAX_FILE_BYTES {
            return Err(format!(
                "“{path}” claims to be larger than a backup can hold."
            ));
        }
        let (data, after) = take(after, data_len as usize)?;
        entries.push(Entry {
            path,
            data: data.to_vec(),
        });
        rest = after;
    }
    Ok(entries)
}

fn take(bytes: &[u8], n: usize) -> Result<(&[u8], &[u8]), String> {
    if bytes.len() < n {
        return Err("That backup file is incomplete.".into());
    }
    Ok(bytes.split_at(n))
}

fn take_u16(bytes: &[u8]) -> Result<(u16, &[u8]), String> {
    let (head, rest) = take(bytes, 2)?;
    Ok((u16::from_be_bytes([head[0], head[1]]), rest))
}

fn take_u32(bytes: &[u8]) -> Result<(u32, &[u8]), String> {
    let (head, rest) = take(bytes, 4)?;
    Ok((
        u32::from_be_bytes([head[0], head[1], head[2], head[3]]),
        rest,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, data: &[u8]) -> Entry {
        Entry {
            path: path.to_string(),
            data: data.to_vec(),
        }
    }

    #[test]
    fn everything_packed_comes_back_in_order() {
        let packed = pack(&[
            entry("settings.json", b"{\"a\":1}"),
            entry("plugins/one/manifest.json", b"{}"),
            entry("wallpaper.img", &[0xFF; 5000]),
            entry("empty.json", b""),
        ])
        .unwrap();

        let read = unpack(&packed).unwrap();
        assert_eq!(read.len(), 4);
        assert_eq!(read[0].path, "settings.json");
        assert_eq!(read[0].data, b"{\"a\":1}");
        assert_eq!(read[1].path, "plugins/one/manifest.json");
        assert_eq!(read[2].data.len(), 5000);
        assert_eq!(read[3].path, "empty.json");
        assert!(read[3].data.is_empty());
    }

    #[test]
    fn nothing_in_nothing_out() {
        assert!(unpack(&pack(&[]).unwrap()).unwrap().is_empty());
    }

    /// The failure that matters: a backup cut short by a full disk, a dropped
    /// copy, or a hostile edit must be an error rather than a panic.
    #[test]
    fn a_truncated_archive_is_refused_rather_than_read() {
        let packed = pack(&[entry("settings.json", b"{\"a\":1}")]).unwrap();
        for cut in 1..packed.len() {
            assert!(
                unpack(&packed[..cut]).is_err(),
                "accepted {cut} of {} bytes",
                packed.len()
            );
        }
    }

    /// A length field is attacker-controlled once the file is. Believing one
    /// is how a reader ends up allocating whatever it was told to.
    #[test]
    fn an_impossible_length_is_refused_before_it_is_allocated() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&4u16.to_be_bytes());
        bytes.extend_from_slice(b"path");
        bytes.extend_from_slice(&u32::MAX.to_be_bytes());
        let err = unpack(&bytes).unwrap_err();
        assert!(err.contains("larger"), "{err}");
    }

    #[test]
    fn a_name_that_is_not_text_is_refused() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&2u16.to_be_bytes());
        bytes.extend_from_slice(&[0xFF, 0xFE]);
        bytes.extend_from_slice(&0u32.to_be_bytes());
        assert!(unpack(&bytes).is_err());
    }
}
