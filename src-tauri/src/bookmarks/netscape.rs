//! Reads and writes the "Netscape Bookmark File Format" — the de facto
//! standard `.html` export every major browser (Chrome, Firefox,
//! Safari) both produces and accepts, so files exported here can be
//! imported elsewhere and vice versa. No HTML parser dependency: the format
//! is old, extremely stable, and always emitted as one `<DT><A HREF="...">
//! Title</A>` entry per line, so a line-oriented scan is enough — a full
//! parser would be overkill for a format no browser has changed in decades.
fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// `&amp;` is decoded **last**, mirroring `escape_html` encoding it first.
/// Decoding it first instead meant an escaped entity round-tripped wrong:
/// `&amp;lt;` (an entity for the literal text `&lt;`) became `&lt;` and was
/// then decoded again by the following replace into `<`, so a title
/// containing markup-like text silently changed on import.
fn unescape_html(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

/// Writes `entries` (url, title, timestamp-in-milliseconds) out as a
/// Netscape-format file titled `title` — shared by bookmarks and history
/// export, which differ only in that title and which list they pass.
pub fn export<'a>(title: &str, entries: impl Iterator<Item = (&'a str, &'a str, i64)>) -> String {
    let mut out = format!(
        "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n\
         <META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">\n\
         <TITLE>{title}</TITLE>\n\
         <H1>{title}</H1>\n\
         <DL><p>\n",
        title = escape_html(title)
    );
    for (url, entry_title, timestamp_ms) in entries {
        let add_date = timestamp_ms / 1000;
        out.push_str(&format!(
            "    <DT><A HREF=\"{}\" ADD_DATE=\"{}\">{}</A>\n",
            escape_html(url),
            add_date,
            escape_html(entry_title)
        ));
    }
    out.push_str("</DL><p>\n");
    out
}

/// One parsed `<DT><A HREF="..." ADD_DATE="...">Title</A>` entry.
pub struct Entry {
    pub url: String,
    pub title: String,
    /// Unix epoch seconds, if the anchor had an `ADD_DATE` attribute
    /// (bookmarks and this app's own history export both set one).
    pub add_date: Option<i64>,
}

/// Byte offset of the `>` that closes the tag starting at the beginning of
/// `tag`, skipping any `>` that appears *inside* a quoted attribute value.
///
/// A plain `find('>')` was wrong for both halves of an anchor: a `>` in an
/// unencoded `HREF` (`?a=1>2`, which some exporters emit as-is) ended the
/// tag early, so the "title" became the tail of the attribute list, and the
/// same `>` inside a quoted `TITLE`-ish attribute did the same. Tracking
/// quote state costs one pass and makes both behave.
fn tag_end_index(tag: &str) -> Option<usize> {
    let mut quote: Option<char> = None;
    for (idx, ch) in tag.char_indices() {
        match (quote, ch) {
            (None, '"') | (None, '\'') => quote = Some(ch),
            (Some(q), c) if c == q => quote = None,
            (None, '>') => return Some(idx),
            _ => {}
        }
    }
    None
}

/// Extracts every bookmark/history anchor from a Netscape-format file.
/// Silently skips lines that don't parse as one (folder headers `<H3>`,
/// blank lines, `<DL>`/`</DL>` structure) rather than erroring — a partially
/// recognized file is more useful than an all-or-nothing failure.
pub fn parse(html: &str) -> Vec<Entry> {
    let mut result = Vec::new();
    for line in html.lines() {
        let lower = line.to_ascii_lowercase();
        let Some(anchor_start) = lower.find("<a ") else {
            continue;
        };
        let rest = &line[anchor_start..];
        let rest_lower = &lower[anchor_start..];

        let Some(tag_end) = tag_end_index(rest) else {
            continue;
        };
        let tag = &rest[..tag_end];
        let tag_lower = &rest_lower[..tag_end];

        let Some(href_pos) = tag_lower.find("href=\"") else {
            continue;
        };
        let after_href = &tag[href_pos + 6..];
        let Some(href_end) = after_href.find('"') else {
            continue;
        };
        let url = &after_href[..href_end];
        if url.is_empty() {
            continue;
        }

        let add_date = tag_lower.find("add_date=\"").and_then(|pos| {
            let after = &tag[pos + 10..];
            let end = after.find('"')?;
            after[..end].parse::<i64>().ok()
        });

        let after_tag = &rest[tag_end + 1..];
        let after_tag_lower = after_tag.to_ascii_lowercase();
        let title_raw = match after_tag_lower.find("</a>") {
            Some(end) => &after_tag[..end],
            None => after_tag,
        };
        let title = unescape_html(title_raw.trim());

        let url = unescape_html(url);
        result.push(Entry {
            title: if title.is_empty() { url.clone() } else { title },
            url,
            add_date,
        });
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_chrome_style_export() {
        let entries = parse(
            "<DL><p>\n    <DT><A HREF=\"https://example.com/a\" ADD_DATE=\"1700000000\">Example</A>\n</DL><p>",
        );
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].url, "https://example.com/a");
        assert_eq!(entries[0].title, "Example");
        assert_eq!(entries[0].add_date, Some(1_700_000_000));
    }

    /// Every browser HTML-escapes the HREF, so a URL with two query
    /// parameters arrived with a literal `&amp;` in it.
    #[test]
    fn unescapes_entities_in_the_url() {
        let entries = parse("<DT><A HREF=\"https://example.com/?a=1&amp;b=2\">Two params</A>");
        assert_eq!(entries[0].url, "https://example.com/?a=1&b=2");
    }

    #[test]
    fn round_trips_through_export() {
        let url = "https://example.com/?a=1&b=2";
        let title = "A & B <tagged>";
        let html = export(
            "Bookmarks",
            std::iter::once((url, title, 1_700_000_000_000i64)),
        );
        let entries = parse(&html);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].url, url);
        assert_eq!(entries[0].title, title);
        assert_eq!(entries[0].add_date, Some(1_700_000_000));
    }

    /// A `>` inside a quoted attribute must not be mistaken for the end of
    /// the tag — that used to cut the anchor short and turn the leftover
    /// attribute text into the "title".
    #[test]
    fn a_bare_angle_bracket_in_an_attribute_does_not_end_the_tag() {
        let entries = parse("<DT><A HREF=\"https://example.com/?q=1>2\" ADD_DATE=\"42\">Title</A>");
        assert_eq!(entries[0].url, "https://example.com/?q=1>2");
        assert_eq!(entries[0].title, "Title");
        assert_eq!(entries[0].add_date, Some(42));
    }

    /// Attributes are read from this anchor's own tag only — a second
    /// anchor later on the line used to be able to donate its ADD_DATE.
    #[test]
    fn a_later_anchor_does_not_donate_its_attributes() {
        let entries = parse("<DT><A HREF=\"https://a.test/\">A</A> <A HREF=\"https://b.test/\" ADD_DATE=\"99\">B</A>");
        assert_eq!(entries.len(), 1, "one anchor per line is the format");
        assert_eq!(entries[0].url, "https://a.test/");
        assert_eq!(
            entries[0].add_date, None,
            "picked up the next anchor's date"
        );
    }

    #[test]
    fn skips_folder_headers_and_structure() {
        let entries = parse("<DL><p>\n    <DT><H3>Folder</H3>\n    <DL><p>\n</DL><p>\n</DL><p>");
        assert!(entries.is_empty());
    }

    #[test]
    fn falls_back_to_the_url_when_the_title_is_empty() {
        let entries = parse("<DT><A HREF=\"https://example.com/\"></A>");
        assert_eq!(entries[0].title, "https://example.com/");
    }
}
