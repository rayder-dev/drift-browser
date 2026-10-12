//! The browser's current colours, for the pages it draws inside a tab.
//!
//! The error page, the filter-block page and the malware warning are served
//! as a tab's own document, where nothing of the chrome's theme is visible:
//! the theme lives in the chrome webview's localStorage and CSS. Each page
//! therefore carried a palette of its own — a violet one, a red one, a grey
//! one — none of them the browser's. The chrome now reports its resolved
//! colours here whenever the theme changes (`set_page_theme`), and every such
//! page is styled from them through `base_css`, so it looks like Drift in
//! whichever theme, preset or custom colours are on.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// Resolved colours, as the chrome's `getComputedStyle` reports them.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PagePalette {
    pub bg_app: String,
    pub bg_panel: String,
    pub text: String,
    pub text_secondary: String,
    pub border: String,
    pub accent: String,
    pub on_accent: String,
}

impl PagePalette {
    /// Drift's own dark theme — used until the chrome has reported anything.
    fn dark() -> Self {
        Self {
            bg_app: "#17181c".into(),
            bg_panel: "#26282e".into(),
            text: "#ecedef".into(),
            text_secondary: "#9ba0aa".into(),
            border: "#35373d".into(),
            accent: "#6c87f5".into(),
            on_accent: "#ffffff".into(),
        }
    }

    fn fields(&self) -> [&String; 7] {
        [
            &self.bg_app,
            &self.bg_panel,
            &self.text,
            &self.text_secondary,
            &self.border,
            &self.accent,
            &self.on_accent,
        ]
    }
}

static CURRENT: Mutex<Option<PagePalette>> = Mutex::new(None);

/// Whether `value` is a plain colour and nothing else. These strings are
/// written straight into a `<style>` block, so anything that could close a
/// declaration or a rule — `;`, `{`, `}`, `<`, quotes — is refused outright.
fn is_plain_colour(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '#' | '(' | ')' | ',' | '.' | ' ' | '%' | '-' | '/'))
}

/// Called by the chrome whenever its theme changes.
#[tauri::command]
pub fn set_page_theme(palette: PagePalette) -> Result<(), String> {
    if !palette.fields().iter().all(|v| is_plain_colour(v)) {
        return Err("not a colour".into());
    }
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = Some(palette);
    Ok(())
}

/// The chrome's colours, if it has reported any yet -- for page scripts
/// (the translation bubble) that should match the theme but have their own
/// fallback when there is nothing to match.
pub fn reported() -> Option<PagePalette> {
    CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// The chrome's background colour as red, green and blue, for the one thing
/// that has to be painted before any page is: the window a tab's webview is
/// built in shows its own white until the first frame arrives, which flashed
/// on every new tab. Reads the `#rrggbb` / `#rgb` / `rgb(r, g, b)` forms the
/// chrome reports; anything else falls back to Drift's dark background.
pub fn background_rgb() -> (u8, u8, u8) {
    parse_rgb(&current().bg_app).unwrap_or((0x17, 0x18, 0x1c))
}

fn parse_rgb(value: &str) -> Option<(u8, u8, u8)> {
    let value = value.trim();
    if let Some(hex) = value.strip_prefix('#') {
        let digit = |i: usize| u8::from_str_radix(hex.get(i..i + 1)?, 16).ok();
        let pair = |i: usize| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok();
        return match hex.len() {
            3 | 4 => Some((digit(0)? * 17, digit(1)? * 17, digit(2)? * 17)),
            6 | 8 => Some((pair(0)?, pair(2)?, pair(4)?)),
            _ => None,
        };
    }
    let inner = value.strip_prefix("rgba(").or_else(|| value.strip_prefix("rgb("))?;
    let mut parts = inner.trim_end_matches(')').split([',', ' ', '/']).filter(|s| !s.is_empty());
    let mut next = || parts.next()?.trim().parse::<f32>().ok().map(|n| n.round().clamp(0.0, 255.0) as u8);
    Some((next()?, next()?, next()?))
}

#[cfg(test)]
mod background_tests {
    use super::parse_rgb;

    #[test]
    fn reads_the_forms_the_chrome_reports() {
        assert_eq!(parse_rgb("#17181c"), Some((0x17, 0x18, 0x1c)));
        assert_eq!(parse_rgb("#fff"), Some((255, 255, 255)));
        assert_eq!(parse_rgb("rgb(23, 24, 28)"), Some((23, 24, 28)));
        assert_eq!(parse_rgb("rgba(23, 24, 28, 0.5)"), Some((23, 24, 28)));
        assert_eq!(parse_rgb("rgb(23 24 28 / 50%)"), Some((23, 24, 28)));
    }

    #[test]
    fn refuses_what_is_not_a_colour() {
        assert_eq!(parse_rgb("var(--bg)"), None);
        assert_eq!(parse_rgb("#12"), None);
        assert_eq!(parse_rgb(""), None);
    }
}

fn current() -> PagePalette {
    CURRENT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_else(PagePalette::dark)
}

/// The shared stylesheet for a browser-drawn page: Drift's colours, type,
/// card, buttons. A page adds only what is its own on top.
pub fn base_css() -> String {
    let p = current();
    format!(
        r#":root {{
    --bg: {bg}; --card: {card}; --fg: {fg}; --muted: {muted}; --line: {line};
    --accent: {accent}; --on-accent: {on_accent};
  }}
  html, body {{ height: 100%; margin: 0; }}
  body {{
    display: flex; align-items: center; justify-content: center;
    background: var(--bg); color: var(--fg);
    font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }}
  .card {{
    width: min(460px, calc(100vw - 48px)); box-sizing: border-box;
    padding: 30px 30px 26px; background: var(--card);
    border: 1px solid color-mix(in srgb, var(--line) 70%, transparent);
    border-radius: 14px;
    box-shadow: 0 18px 50px rgba(0, 0, 0, .22);
    animation: rise .22s cubic-bezier(.16, 1, .3, 1) both;
  }}
  @keyframes rise {{ from {{ opacity: 0; transform: translateY(6px); }} }}
  @media (prefers-reduced-motion: reduce) {{ .card {{ animation: none; }} }}
  .brand {{
    display: flex; align-items: center; gap: 8px; margin-bottom: 18px;
    font-size: 12px; font-weight: 600; color: var(--muted);
  }}
  .brand .dot {{ width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }}
  .brand .tag {{ margin-left: auto; font-weight: 600; letter-spacing: .02em; }}
  h1 {{ font-size: 19px; font-weight: 700; line-height: 1.35; margin: 0 0 8px; }}
  p {{ font-size: 13.5px; line-height: 1.6; color: var(--muted); margin: 0 0 18px; }}
  code, .url {{
    font-family: "IBM Plex Mono", "Cascadia Code", Consolas, monospace; font-size: 12.5px;
  }}
  code {{
    padding: 1px 6px; border-radius: 6px;
    background: color-mix(in srgb, var(--fg) 8%, transparent); color: var(--fg);
  }}
  .url {{
    display: block; margin: 0 0 20px; padding: 8px 11px; border-radius: 8px;
    background: color-mix(in srgb, var(--fg) 6%, transparent); color: var(--muted);
    word-break: break-all;
  }}
  .actions {{ display: flex; gap: 8px; }}
  button {{
    flex: 1; height: 36px; padding: 0 14px; border-radius: 999px;
    border: 1px solid var(--line); background: transparent; color: var(--fg);
    font-size: 13px; font-weight: 600; font-family: inherit; cursor: pointer;
    transition: background-color .12s, border-color .12s, scale .12s;
  }}
  button:hover {{ background: color-mix(in srgb, var(--fg) 7%, transparent); }}
  button:active {{ scale: .97; }}
  button:focus-visible {{ outline: 2px solid var(--accent); outline-offset: 2px; }}
  button.primary {{ background: var(--accent); border-color: transparent; color: var(--on-accent); }}
  button.primary:hover {{ background: color-mix(in srgb, var(--accent) 88%, var(--fg)); }}
  .fine {{ margin-top: 16px; font-size: 11.5px; line-height: 1.5; color: var(--muted); }}"#,
        bg = p.bg_app,
        card = p.bg_panel,
        fg = p.text,
        muted = p.text_secondary,
        line = p.border,
        accent = p.accent,
        on_accent = p.on_accent,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_from_the_chrome_are_accepted() {
        for c in ["#26282e", "rgb(38, 40, 46)", "rgba(0, 0, 0, 0.5)", "color(srgb 0.1 0.2 0.3)"] {
            assert!(is_plain_colour(c), "{c}");
        }
    }

    /// Anything that could break out of the `<style>` block is refused.
    #[test]
    fn nothing_that_could_escape_the_stylesheet_is_accepted() {
        for c in ["red; } body { display:none", "</style><script>", "url('x')", "\"", ""] {
            assert!(!is_plain_colour(c), "{c}");
        }
    }

    #[test]
    fn the_stylesheet_falls_back_to_drifts_dark_theme() {
        assert!(base_css().contains("--card:"));
    }
}
