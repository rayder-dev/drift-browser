//! Whether a name may become a file inside a directory this app owns.
//!
//! Several places take a name from somewhere they do not control and join it
//! onto a path: a plugin's manifest naming its own scripts, the translation
//! catalogue naming the model files to fetch. `Path::join` is happy to be
//! handed `..` or a rooted path and will walk straight out of the directory
//! the caller meant — so the check has to happen before the join, every time,
//! and every caller has to agree on what it is.
//!
//! Kept deliberately strict: one plain file name, nothing else. Not a
//! sanitiser — it does not rewrite a bad name into a good one, because a
//! caller that gets a name it did not expect is better off refusing it than
//! guessing what was meant.

/// True for a name that is a single, ordinary file name.
///
/// Refuses anything empty, over-long, containing a path separator or a drive
/// letter, either of the two directory entries every directory has, and any
/// control character (which some filesystem APIs treat as a terminator, so a
/// name can otherwise mean one thing to a check and another to the write).
pub fn is_plain_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains(':')
        && name != "."
        && name != ".."
        && !name.chars().any(|c| c.is_control())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_file_names_pass() {
        for name in [
            "content.js",
            "model.ruen.intgemm.alphas.bin",
            "vocab.ruen.spm",
            "icon-32.png",
            "a",
        ] {
            assert!(is_plain_file_name(name), "{name} was refused");
        }
    }

    /// The whole point: every one of these, joined onto a directory, names
    /// something outside it.
    #[test]
    fn anything_that_could_leave_the_directory_is_refused() {
        for name in [
            "",
            ".",
            "..",
            "../secret",
            "..\\secret",
            "sub/dir.js",
            "sub\\dir.js",
            "/etc/passwd",
            "C:/Windows/system32",
            "C:file",
        ] {
            assert!(!is_plain_file_name(name), "{name:?} was accepted");
        }
    }

    #[test]
    fn control_characters_and_over_long_names_are_refused() {
        assert!(!is_plain_file_name("evil\u{0}.js"));
        assert!(!is_plain_file_name("line\nbreak.js"));
        assert!(!is_plain_file_name(&"x".repeat(256)));
        assert!(is_plain_file_name(&"x".repeat(255)));
    }
}
