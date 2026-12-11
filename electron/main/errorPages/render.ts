import offlineGameJs from "../injected/offlineGame.inject.js";
import type { PagePalette } from "../commands/appearance";
import { type Failure, type Icon, isDanger, isProceedableCert, offersGame, showsGameAlways } from "./describe";
import { tr } from "./text";

export const GAME_REPORT_HOST = "drift-game-best.invalid";
export const PROCEED_HOST = "drift-cert-proceed.invalid";

const DARK: PagePalette = {
  bgApp: "#17181c",
  bgPanel: "#26282e",
  text: "#ecedef",
  textSecondary: "#9ba0aa",
  border: "#35373d",
  accent: "#6c87f5",
  onAccent: "#ffffff",
};

const GLYPHS: Record<Icon, string> = {
  notFound: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M8.5 8.5l5 5M13.5 8.5l-5 5"/></svg>',
  offline: '<svg viewBox="0 0 24 24"><path d="M12 20h.01M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 5.2-2.7M19 12.9a10 10 0 0 0-2.3-1.7M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8A15 15 0 0 0 10.7 5M2 2l20 20"/></svg>',
  refused: '<svg viewBox="0 0 24 24"><path d="m19 5 3-3M2 22l3-3M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4ZM7.5 13.5 10 11M10.5 16.5 13 14M12 6l6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z"/></svg>',
  timeout: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  interrupted: '<svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>',
  certificate: '<svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M12 8v4M12 16h.01"/></svg>',
  redirects: '<svg viewBox="0 0 24 24"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>',
  proxy: '<svg viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  crashed: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 16s1.5-2 4-2 4 2 4 2M9 9h.01M15 9h.01"/></svg>',
  generic: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg>',
};

const ALERT_GLYPH = '<svg viewBox="0 0 24 24"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>';

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export function jsString(text: string): string {
  return JSON.stringify(text).replace(/</g, "\\u003c").replace(new RegExp("\\u2028", "g"), "\\u2028").replace(new RegExp("\\u2029", "g"), "\\u2029");
}

function baseCss(p: PagePalette): string {
  return `:root {
    --bg: ${p.bgApp}; --card: ${p.bgPanel}; --fg: ${p.text}; --muted: ${p.textSecondary}; --line: ${p.border};
    --accent: ${p.accent}; --on-accent: ${p.onAccent};
  }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; align-items: center; justify-content: center;
    background: var(--bg); color: var(--fg);
    font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  @keyframes rise { from { opacity: 0; transform: translateY(6px); } }
  .url, code { font-family: "IBM Plex Mono", "Cascadia Code", Consolas, monospace; font-size: 12.5px; }
  .actions { display: flex; gap: 8px; }
  button {
    flex: 1; height: 36px; padding: 0 14px; border-radius: 999px;
    border: 1px solid var(--line); background: transparent; color: var(--fg);
    font-size: 13px; font-weight: 600; font-family: inherit; cursor: pointer;
    transition: background-color .12s, border-color .12s, scale .12s;
  }
  button:hover { background: color-mix(in srgb, var(--fg) 7%, transparent); }
  button:active { scale: .97; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button.primary { background: var(--accent); border-color: transparent; color: var(--on-accent); }
  button.primary:hover { background: color-mix(in srgb, var(--accent) 88%, var(--fg)); }`;
}

export interface ErrorPageOptions {
  url: string;
  failure: Failure;
  code: string;
  russian: boolean;
  best: number;
  sound: boolean;
  palette: PagePalette | null;
  nonce: string;
  logo: string;
}

export function renderErrorPage(o: ErrorPageOptions): string {
  const t = (en: string) => tr(o.russian, en);
  const p = o.palette ?? DARK;
  const { failure } = o;
  const danger = isDanger(failure.icon);
  const sev = danger ? "#c62828" : "#f5a524";
  const onSev = danger ? "#ffffff" : "#1b1e24";
  const code = o.code === "" ? "" : `<div class="code">${escapeHtml(o.code)}</div>`;
  const proceed = isProceedableCert(o.code)
    ? `<div class="proceed"><button id="proceed" type="button">${escapeHtml(t("Open anyway (unsafe)"))}</button></div>`
    : "";
  const logoSrc = o.logo === "" ? "" : `data:image/png;base64,${o.logo}`;
  const logoImg = (cls: string) => (logoSrc === "" ? "" : `<img class="${cls}" alt="" src="${logoSrc}">`);

  let gameCss = "";
  let gameHtml = "";
  let gameScript = "";
  if (offersGame(failure.icon)) {
    const always = showsGameAlways(failure.icon);
    gameCss = `.game { margin: 26px auto 0; width: min(520px, calc(100vw - 48px)); }
  .game.conditional { display: none; }
  .game.conditional.on { display: block; }
  .game canvas { display: block; width: 100%; height: auto; aspect-ratio: 520 / 180; border-radius: 16px;
    background: color-mix(in srgb, var(--card) 72%, transparent); border: 1px solid var(--line);
    cursor: pointer; touch-action: none; outline: none; }
  @media (max-height: 640px) { .game, .game.conditional.on { display: none; } }`;
    gameHtml = `<div class="game${always ? "" : " conditional"}"><canvas id="game" tabindex="-1" role="img" aria-label="${escapeHtml(t("A small game while you wait: a bird between clouds. Space or a click lifts it."))}" data-hint="${escapeHtml(t("Space or click – take off"))}" data-over="${escapeHtml(t("Crashed – Space or click to fly again"))}" data-best="${escapeHtml(t("Best"))}" data-saved-best="${o.best}" data-sound="${o.sound ? 1 : 0}"></canvas></div>`;
    gameScript = `<script nonce="${o.nonce}">${offlineGameJs}
    window.addEventListener('online', function () { if (!window.__driftGamePlaying) setTimeout(retry, 400); });
    (function () {
      var box = document.querySelector('.game.conditional');
      if (!box) return;
      function sync() { box.classList.toggle('on', navigator.onLine === false); }
      sync();
      window.addEventListener('offline', sync);
      window.addEventListener('online', sync);
    })();
  </script>`;
  }

  const url = jsString(o.url);
  return `<!doctype html>
<html lang="${o.russian ? "ru" : "en"}">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(t(failure.title))}</title>
<style>
  ${baseCss(p)}
  :root { --sev: ${sev}; --on-sev: ${onSev}; }
  body {
    flex-direction: column; overflow: hidden;
    background:
      radial-gradient(46rem 26rem at 50% -4%, color-mix(in srgb, var(--sev) 24%, transparent), transparent 72%),
      radial-gradient(34rem 26rem at 50% 104%, color-mix(in srgb, var(--sev) 9%, transparent), transparent 70%),
      var(--bg);
  }
  /* A band along the top edge in the alert colour: the first thing seen, before any of the words. */
  body::before { content: ""; position: fixed; top: 0; left: 0; right: 0; height: 4px; background: var(--sev); }
  main { width: min(520px, calc(100vw - 48px)); text-align: center; animation: rise .32s cubic-bezier(.16, 1, .3, 1) both; }
  .mark { position: relative; width: 92px; height: 92px; margin: 0 auto 28px; }
  .mark::before {
    content: ""; position: absolute; inset: -28px; border-radius: 50%; z-index: -1;
    background: radial-gradient(closest-side, color-mix(in srgb, var(--sev) 38%, transparent), transparent);
    filter: blur(10px); animation: breathe 3.2s ease-in-out infinite;
  }
  /* The mark dimmed (something is not working) under a badge in full colour that says what. */
  .logo {
    width: 92px; height: 92px; border-radius: 24px; display: block;
    box-shadow: 0 14px 34px rgba(0, 0, 0, .28), 0 0 0 1px color-mix(in srgb, var(--fg) 10%, transparent);
    filter: grayscale(.55) brightness(.82);
  }
  .badge {
    position: absolute; right: -14px; bottom: -14px; width: 48px; height: 48px;
    display: grid; place-items: center; border-radius: 50%;
    background: var(--sev); color: var(--on-sev);
    box-shadow: 0 0 0 4px var(--bg), 0 8px 22px color-mix(in srgb, var(--sev) 55%, transparent);
  }
  .badge svg { width: 26px; height: 26px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
  .chip {
    display: inline-flex; align-items: center; gap: 7px; margin: 0 0 16px; padding: 6px 14px 6px 11px;
    border-radius: 999px; font-size: 13px; font-weight: 700; letter-spacing: .01em;
    background: var(--sev); color: var(--on-sev);
  }
  .chip svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.6; stroke-linecap: round; stroke-linejoin: round; }
  h1 { font-size: 26px; line-height: 1.25; margin: 0 0 12px; letter-spacing: -.01em; color: var(--fg); }
  p { font-size: 15px; line-height: 1.55; margin: 0 auto 22px; max-width: 460px; color: color-mix(in srgb, var(--fg) 86%, var(--bg)); }
  .code {
    margin: 0 0 26px; font-family: "IBM Plex Mono", "Cascadia Code", Consolas, monospace;
    font-size: 12px; letter-spacing: .02em; color: color-mix(in srgb, var(--fg) 62%, var(--bg));
  }
  .url {
    display: inline-block; max-width: 100%; box-sizing: border-box; margin: 0 0 26px; padding: 8px 11px; border-radius: 8px;
    text-align: left; word-break: break-all;
    background: color-mix(in srgb, var(--fg) 6%, transparent);
    color: color-mix(in srgb, var(--fg) 80%, var(--bg));
    border: 1px solid color-mix(in srgb, var(--sev) 45%, transparent);
  }
  .actions { justify-content: center; }
  .proceed { margin-top: 18px; }
  .proceed button {
    flex: none; height: auto; background: none; border: 0; padding: 4px 8px; font-size: 13px; font-weight: 400;
    color: color-mix(in srgb, var(--fg) 62%, var(--bg)); text-decoration: underline;
  }
  .proceed button:hover { background: none; color: var(--fg); }
  .actions button { flex: 0 0 auto; min-width: 150px; height: 40px; }
  .foot {
    position: fixed; bottom: 22px; left: 0; right: 0;
    display: flex; align-items: center; justify-content: center; gap: 8px;
    font-size: 12px; font-weight: 600; letter-spacing: .04em; color: var(--muted); opacity: .8;
  }
  .foot img { width: 16px; height: 16px; border-radius: 4px; }
  @keyframes breathe { 50% { opacity: .55; transform: scale(.94); } }
  @media (prefers-reduced-motion: reduce) { main, .mark::before { animation: none; } }
  @media (max-height: 520px) { .foot { display: none; } }
  ${gameCss}
</style>
</head>
<body>
  <main role="alert">
    <div class="mark">
      ${logoImg("logo")}
      <span class="badge" aria-hidden="true">${GLYPHS[failure.icon]}</span>
    </div>
    <div class="chip"><span aria-hidden="true">${ALERT_GLYPH}</span>${escapeHtml(t(failure.label))}</div>
    <h1>${escapeHtml(t(failure.title))}</h1>
    <p>${escapeHtml(t(failure.detail))}</p>
    <span class="url">${escapeHtml(o.url)}</span>
    ${code}
    <div class="actions">
      <button class="primary" id="retry" autofocus>${escapeHtml(t("Try again"))}</button>
      <button id="back">${escapeHtml(t("Go back"))}</button>
    </div>
    ${proceed}
    ${gameHtml}
  </main>
  <div class="foot">${logoImg("")}Drift</div>
  <script nonce="${o.nonce}">
    // This page is the browser's own, not the failed address, so "try again" goes to that address.
    function retry() { location.replace(${url}); }
    document.getElementById('retry').addEventListener('click', retry);
    document.getElementById('back').addEventListener('click', function () {
      if (history.length > 1) history.back();
    });
    var proceed = document.getElementById('proceed');
    if (proceed) proceed.addEventListener('click', function () {
      location.href = 'https://${PROCEED_HOST}/?u=' + encodeURIComponent(${url});
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && document.activeElement && document.activeElement.id !== 'back') retry();
    });
  </script>
  ${gameScript}
</body>
</html>`;
}
