// One-time helper: copies the JavaScript the Rust build injects into pages (raw string constants
// in src-tauri/src/**.rs) into electron/main/injected/<name>.inject.js, so the Electron build
// carries the same page scripts as plain JavaScript files. After this the .js files are the
// source of truth; the Rust constants are not read again.
//   node scripts/extract-injected.mjs
import fs from "node:fs";
import path from "node:path";

const OUT = "electron/main/injected";
fs.mkdirSync(OUT, { recursive: true });

// [Rust file, constant name, output name]
const SCRIPTS = [
  ["find/mod.rs", "FIND_SCRIPT", "find"],
  ["link_status/mod.rs", "LINK_STATUS_SCRIPT", "linkStatus"],
  ["suspension/mod.rs", "SUSPENSION_SCRIPT", "suspension"],
  ["throttle/mod.rs", "THROTTLE_SCRIPT", "throttle"],
  ["media_control.rs", "CONTROL_SCRIPT", "mediaControl"],
  ["adblock/video_ads.rs", "SKIP_SCRIPT", "videoAdsSkip"],
  ["adblock/youtube_ads.rs", "BLOCK_SCRIPT", "youtubeAdsBlock"],
  ["adblock/cookie_banners.rs", "UNLOCK_SCRIPT", "cookieBannersUnlock"],
  ["feeds.rs", "DETECT_SCRIPT", "feedsDetect"],
  ["pip.rs", "INSTALL_SCRIPT", "pipInstall"],
  ["pip.rs", "SUPPRESS_SCRIPT", "pipSuppress"],
  ["pip.rs", "TRIGGER_SCRIPT", "pipTrigger"],
  ["page_index/mod.rs", "EXTRACT_SCRIPT", "pageIndexExtract"],
  ["translation/detect.rs", "SAMPLE_SCRIPT", "translationSample"],
  ["translation/pipeline.rs", "COLLECT_SCRIPT", "translationCollect"],
  ["translation/pipeline.rs", "REVERT_SCRIPT", "translationRevert"],
  ["translation/pipeline.rs", "WATCH_SCRIPT", "translationWatch"],
  ["translation/pipeline.rs", "PENDING_SCRIPT", "translationPending"],
  ["translation/selection.rs", "SELECTION_SCRIPT", "translationSelection"],
  // Scripts with a placeholder the app fills in per tab (`__INITIAL_ENABLED__`, `__BLOCK__`).
  ["dark_mode.rs", "TEMPLATE", "darkMode"],
  ["autoplay.rs", "TEMPLATE", "autoplay"],
  ["webrtc.rs", "TEMPLATE", "webrtc"],
  ["fingerprint.rs", "TEMPLATE", "fingerprint"],
  ["reader_mode.rs", "READING_EXTRACT_SCRIPT", "readingExtract"],
  // The interpreter for procedural cosmetic filters (:has-text, :xpath, …).
  ["adblock/procedural.rs", "INTERPRETER", "proceduralInterpreter"],
];

let failed = 0;
for (const [file, name, out] of SCRIPTS) {
  const text = fs.readFileSync(path.join("src-tauri/src", file), "utf8");
  // pub const NAME: &str = r#"…"#;  (any number of #)
  const m = new RegExp(`(?:pub )?const ${name}: &str = r(#+)"([\\s\\S]*?)"\\1;`).exec(text);
  if (!m) {
    console.error(`NOT FOUND ${file} ${name}`);
    failed++;
    continue;
  }
  fs.writeFileSync(path.join(OUT, `${out}.inject.js`), m[2].replace(/^\n/, ""));
  console.log(`ok ${out} (${m[2].length} bytes)`);
}
process.exit(failed ? 1 : 0);
