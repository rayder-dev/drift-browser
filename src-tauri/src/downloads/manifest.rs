//! Reading HLS playlists and DASH manifests.
//!
//! Pure text in, structure out, so every rule here is testable without a
//! network. Two jobs: (1) what an HLS playlist asks a downloader to do —
//! variants to choose from, segments to fetch, the key to decrypt them with —
//! and (2) noticing a stream that is protected by a DRM system, which is
//! refused up front rather than downloaded as unplayable bytes.

use tauri::Url;

/// One quality of an HLS stream, from a master playlist.
#[derive(Clone, Debug, PartialEq)]
pub struct Variant {
    pub url: String,
    pub bandwidth: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub audio_group: Option<String>,
}

impl Variant {
    /// "1080p", or the bitrate when the playlist gives no resolution.
    pub fn label(&self) -> String {
        match self.height {
            Some(h) => format!("{h}p"),
            None => format!("{} kbps", self.bandwidth / 1000),
        }
    }
}

/// A separately-served track (usually audio) a variant points at by group.
#[derive(Clone, Debug, PartialEq)]
pub struct Rendition {
    pub group: String,
    pub kind: String,
    pub uri: Option<String>,
    pub default: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Key {
    pub method: String,
    pub uri: Option<String>,
    pub iv: Option<[u8; 16]>,
    pub key_format: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Segment {
    pub url: String,
    pub duration: f64,
    /// Where the segment sits in the playlist's numbering — the default
    /// initialisation vector of an AES-128 segment that names none.
    pub sequence: u64,
    pub key: Option<Key>,
    /// `(length, offset)` of a byte range inside `url`, when the playlist
    /// packs segments into one file.
    pub range: Option<(u64, u64)>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct InitSection {
    pub url: String,
    pub range: Option<(u64, u64)>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Playlist {
    Master {
        variants: Vec<Variant>,
        renditions: Vec<Rendition>,
    },
    Media {
        segments: Vec<Segment>,
        /// The fMP4 initialisation section (`EXT-X-MAP`), when there is one.
        init: Option<InitSection>,
        /// False for a live stream still being written.
        ended: bool,
    },
}

/// Splits `KEY=VALUE,KEY="a,b"` honouring quotes.
fn attributes(list: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = list.trim();
    while !rest.is_empty() {
        let Some(eq) = rest.find('=') else { break };
        let key = rest[..eq].trim().to_ascii_uppercase();
        rest = &rest[eq + 1..];
        let value;
        if let Some(stripped) = rest.strip_prefix('"') {
            let end = stripped.find('"').unwrap_or(stripped.len());
            value = stripped[..end].to_string();
            rest = stripped.get(end + 1..).unwrap_or("");
        } else {
            let end = rest.find(',').unwrap_or(rest.len());
            value = rest[..end].trim().to_string();
            rest = &rest[end..];
        }
        rest = rest.trim_start_matches(',').trim_start();
        out.push((key, value));
    }
    out
}

fn attr<'a>(attrs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

fn parse_iv(text: &str) -> Option<[u8; 16]> {
    let hex = text.trim().trim_start_matches("0x").trim_start_matches("0X");
    if hex.is_empty() || hex.len() > 32 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let padded = format!("{hex:0>32}");
    let mut iv = [0u8; 16];
    for (i, byte) in iv.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&padded[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(iv)
}

fn parse_range(text: &str, previous_end: u64) -> Option<(u64, u64)> {
    let (len, offset) = match text.split_once('@') {
        Some((len, offset)) => (len.trim().parse().ok()?, offset.trim().parse().ok()?),
        None => (text.trim().parse().ok()?, previous_end),
    };
    // The playlist is the site's: a range with no bytes, or one whose end
    // does not fit a u64, is refused rather than allowed to wrap in the sums
    // that follow (`offset + len - 1` for the `Range` header, the next
    // segment's implied offset).
    if len == 0 || offset.checked_add(len).is_none() {
        return None;
    }
    Some((len, offset))
}

fn resolve(base: &Url, reference: &str) -> Option<String> {
    base.join(reference.trim()).ok().map(|u| u.to_string())
}

/// Parses a playlist fetched from `base`.
pub fn parse_hls(text: &str, base: &Url) -> Result<Playlist, String> {
    let first = text
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty());
    if first != Some("#EXTM3U") {
        return Err("not an HLS playlist".to_string());
    }

    let mut variants: Vec<Variant> = Vec::new();
    let mut renditions: Vec<Rendition> = Vec::new();
    let mut pending_variant: Option<Vec<(String, String)>> = None;

    let mut segments: Vec<Segment> = Vec::new();
    let mut init: Option<InitSection> = None;
    let mut ended = false;
    let mut media_sequence: u64 = 0;
    let mut key: Option<Key> = None;
    let mut next_duration = 0.0f64;
    let mut next_range: Option<(u64, u64)> = None;
    let mut last_range_end: u64 = 0;

    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if let Some(rest) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            pending_variant = Some(attributes(rest));
        } else if let Some(rest) = line.strip_prefix("#EXT-X-MEDIA:") {
            let a = attributes(rest);
            renditions.push(Rendition {
                group: attr(&a, "GROUP-ID").unwrap_or("").to_string(),
                kind: attr(&a, "TYPE").unwrap_or("").to_string(),
                uri: attr(&a, "URI").and_then(|u| resolve(base, u)),
                default: attr(&a, "DEFAULT") == Some("YES"),
            });
        } else if let Some(rest) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            media_sequence = rest.trim().parse().unwrap_or(0);
        } else if line == "#EXT-X-ENDLIST" {
            ended = true;
        } else if let Some(rest) = line.strip_prefix("#EXT-X-KEY:") {
            let a = attributes(rest);
            let method = attr(&a, "METHOD").unwrap_or("NONE").to_string();
            key = (method != "NONE").then(|| Key {
                method,
                uri: attr(&a, "URI").and_then(|u| resolve(base, u)),
                iv: attr(&a, "IV").and_then(parse_iv),
                key_format: attr(&a, "KEYFORMAT").map(str::to_string),
            });
        } else if let Some(rest) = line.strip_prefix("#EXT-X-MAP:") {
            let a = attributes(rest);
            if let Some(url) = attr(&a, "URI").and_then(|u| resolve(base, u)) {
                let range = attr(&a, "BYTERANGE").and_then(|r| parse_range(r, 0));
                init = Some(InitSection { url, range });
            }
        } else if let Some(rest) = line.strip_prefix("#EXTINF:") {
            next_duration = rest
                .split(',')
                .next()
                .and_then(|d| d.trim().parse().ok())
                .unwrap_or(0.0);
        } else if let Some(rest) = line.strip_prefix("#EXT-X-BYTERANGE:") {
            next_range = parse_range(rest, last_range_end);
        } else if line.starts_with('#') {
            continue;
        } else if let Some(attrs) = pending_variant.take() {
            let (width, height) = attr(&attrs, "RESOLUTION")
                .and_then(|r| r.split_once('x'))
                .map(|(w, h)| (w.parse().ok(), h.parse().ok()))
                .unwrap_or((None, None));
            if let Some(url) = resolve(base, line) {
                variants.push(Variant {
                    url,
                    bandwidth: attr(&attrs, "BANDWIDTH").and_then(|b| b.parse().ok()).unwrap_or(0),
                    width,
                    height,
                    audio_group: attr(&attrs, "AUDIO").map(str::to_string),
                });
            }
        } else if let Some(url) = resolve(base, line) {
            if let Some((len, offset)) = next_range {
                last_range_end = offset + len;
            }
            segments.push(Segment {
                url,
                duration: next_duration,
                sequence: media_sequence + segments.len() as u64,
                key: key.clone(),
                range: next_range.take(),
            });
            next_duration = 0.0;
        }
    }

    if !variants.is_empty() {
        return Ok(Playlist::Master { variants, renditions });
    }
    Ok(Playlist::Media { segments, init, ended })
}

/// The variant to take: the one asked for, else the highest resolution, else
/// the highest bitrate.
pub fn pick_variant<'a>(variants: &'a [Variant], wanted_url: Option<&str>) -> Option<&'a Variant> {
    if let Some(url) = wanted_url {
        if let Some(found) = variants.iter().find(|v| v.url == url) {
            return Some(found);
        }
    }
    variants
        .iter()
        .max_by_key(|v| (v.height.unwrap_or(0), v.bandwidth))
}

/// The separate audio track a variant needs, when it names one.
pub fn audio_rendition<'a>(variant: &Variant, renditions: &'a [Rendition]) -> Option<&'a Rendition> {
    let group = variant.audio_group.as_deref()?;
    let mut in_group = renditions
        .iter()
        .filter(|r| r.kind == "AUDIO" && r.group == group && r.uri.is_some());
    let first = in_group.next()?;
    Some(
        std::iter::once(first)
            .chain(in_group)
            .find(|r| r.default)
            .unwrap_or(first),
    )
}

/// Why a stream cannot be taken: encrypted by a DRM system, or in a way this
/// code does not undo.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Protection {
    Drm(String),
    SampleAes,
}

/// Key formats that mean a content-protection system, not a plain AES key.
const DRM_KEY_FORMATS: &[&str] = &[
    "com.apple.streamingkeydelivery",
    "com.microsoft.playready",
    "edef8ba9-79d6-4ace-a3c8-27dcd51d21ed",
    "com.widevine",
    "9a04f079-9840-4286-ab92-e65be0885f95",
];

/// Looks through a playlist's key lines for protection.
pub fn hls_protection(text: &str) -> Option<Protection> {
    let mut sample_aes = false;
    for line in text.lines().map(str::trim) {
        let Some(rest) = line
            .strip_prefix("#EXT-X-KEY:")
            .or_else(|| line.strip_prefix("#EXT-X-SESSION-KEY:"))
        else {
            continue;
        };
        let a = attributes(rest);
        let method = attr(&a, "METHOD").unwrap_or("NONE");
        if method == "NONE" {
            continue;
        }
        if let Some(format) = attr(&a, "KEYFORMAT") {
            let lower = format.to_ascii_lowercase();
            if DRM_KEY_FORMATS.iter().any(|d| lower.contains(d)) {
                return Some(Protection::Drm(format.to_string()));
            }
        }
        if method == "SAMPLE-AES" || method == "SAMPLE-AES-CTR" || method == "SAMPLE-AES-CENC" {
            sample_aes = true;
        }
    }
    sample_aes.then_some(Protection::SampleAes)
}

/// A DASH manifest that carries `ContentProtection` is encrypted: the one
/// element every protected manifest declares, whichever DRM system serves the
/// licence. Returns the first scheme it names.
pub fn mpd_protection(text: &str) -> Option<String> {
    let at = text.find("<ContentProtection")?;
    let tag_end = text[at..].find('>').map_or(text.len(), |e| at + e);
    let tag = &text[at..tag_end];
    let scheme = tag
        .split("schemeIdUri=\"")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .unwrap_or("ContentProtection");
    Some(scheme.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Url {
        Url::parse("https://cdn.test/video/master.m3u8").unwrap()
    }

    const MASTER: &str = "#EXTM3U\n\
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",NAME=\"English\",DEFAULT=YES,URI=\"audio/en.m3u8\"\n\
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS=\"avc1.4d401e,mp4a.40.2\",AUDIO=\"aud\"\n\
low/index.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,AUDIO=\"aud\"\n\
https://other.test/hi/index.m3u8\n";

    #[test]
    fn a_master_playlist_lists_variants_with_resolved_addresses() {
        let Playlist::Master { variants, renditions } = parse_hls(MASTER, &base()).unwrap() else {
            panic!("expected a master playlist");
        };
        assert_eq!(variants.len(), 2);
        assert_eq!(variants[0].url, "https://cdn.test/video/low/index.m3u8");
        assert_eq!(variants[0].height, Some(360));
        assert_eq!(variants[0].label(), "360p");
        assert_eq!(variants[1].url, "https://other.test/hi/index.m3u8");
        assert_eq!(renditions[0].uri.as_deref(), Some("https://cdn.test/video/audio/en.m3u8"));
        assert!(renditions[0].default);

        let best = pick_variant(&variants, None).unwrap();
        assert_eq!(best.height, Some(1080));
        let asked = pick_variant(&variants, Some(&variants[0].url)).unwrap();
        assert_eq!(asked.height, Some(360));
        let audio = audio_rendition(best, &renditions).unwrap();
        assert!(audio.uri.as_deref().unwrap().ends_with("audio/en.m3u8"));
    }

    #[test]
    fn a_media_playlist_lists_segments_keys_and_the_init_section() {
        let text = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n\
#EXT-X-MAP:URI=\"init.mp4\"\n\
#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\",IV=0x000102030405060708090A0B0C0D0E0F\n\
#EXTINF:4.0,\nseg0.m4s\n\
#EXT-X-KEY:METHOD=NONE\n\
#EXTINF:2.5,\nseg1.m4s\n#EXT-X-ENDLIST\n";
        let Playlist::Media { segments, init, ended } = parse_hls(text, &base()).unwrap() else {
            panic!("expected a media playlist");
        };
        assert!(ended);
        assert_eq!(init.unwrap().url, "https://cdn.test/video/init.mp4");
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].sequence, 7);
        assert_eq!(segments[1].sequence, 8);
        assert_eq!(segments[0].duration, 4.0);
        let key = segments[0].key.as_ref().unwrap();
        assert_eq!(key.method, "AES-128");
        assert_eq!(key.uri.as_deref(), Some("https://cdn.test/video/key.bin"));
        assert_eq!(key.iv.unwrap()[15], 0x0F);
        assert!(segments[1].key.is_none(), "METHOD=NONE ends the key");
    }

    #[test]
    fn byte_ranges_follow_each_other_when_the_offset_is_left_out() {
        let text = "#EXTM3U\n#EXTINF:1,\n#EXT-X-BYTERANGE:100@0\nall.ts\n\
#EXTINF:1,\n#EXT-X-BYTERANGE:50\nall.ts\n";
        let Playlist::Media { segments, .. } = parse_hls(text, &base()).unwrap() else {
            panic!()
        };
        assert_eq!(segments[0].range, Some((100, 0)));
        assert_eq!(segments[1].range, Some((50, 100)));
    }

    #[test]
    fn a_byte_range_that_is_empty_or_overflows_is_refused() {
        assert_eq!(parse_range("0@10", 0), None);
        assert_eq!(parse_range("0", 5), None);
        assert_eq!(parse_range("10@18446744073709551615", 0), None);
        assert_eq!(parse_range("18446744073709551615", 1), None);
        assert_eq!(parse_range("10@5", 0), Some((10, 5)));
    }

    #[test]
    fn a_live_playlist_is_not_marked_ended_and_a_non_playlist_is_refused() {
        let Playlist::Media { ended, .. } = parse_hls("#EXTM3U\n#EXTINF:4,\ns.ts\n", &base()).unwrap() else {
            panic!()
        };
        assert!(!ended);
        assert!(parse_hls("<html>nope</html>", &base()).is_err());
    }

    #[test]
    fn attributes_keep_commas_inside_quotes() {
        let a = attributes("BANDWIDTH=1,CODECS=\"avc1,mp4a\",NAME=\"x\"");
        assert_eq!(attr(&a, "CODECS"), Some("avc1,mp4a"));
        assert_eq!(attr(&a, "NAME"), Some("x"));
        assert_eq!(attr(&a, "BANDWIDTH"), Some("1"));
    }

    #[test]
    fn drm_is_recognised_in_hls_and_dash() {
        let fairplay = "#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://x\",KEYFORMAT=\"com.apple.streamingkeydelivery\"\n";
        assert!(matches!(hls_protection(fairplay), Some(Protection::Drm(_))));
        let widevine = "#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,KEYFORMAT=\"urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed\"\n";
        assert!(matches!(hls_protection(widevine), Some(Protection::Drm(_))));
        let plain_sample = "#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"k\"\n";
        assert_eq!(hls_protection(plain_sample), Some(Protection::SampleAes));
        let aes = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"k\"\n";
        assert_eq!(hls_protection(aes), None);

        let mpd = "<MPD><AdaptationSet><ContentProtection schemeIdUri=\"urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed\"/></AdaptationSet></MPD>";
        assert!(mpd_protection(mpd).unwrap().contains("edef8ba9"));
        assert_eq!(mpd_protection("<MPD><AdaptationSet/></MPD>"), None);
    }
}
