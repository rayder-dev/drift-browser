//! Why a download stopped, told apart.
//!
//! Every failure used to be `FetchError::Http`: a 403 from a hotlink check, a
//! 410 from a link that expired, a 404, and a login page answered with 200 all
//! came out as the same silent "Interrupted". The codes here are what the
//! downloads page turns into words, and what the job ladder in `jobs` reads to
//! decide whether another method is worth trying.

/// A stopped download: a short machine code plus one line of evidence.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub code: String,
    pub detail: Option<String>,
}

impl Failure {
    fn new(code: impl Into<String>, detail: Option<String>) -> Self {
        Self {
            code: code.into(),
            detail: detail.filter(|d| !d.trim().is_empty()).map(|d| clip(&d)),
        }
    }

    /// The server answered, but not with the file. `reason` is the status
    /// line's text ("Forbidden").
    pub fn http(status: u16, reason: &str) -> Self {
        Self::new(format!("http_{status}"), Some(format!("{status} {reason}")))
    }

    /// A page of HTML where bytes of a file were expected: a login wall, a
    /// consent page, an anti-bot interstitial, an error page with status 200.
    pub fn html(content_type: &str) -> Self {
        Self::new("html_response", Some(content_type.to_string()))
    }

    /// The request never got an answer (DNS, TLS, refused, timed out).
    pub fn network(detail: &str) -> Self {
        Self::new("network", Some(detail.to_string()))
    }

    /// The connection broke while the body was coming in, past the retries.
    pub fn stream() -> Self {
        Self::new("stream", None)
    }

    /// Writing to the disk failed.
    pub fn disk(detail: &str) -> Self {
        Self::new("disk", Some(detail.to_string()))
    }

    /// The stream is encrypted by a DRM system. Never attempted.
    pub fn drm(detail: &str) -> Self {
        Self::new("drm", Some(detail.to_string()))
    }

    /// Encrypted in a way this code does not undo (HLS SAMPLE-AES) without
    /// being a DRM system as such.
    pub fn unsupported(detail: &str) -> Self {
        Self::new("unsupported", Some(detail.to_string()))
    }

    /// The playlist or manifest held nothing to download.
    pub fn no_stream(detail: &str) -> Self {
        Self::new("no_stream", Some(detail.to_string()))
    }

    /// A tool (ffmpeg, yt-dlp) is needed and could not be found or fetched.
    pub fn tool_missing(tool: &str, detail: &str) -> Self {
        Self::new(format!("tool_missing_{tool}"), Some(detail.to_string()))
    }

    /// A tool ran and gave up; `line` is the last thing it said.
    pub fn tool_failed(tool: &str, line: &str) -> Self {
        Self::new(format!("tool_failed_{tool}"), Some(line.to_string()))
    }

    /// Whether a different method could succeed where this one failed.
    ///
    /// A refusal that depends on *who is asking* (403, 401, 429, a login or
    /// challenge page, a connection that never opened) can go away when the
    /// browser's own network stack asks, or when yt-dlp does. A 404 or 410 means
    /// the address itself is dead: a retry of it cannot help, but the page
    /// that produced it may hand yt-dlp a fresh one, so those are worth the
    /// page-level step too.
    pub fn another_method_may_work(&self) -> bool {
        matches!(
            self.code.as_str(),
            "http_400" | "http_401" | "http_403" | "http_404" | "http_410" | "http_429" | "http_451"
                | "html_response"
                | "network"
        ) || self.code.starts_with("http_5")
    }

    /// DRM and "nothing there" end the ladder: no method gets around them.
    pub fn is_final(&self) -> bool {
        matches!(self.code.as_str(), "drm" | "unsupported" | "no_stream" | "disk")
    }
}

fn clip(text: &str) -> String {
    const MAX: usize = 300;
    let one_line: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= MAX {
        return one_line;
    }
    let mut cut: String = one_line.chars().take(MAX).collect();
    cut.push('…');
    cut
}

/// Extensions for which an HTML answer is the legitimate content.
const HTML_NAMES: &[&str] = &["html", "htm", "xhtml", "php", "asp", "aspx", "jsp", "shtml"];

/// True when a response is a web page but the download is named like a file —
/// the case that used to be saved as `video.mp4`, a few kilobytes of HTML,
/// and reported as completed.
pub fn is_html_masquerading(content_type: &str, file_name: &str) -> bool {
    let ct = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if ct != "text/html" && ct != "application/xhtml+xml" {
        return false;
    }
    let ext = std::path::Path::new(file_name)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase());
    !ext.is_some_and(|e| HTML_NAMES.contains(&e.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_status_becomes_a_code_and_a_line_of_evidence() {
        let f = Failure::http(403, "Forbidden");
        assert_eq!(f.code, "http_403");
        assert_eq!(f.detail.as_deref(), Some("403 Forbidden"));
    }

    #[test]
    fn who_is_asking_failures_are_worth_another_method_and_final_ones_are_not() {
        assert!(Failure::http(403, "Forbidden").another_method_may_work());
        assert!(Failure::html("text/html; charset=utf-8").another_method_may_work());
        assert!(Failure::network("tls").another_method_may_work());
        assert!(Failure::http(502, "Bad Gateway").another_method_may_work());
        assert!(!Failure::drm("widevine").another_method_may_work());
        assert!(Failure::drm("widevine").is_final());
        assert!(!Failure::http(403, "Forbidden").is_final());
    }

    #[test]
    fn html_is_only_expected_for_html_names() {
        assert!(is_html_masquerading("text/html; charset=utf-8", "clip.mp4"));
        assert!(is_html_masquerading("TEXT/HTML", "archive.zip"));
        assert!(is_html_masquerading("text/html", "download"));
        assert!(!is_html_masquerading("text/html", "page.html"));
        assert!(!is_html_masquerading("video/mp4", "clip.mp4"));
        assert!(!is_html_masquerading("application/octet-stream", "clip.mp4"));
    }

    #[test]
    fn evidence_is_one_clipped_line() {
        let long = "x".repeat(1000);
        let f = Failure::tool_failed("ffmpeg", &format!("line one\n  line two {long}"));
        let detail = f.detail.unwrap();
        assert!(!detail.contains('\n'));
        assert!(detail.chars().count() <= 301);
        assert!(Failure::network("   ").detail.is_none());
    }
}
