/// Renders the interstitial shown in place of a page whose host matched
/// `ThreatList` — served directly as the navigation's response body (see
/// `adblock::webview_filter`), the same way other browsers' own Safe Browsing
/// warning replaces the page rather than letting it load first.
///
/// Self-contained (no external CSS/JS/fonts): this is served as the raw
/// response body for what would otherwise be a network request to a
/// malicious host, so it must not depend on anything that host — or the
/// network — could interfere with.
///
/// "Continue anyway" and "Back to safety" both call into
/// `commands::security::bypass_threat_warning` / plain `history.back()` via
/// the same `window.__TAURI__.core.invoke` bridge every other tab webview
/// page uses. The bypass call passes no arguments at all: the command reads
/// the host straight off the calling webview's URL, so neither this page nor
/// any other can nominate a *different* host to silence.
pub fn render(host: &str, russian: bool) -> String {
    use crate::ui_text::tr;
    let lang = if russian { "ru" } else { "en" };
    let title = tr(russian, "Warning: suspicious site");
    let badge = tr(russian, "Deceptive site ahead");
    let heading = tr(
        russian,
        "This site was flagged as known malware or phishing",
    );
    let explanation = tr(russian, "matches an entry in a locally downloaded list of known-malicious domains. It may try to steal information or install harmful software.");
    let safety = tr(russian, "Back to safety");
    let proceed = tr(russian, "Continue anyway");
    let fine_print = tr(
        russian,
        "This check ran entirely on your device – nothing about this page was sent anywhere.",
    );
    let escaped = html_escape(host);
    // Drift's card and type (see `page_theme`), with red in place of the
    // theme's accent: this one really is a warning, and should read as one.
    let base = crate::page_theme::base_css();
    format!(
        r##"<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<title>{title}</title>
<style>
  {base}
  :root {{ --accent: #e5484d; --on-accent: #ffffff; }}
  .brand .tag {{ color: var(--accent); text-transform: uppercase; }}
</style>
</head>
<body>
  <div class="card">
    <div class="brand"><span class="dot"></span>Drift<span class="tag">&#9888; {badge}</span></div>
    <h1>{heading}</h1>
    <p><code>{escaped}</code> {explanation}</p>
    <div class="actions">
      <button class="primary" id="safety">{safety}</button>
      <button id="proceed">{proceed}</button>
    </div>
    <div class="fine">{fine_print}</div>
  </div>
  <script>
    document.getElementById('safety').addEventListener('click', function () {{
      if (window.history.length > 1) {{ window.history.back(); }}
      else {{ window.location.href = 'about:blank'; }}
    }});
    document.getElementById('proceed').addEventListener('click', function () {{
      try {{
        window.__TAURI__.core.invoke('plugin:page-bridge|bypass_threat_warning')
          .then(function () {{ window.location.reload(); }});
      }} catch (e) {{}}
    }});
  </script>
</body>
</html>"##
    )
}

/// The page shown when the ad filter matches the page being *opened* -- not
/// an ad on it, the site itself. That used to be answered with an empty
/// response, which the browser presented as "Page not loaded", like a site
/// that is down: a search result clicked, and nothing but a failure with no
/// reason given and no way through. This says what happened, and lets the
/// reader open it anyway. Calmer than the malware warning above on purpose:
/// a filter list is a guess about ads and trackers, not a safety verdict.
pub fn render_filter_block(host: &str, russian: bool) -> String {
    let lang = if russian { "ru" } else { "en" };
    let (title, heading, explanation, back, proceed, fine_print) = if russian {
        (
            "Сайт заблокирован фильтром",
            "Drift не стал открывать этот сайт",
            "есть в списках блокировки рекламы и трекеров. Обычно так помечают рекламные и всплывающие сайты, но иногда в списки попадают и обычные.",
            "Назад",
            "Открыть всё равно",
            "Сайт откроется до конца сеанса; реклама на нём по-прежнему будет блокироваться. Совсем отключить блокировку для сайта можно в меню слева от адреса.",
        )
    } else {
        (
            "Site blocked by a filter",
            "Drift did not open this site",
            "is on an ad- and tracker-blocking list. Lists usually catch ad and pop-up sites, but ordinary sites sometimes end up on them too.",
            "Go back",
            "Open anyway",
            "It stays open for this session; ads on it are still blocked. Blocking can be turned off for the site entirely from the menu left of the address.",
        )
    };
    let escaped = html_escape(host);
    let tag = if russian { "Фильтр рекламы" } else { "Ad filter" };
    let base = crate::page_theme::base_css();
    format!(
        r##"<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<title>{title}</title>
<style>
  {base}
</style>
</head>
<body>
  <div class="card">
    <div class="brand"><span class="dot"></span>Drift<span class="tag">{tag}</span></div>
    <h1>{heading}</h1>
    <p><code>{escaped}</code> {explanation}</p>
    <div class="actions">
      <button class="primary" id="back">{back}</button>
      <button id="proceed">{proceed}</button>
    </div>
    <div class="fine">{fine_print}</div>
  </div>
  <script>
    document.getElementById('back').addEventListener('click', function () {{
      if (window.history.length > 1) {{ window.history.back(); }}
      else {{ window.location.href = 'about:blank'; }}
    }});
    document.getElementById('proceed').addEventListener('click', function () {{
      try {{
        window.__TAURI__.core.invoke('plugin:page-bridge|bypass_filter_block')
          .then(function () {{ window.location.reload(); }});
      }} catch (e) {{}}
    }});
  </script>
</body>
</html>"##
    )
}

/// The page shown in place of a site whose name imitates another one with
/// letters from a different alphabet (see `privacy::is_lookalike_host`).
/// `host` is the real, encoded name; `shown` is how it would be drawn.
///
/// "Continue anyway" goes through the same command as the malware warning
/// (`bypass_threat_warning`): the tab has been recorded as showing this
/// warning for this host, which is all that command checks.
pub fn render_lookalike(host: &str, shown: &str, russian: bool) -> String {
    let lang = if russian { "ru" } else { "en" };
    let (title, tag, heading, explanation, back, proceed, fine_print) = if russian {
        (
            "Внимание: адрес похож на другой",
            "Подозрительный адрес",
            "Название этого сайта составлено из букв разных алфавитов",
            "выглядит как привычный адрес, но часть его букв взята из другого алфавита. Так подделывают сайты банков и сервисов, чтобы украсть пароль.",
            "Назад",
            "Всё равно открыть",
            "Настоящее (закодированное) имя сайта:",
        )
    } else {
        (
            "Warning: look-alike address",
            "Suspicious address",
            "This site's name mixes letters from different alphabets",
            "looks like a familiar address, but some of its letters come from another alphabet. That is how fake bank and service sites are made, to steal a password.",
            "Go back",
            "Open anyway",
            "The site's real (encoded) name:",
        )
    };
    let escaped_shown = html_escape(shown);
    let escaped_host = html_escape(host);
    let base = crate::page_theme::base_css();
    format!(
        r##"<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<title>{title}</title>
<style>
  {base}
  :root {{ --accent: #e5484d; --on-accent: #ffffff; }}
  .brand .tag {{ color: var(--accent); text-transform: uppercase; }}
</style>
</head>
<body>
  <div class="card">
    <div class="brand"><span class="dot"></span>Drift<span class="tag">&#9888; {tag}</span></div>
    <h1>{heading}</h1>
    <p><code>{escaped_shown}</code> {explanation}</p>
    <div class="actions">
      <button class="primary" id="back">{back}</button>
      <button id="proceed">{proceed}</button>
    </div>
    <div class="fine">{fine_print} <code>{escaped_host}</code></div>
  </div>
  <script>
    document.getElementById('back').addEventListener('click', function () {{
      if (window.history.length > 1) {{ window.history.back(); }}
      else {{ window.location.href = 'about:blank'; }}
    }});
    document.getElementById('proceed').addEventListener('click', function () {{
      try {{
        window.__TAURI__.core.invoke('plugin:page-bridge|bypass_threat_warning')
          .then(function () {{ window.location.reload(); }});
      }} catch (e) {{}}
    }});
  </script>
</body>
</html>"##
    )
}

fn html_escape(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '&' => "&amp;".to_string(),
            '<' => "&lt;".to_string(),
            '>' => "&gt;".to_string(),
            '"' => "&quot;".to_string(),
            '\'' => "&#39;".to_string(),
            other => other.to_string(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The host is display-only now — nothing about it reaches the inline
    /// script — but it still lands in markup, so it must stay escaped.
    #[test]
    fn the_filter_block_page_escapes_the_host_and_offers_a_way_through() {
        let html = render_filter_block("x\"><script>alert(1)</script>.test", true);
        assert!(!html.contains("<script>alert(1)"));
        assert!(html.contains("bypass_filter_block"));
        assert!(html.contains("Открыть всё равно"));
    }

    #[test]
    fn host_is_html_escaped_in_the_rendered_page() {
        let html = render("evil\"><script>alert(1)</script>.test", false);
        assert!(!html.contains("<script>alert(1)"));
        assert!(html.contains("&lt;script&gt;"));
    }

    /// The bypass call must carry no host argument — that was the hole.
    #[test]
    fn bypass_is_invoked_without_arguments() {
        let html = render("bad.test", false);
        assert!(html.contains("invoke('plugin:page-bridge|bypass_threat_warning')"));
        assert!(!html.contains("host:"));
    }
}
