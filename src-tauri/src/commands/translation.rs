//! Page translation, driven from the toolbar.
//!
//! The whole flow lives here because each step needs the one before it:
//! collect text from the page, make sure the model is on disk, translate off
//! the UI thread, write the results back.
//!
//! Nothing in this file may block the WebView2 UI thread. Model download is
//! async; inference runs on `spawn_blocking`, because a page-sized batch takes
//! tens of milliseconds and that thread also services every tab's network
//! request handler.

use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::settings::storage::SettingsState;
use crate::state::tab_state::tab_webview_label;
use crate::translation::{
    detect, models, pipeline, SegmentCache, TranslationEngine, DEFAULT_WORKERS,
};

/// Which `translate_page` run, per tab, is the current one — a run bumps
/// this for its own tab before doing any work and checks it's still the
/// value it bumped to before applying each batch or handing off to
/// `spawn_incremental`.
///
/// Nothing previously stopped two `translate_page` calls for the same tab
/// running at once: a double-click on the toolbar button, or
/// `maybe_auto_translate` racing a manual click, started two independent
/// pipelines that each downloaded/loaded models, translated, and — worse —
/// each called `spawn_incremental`, leaving two uncancellable 10-minute
/// polling loops both `eval`-ing the page and racing each other's progress
/// events. A run that finds it's no longer current bows out instead of
/// applying stale results or spawning a watcher that would just fight the
/// newer run's own.
#[derive(Default)]
pub struct TranslationState {
    generation: Mutex<HashMap<String, u64>>,
}

impl TranslationState {
    /// Claims the next generation for `id` and returns it.
    fn begin(&self, id: &str) -> u64 {
        let mut gens = self.generation.lock();
        let next = gens.get(id).copied().unwrap_or(0) + 1;
        gens.insert(id.to_string(), next);
        next
    }

    /// Whether `gen` is still the latest one claimed for `id` — `false`
    /// means a newer `translate_page` call has since started for this tab.
    fn is_current(&self, id: &str, gen: u64) -> bool {
        self.generation.lock().get(id).copied() == Some(gen)
    }
}

/// One block of the page, as HTML.
///
/// HTML rather than plain text on purpose: the model has to see the inline
/// markup to put it back around the right words, and — more importantly — a
/// whole block is a whole sentence. See `pipeline` for what translating text
/// nodes separately does to grammatical agreement.
#[derive(Debug, Deserialize)]
struct Block {
    id: u64,
    html: String,
}

/// The same block with its content translated.
#[derive(Debug, Serialize)]
struct Translated {
    id: u64,
    html: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationProgress {
    pub tab_id: String,
    /// `downloading` | `translating` | `done` | `error`
    pub stage: String,
    /// 0..100 during a download, otherwise absent.
    pub percent: Option<u8>,
    pub message: Option<String>,
}

fn emit(app: &AppHandle, progress: TranslationProgress) {
    let tab_id = progress.tab_id.clone();
    crate::browser_window::emit_to_tab_window(app, &tab_id, "translation-progress", progress);
}

/// What one click on the translate button should do.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationPlan {
    /// Detected page language, or null when it could not be told.
    pub source: Option<String>,
    /// Language the user reads in, from settings.
    pub target: String,
    /// True when the page is already in the target language, so translating
    /// it would be a no-op.
    pub same_language: bool,
    /// Whether a model exists for this direction at all.
    pub supported: bool,
    /// True when it has to go through English (two models, two passes).
    pub pivot: bool,
    /// Whether that model is already on disk.
    pub downloaded: bool,
}

/// Works out what translating this page would mean, without doing it.
///
/// The button needs this to be a single click: detect the language, look up
/// the user's target, and know whether it will need a download — all before
/// anyone picks anything from a menu.
#[tauri::command]
pub async fn plan_translation(app: AppHandle, id: String) -> Result<TranslationPlan, String> {
    let target = app
        .state::<SettingsState>()
        .settings
        .lock()
        .translation_target_lang
        .clone();

    let sample = eval_for_string(&app, &id, detect::SAMPLE_SCRIPT).await?;
    let source = detect::detect_page(&sample);

    let cache_root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no local data dir: {e}"))?;

    let (supported, downloaded, same_language, pivot) = match source.as_deref() {
        Some(src) if src == target => (false, false, true, false),
        Some(src) => match models::route(src, &target).await {
            Some(route) => {
                let pivot = route == models::Route::Pivot;
                let downloaded = models::legs(src, &target, &route)
                    .iter()
                    .all(|(f, t)| models::is_downloaded(&cache_root, f, t));
                (true, downloaded, false, pivot)
            }
            None => (false, false, false, false),
        },
        None => (false, false, false, false),
    };

    Ok(TranslationPlan {
        source,
        target,
        same_language,
        supported,
        downloaded,
        pivot,
    })
}

/// Segments handed to the engine in one call.
///
/// A compromise between two costs that pull opposite ways. The engine batches
/// across its workers, so a call carrying one segment wastes most of the
/// throughput — which is why the whole page used to go in one call. But a
/// single call over a long article also means nothing reaches the screen
/// until all of it is done. At this size a chunk still fills the worker pool
/// while landing on the page every few hundred milliseconds, which is what
/// makes the text appear to fill in rather than flip.
const SEGMENT_BATCH: usize = 32;

/// Worker threads to run the engine with.
///
/// `DEFAULT_WORKERS` is 2, chosen as a safe floor for a machine that is also
/// rendering pages. The measurements in `translation::engine` show 4 workers
/// at 352 sentences/s against 2 at 205 — a 72% gain for one more core's worth
/// of work — so a machine with cores to spare should not be held at the
/// floor. Capped at 4 because the same measurements show 8 buying only 9%
/// more for 67% more CPU, and each worker costs roughly 117 MB.
///
/// Half the cores, so translating never takes the machine over.
fn worker_count() -> usize {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2);
    (cores / 2).clamp(DEFAULT_WORKERS, 4)
}

fn percent_of(done: usize, total: usize) -> u8 {
    if total == 0 {
        return 100;
    }
    done.saturating_mul(100)
        .checked_div(total)
        .unwrap_or(0)
        .min(100) as u8
}

/// Puts one batch of translated blocks on the page.
///
/// A tab closed or navigated away mid-translation is not an error worth
/// failing the whole run over — there is simply nowhere left to put the
/// text — but it does mean stopping, so it is reported as one.
fn apply_batch(app: &AppHandle, id: &str, payload: &[Translated]) -> Result<(), String> {
    if payload.is_empty() {
        return Ok(());
    }
    let json = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let webview = app
        .get_webview(&tab_webview_label(id))
        .ok_or_else(|| format!("tab {id} has no webview"))?;
    webview
        .eval(pipeline::apply_script(&json))
        .map_err(|e| format!("failed to apply translations: {e}"))
}

/// Translates the page in `tab_id` from `source` to `target`.
///
/// Returns the number of text nodes replaced. Downloads the model first if it
/// is not cached, reporting progress as it goes — the first use of a direction
/// pulls roughly 22 MB, which is far too long to leave the UI silent.
///
/// # Why the page fills in rather than flips
///
/// Results reach the page as they are produced, in three stages. Cache hits
/// go first and cost nothing, so a revisited article is largely readable
/// before any inference starts. The rest is translated `SEGMENT_BATCH`
/// segments at a time, each batch applied the moment it lands. Blocks arrive
/// in document order, so the top of the page — the part actually being looked
/// at — is done first.
///
/// This used to be one `translate_html` call over every missing segment and
/// one `eval` at the end: a long article sat untranslated under an
/// indeterminate spinner for the whole run and then swapped wholesale.
/// Reporting a real percentage falls out of the same change.
#[tauri::command]
pub async fn translate_page(
    app: AppHandle,
    id: String,
    source: String,
    target: String,
) -> Result<usize, String> {
    // Every failure reaches the toolbar button, not just a failed download.
    // Its callers fire this and move on (the menu closes at once), so an
    // error returned without an event — no model for the pair, a page that
    // could not be read — looked exactly like the translator doing nothing.
    let result = translate_page_inner(app.clone(), id.clone(), source, target).await;
    if let Err(e) = &result {
        emit(
            &app,
            TranslationProgress {
                tab_id: id,
                stage: "error".into(),
                percent: None,
                message: Some(e.clone()),
            },
        );
    }
    result
}

async fn translate_page_inner(
    app: AppHandle,
    id: String,
    source: String,
    target: String,
) -> Result<usize, String> {
    let my_gen = app.state::<TranslationState>().begin(&id);

    let cache_root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no local data dir: {e}"))?;

    // Whatever an earlier run put on the page goes back first. The collector
    // skips every block it has already tagged, so translating a translated
    // page — "English → German" picked from the menu right after "English →
    // Russian" — used to find nothing left to collect, report "done", and
    // leave the Russian on screen: the translator looking busy and doing
    // nothing. From the original text, any direction works.
    if let Some(webview) = app.get_webview(&tab_webview_label(&id)) {
        let _ = webview.eval(pipeline::REVERT_SCRIPT);
    }

    let blocks = collect_blocks(&app, &id).await?;
    if blocks.is_empty() {
        // An error, not "done": "done" marks the page as translated.
        return Err(if crate::ui_text::russian(&app) {
            "На странице не нашлось текста для перевода".to_string()
        } else {
            "No text to translate on this page".to_string()
        });
    }

    let route = models::route(&source, &target)
        .await
        .ok_or_else(|| format!("no model for {source}->{target}"))?;
    let legs = models::legs(&source, &target, &route);

    let mut downloaded_any = false;
    for (from, to) in &legs {
        if models::is_downloaded(&cache_root, from, to) {
            continue;
        }
        downloaded_any = true;
        let app_for_progress = app.clone();
        let tab_for_progress = id.clone();
        models::download(&cache_root, from, to, move |done, total| {
            // Capped: a server that sends more than it announced would make
            // `as u8` wrap (300 became 44) and the bar jump backwards.
            let percent = done
                .checked_mul(100)
                .and_then(|n| n.checked_div(total))
                .unwrap_or(0)
                .min(100) as u8;
            emit(
                &app_for_progress,
                TranslationProgress {
                    tab_id: tab_for_progress.clone(),
                    stage: "downloading".into(),
                    percent: Some(percent),
                    message: None,
                },
            );
        })
        .await
        .map_err(|e| {
            emit(
                &app,
                TranslationProgress {
                    tab_id: id.clone(),
                    stage: "error".into(),
                    percent: None,
                    message: Some(e.to_string()),
                },
            );
            e.to_string()
        })?;
    }

    if downloaded_any {
        // A fresh model replaces whatever answered for this pair before —
        // possibly a mismatched set whose garbage is sitting in the cache.
        app.state::<Arc<SegmentCache>>().clear();
        spawn_reverse_download(cache_root.clone(), &source, &target);
    }

    emit(
        &app,
        TranslationProgress {
            tab_id: id.clone(),
            stage: "translating".into(),
            percent: None,
            message: None,
        },
    );

    let texts: Vec<String> = blocks.iter().map(|b| b.html.clone()).collect();
    let cache = app.state::<Arc<SegmentCache>>().inner().clone();
    let cached = cache.lookup(&source, &target, &texts);

    if !app.state::<TranslationState>().is_current(&id, my_gen) {
        // A newer `translate_page` call for this tab started while this one
        // was still resolving routes/downloading models above — let that
        // one do the actual translating instead of racing it.
        return Ok(0);
    }

    let total = blocks.len();
    let mut done = 0usize;
    // Blocks whose text actually changed. A run can go through every step and
    // still change nothing — the page detected as the wrong language, so the
    // model hands the text straight back — and reporting that as "done" is
    // what made the translator look as if it had worked when it had not.
    let mut changed = 0usize;
    let differs = |from: &str, to: &str| !to.is_empty() && to.trim() != from.trim();

    let hits: Vec<Translated> = blocks
        .iter()
        .zip(&cached)
        .filter_map(|(block, hit)| {
            hit.as_ref().map(|html| Translated {
                id: block.id,
                html: html.clone(),
            })
        })
        .collect();
    if !hits.is_empty() {
        changed += blocks
            .iter()
            .zip(&cached)
            .filter(|(block, hit)| hit.as_deref().is_some_and(|h| differs(&block.html, h)))
            .count();
        done += hits.len();
        apply_batch(&app, &id, &hits)?;
        emit(
            &app,
            TranslationProgress {
                tab_id: id.clone(),
                stage: "translating".into(),
                percent: Some(percent_of(done, total)),
                message: None,
            },
        );
    }

    let dirs: Vec<(String, String, std::path::PathBuf)> = legs
        .iter()
        .map(|(f, t)| (f.clone(), t.clone(), models::model_dir(&cache_root, f, t)))
        .collect();

    let pending: Vec<(&Block, &String)> = blocks
        .iter()
        .zip(&texts)
        .zip(&cached)
        .filter(|(_, hit)| hit.is_none())
        .map(|((block, text), _)| (block, text))
        .collect();

    for chunk in pending.chunks(SEGMENT_BATCH) {
        if !app.state::<TranslationState>().is_current(&id, my_gen) {
            return Ok(done);
        }
        let sources: Vec<String> = chunk.iter().map(|(_, text)| (*text).clone()).collect();
        let dirs_for_task = dirs.clone();
        let to_translate = sources.clone();

        let fresh = tauri::async_runtime::spawn_blocking(move || {
            let engine = TranslationEngine::shared(worker_count()).map_err(|e| e.to_string())?;
            let mut current = to_translate;
            for (from, to, dir) in &dirs_for_task {
                engine
                    .load_model_lru(from, to, dir)
                    .map_err(|e| e.to_string())?;
                current = engine
                    .translate_html(from, to, &current)
                    .map_err(|e| e.to_string())?;
            }
            Ok::<Vec<String>, String>(current)
        })
        .await
        .map_err(|e| format!("translation task failed: {e}"))?
        .inspect_err(|e: &String| {
            emit(
                &app,
                TranslationProgress {
                    tab_id: id.clone(),
                    stage: "error".into(),
                    percent: None,
                    message: Some(e.clone()),
                },
            );
        })?;

        cache.store(&source, &target, &sources, &fresh);
        changed += sources
            .iter()
            .zip(&fresh)
            .filter(|(from, to)| differs(from, to))
            .count();

        let payload: Vec<Translated> = chunk
            .iter()
            .zip(&fresh)
            .map(|((block, _), html)| Translated {
                id: block.id,
                html: html.clone(),
            })
            .collect();
        done += payload.len();
        apply_batch(&app, &id, &payload)?;
        emit(
            &app,
            TranslationProgress {
                tab_id: id.clone(),
                stage: "translating".into(),
                percent: Some(percent_of(done, total)),
                message: None,
            },
        );
    }

    let count = done;
    if !app.state::<TranslationState>().is_current(&id, my_gen) {
        return Ok(count);
    }
    if changed == 0 {
        if let Some(webview) = app.get_webview(&tab_webview_label(&id)) {
            let _ = webview.eval(pipeline::REVERT_SCRIPT);
        }
        return Err(if crate::ui_text::russian(&app) {
            format!("Перевод ничего не изменил – похоже, страница не на языке «{source}». Выберите направление вручную.")
        } else {
            format!("Translation changed nothing – the page does not seem to be in \"{source}\". Pick the direction by hand.")
        });
    }
    let webview = app
        .get_webview(&tab_webview_label(&id))
        .ok_or_else(|| format!("tab {id} has no webview"))?;
    let _ = webview.eval(pipeline::WATCH_SCRIPT);
    spawn_incremental(&app, &id, &source, &target, my_gen);

    // Which direction is now on the page, so the toolbar can say "English →
    // Russian" while it is showing, rather than still offering to translate
    // from English as if nothing had happened.
    crate::browser_window::emit_to_tab_window(
        &app,
        &id,
        "translation-applied",
        serde_json::json!({ "tabId": &id, "source": &source, "target": &target }),
    );

    emit(
        &app,
        TranslationProgress {
            tab_id: id.clone(),
            stage: "done".into(),
            percent: None,
            message: None,
        },
    );
    Ok(count)
}

/// How long the incremental pass keeps watching one page.
///
/// Bounded rather than forever: a tab left open on a live feed would otherwise
/// hold a task and wake up every few seconds for the life of the process. Ten
/// minutes covers reading an article and a good stretch of scrolling; a
/// navigation restarts it anyway.
const INCREMENTAL_WINDOW: std::time::Duration = std::time::Duration::from_secs(600);
/// Gap between checks. Long enough to be nearly free, short enough that
/// scrolled-to content is translated before it has been stared at.
const INCREMENTAL_POLL: std::time::Duration = std::time::Duration::from_millis(1200);

/// Keeps translating content that appears after the first pass.
///
/// `gen` is the generation `translate_page` claimed for this run — checked
/// on every iteration so that a later `translate_page` call for the same
/// tab (a re-translation into a different language, most obviously) retires
/// this loop instead of leaving it running alongside a newer one, both
/// polling and `eval`-ing the same page.
fn spawn_incremental(app: &AppHandle, id: &str, source: &str, target: &str, gen: u64) {
    let app = app.clone();
    let id = id.to_string();
    let source = source.to_string();
    let target = target.to_string();

    tauri::async_runtime::spawn(async move {
        let started = std::time::Instant::now();
        while started.elapsed() < INCREMENTAL_WINDOW {
            tokio::time::sleep(INCREMENTAL_POLL).await;

            if !app.state::<TranslationState>().is_current(&id, gen) {
                return;
            }

            let Some(webview) = app.get_webview(&tab_webview_label(&id)) else {
                return;
            };
            let _ = webview;

            match eval_for_string(&app, &id, pipeline::PENDING_SCRIPT).await {
                Ok(flag) if flag != "true" => continue,
                Ok(_) => {}
                Err(_) => return,
            }

            if let Err(e) = translate_new_blocks(&app, &id, &source, &target, gen).await {
                log::debug!("incremental translation stopped for {id}: {e}");
                return;
            }
        }
    });
}

/// One incremental pass: whatever the collector has not seen before.
///
/// Silent by design — no progress events. These fire while the reader is
/// scrolling, and flashing the toolbar spinner every second would be worse
/// than the untranslated text it is fixing.
async fn translate_new_blocks(
    app: &AppHandle,
    id: &str,
    source: &str,
    target: &str,
    gen: u64,
) -> Result<usize, String> {
    let blocks = collect_blocks(app, id).await?;
    if blocks.is_empty() {
        return Ok(0);
    }
    // "Show original" (or a newer translation) can land while this pass is
    // collecting or translating; its result must not be written over that.
    let still_current = || app.state::<TranslationState>().is_current(id, gen);
    if !still_current() {
        return Ok(0);
    }

    let cache_root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no local data dir: {e}"))?;
    let route = models::route(source, target)
        .await
        .ok_or_else(|| format!("no model for {source}->{target}"))?;
    let legs = models::legs(source, target, &route);
    if !legs
        .iter()
        .all(|(f, t)| models::is_downloaded(&cache_root, f, t))
    {
        return Err("models are not available".to_string());
    }

    let texts: Vec<String> = blocks.iter().map(|b| b.html.clone()).collect();
    let cache = app.state::<Arc<SegmentCache>>().inner().clone();
    let cached = cache.lookup(source, target, &texts);
    let missing: Vec<String> = texts
        .iter()
        .zip(&cached)
        .filter(|(_, hit)| hit.is_none())
        .map(|(text, _)| text.clone())
        .collect();

    let fresh: Vec<String> = if missing.is_empty() {
        Vec::new()
    } else {
        let dirs: Vec<(String, String, std::path::PathBuf)> = legs
            .iter()
            .map(|(f, t)| (f.clone(), t.clone(), models::model_dir(&cache_root, f, t)))
            .collect();
        let to_translate = missing.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let engine = TranslationEngine::shared(DEFAULT_WORKERS).map_err(|e| e.to_string())?;
            let mut current = to_translate;
            for (from, to, dir) in &dirs {
                engine
                    .load_model_lru(from, to, dir)
                    .map_err(|e| e.to_string())?;
                current = engine
                    .translate_html(from, to, &current)
                    .map_err(|e| e.to_string())?;
            }
            Ok::<Vec<String>, String>(current)
        })
        .await
        .map_err(|e| format!("translation task failed: {e}"))??
    };

    cache.store(source, target, &missing, &fresh);
    if !still_current() {
        return Ok(0);
    }

    let mut fresh_iter = fresh.into_iter();
    let payload: Vec<Translated> = blocks
        .into_iter()
        .zip(cached)
        .map(|(block, hit)| Translated {
            id: block.id,
            html: hit.unwrap_or_else(|| fresh_iter.next().unwrap_or_default()),
        })
        .collect();
    let count = payload.len();

    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let webview = app
        .get_webview(&tab_webview_label(id))
        .ok_or_else(|| format!("tab {id} has no webview"))?;
    webview
        .eval(pipeline::apply_script(&json))
        .map_err(|e| format!("failed to apply translations: {e}"))?;
    Ok(count)
}

/// Translates a short piece of text, for the selection popup.
///
/// Separate from the page pipeline: there is no DOM to write back to, the
/// input is plain text rather than HTML, and the answer is wanted in
/// milliseconds because somebody is looking at a bubble waiting for it.
#[tauri::command]
pub async fn translate_text(
    app: AppHandle,
    text: String,
    target: Option<String>,
) -> Result<String, String> {
    translate_phrase(app, text, target, None, None, DownloadPolicy::Always)
        .await
        .map(|out| out.text)
}

/// Who is asking for a phrase to be translated, which decides whether a missing
/// language model may be fetched for it.
#[derive(Clone, Copy)]
pub enum DownloadPolicy {
    /// The browser's own interface asked: the person did it, so fetch.
    Always,
    /// A web page asked (`request_selection_translation` is reachable from any
    /// site and any frame in it). A page must not be able to make the browser
    /// download model after model, so it is allowed only from the tab in front
    /// and a few times in a while.
    FromPage { foreground: bool },
}

/// At most this many model downloads started by pages in `PAGE_DOWNLOAD_WINDOW`.
const PAGE_DOWNLOADS: usize = 3;
const PAGE_DOWNLOAD_WINDOW: std::time::Duration = std::time::Duration::from_secs(600);

static PAGE_DOWNLOAD_TIMES: std::sync::LazyLock<Mutex<std::collections::VecDeque<std::time::Instant>>> =
    std::sync::LazyLock::new(Default::default);

/// Claims one of the page-started downloads, if any are left.
fn page_download_slot() -> bool {
    let now = std::time::Instant::now();
    let mut times = PAGE_DOWNLOAD_TIMES.lock();
    while times.front().is_some_and(|t| now.duration_since(*t) > PAGE_DOWNLOAD_WINDOW) {
        times.pop_front();
    }
    if times.len() >= PAGE_DOWNLOADS {
        return false;
    }
    times.push_back(now);
    true
}

/// A translated phrase and the direction it went, so the bubble can say
/// "Russian → English" instead of leaving the reader to guess what happened.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhraseTranslation {
    pub source: String,
    pub target: String,
    pub text: String,
    /// The phrase is already in the target language; `text` is the input.
    pub same_language: bool,
}

/// `translate_text` with its working shown. `hint` is the page's own
/// `<html lang>`, which settles the language of a phrase too short for the
/// detector (see `detect::detect_phrase`).
pub async fn translate_phrase(
    app: AppHandle,
    text: String,
    target: Option<String>,
    hint: Option<String>,
    context: Option<String>,
    policy: DownloadPolicy,
) -> Result<PhraseTranslation, String> {
    let trimmed = text.trim();
    let target = match target {
        Some(t) => t,
        None => app
            .state::<SettingsState>()
            .settings
            .lock()
            .translation_target_lang
            .clone(),
    };
    if trimmed.is_empty() {
        return Ok(PhraseTranslation {
            source: target.clone(),
            target,
            text: String::new(),
            same_language: true,
        });
    }
    let trimmed: String = trimmed.chars().take(5000).collect();

    // In the interface language, like this file's other errors.
    let russian = crate::ui_text::russian(&app);
    let source = detect::detect_phrase(&trimmed, hint.as_deref(), context.as_deref())
        .ok_or_else(|| {
            if russian {
                "не удалось определить язык".to_string()
            } else {
                "couldn't tell which language this is".to_string()
            }
        })?;
    if source == target {
        return Ok(PhraseTranslation {
            source,
            target,
            text: trimmed,
            same_language: true,
        });
    }

    let cache_root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no local data dir: {e}"))?;
    let route = models::route(&source, &target)
        .await
        .ok_or_else(|| {
            if russian {
                format!("нет модели для {source} → {target}")
            } else {
                format!("no model for {source} → {target}")
            }
        })?;
    let legs = models::legs(&source, &target, &route);

    for (from, to) in &legs {
        if models::is_downloaded(&cache_root, from, to) {
            continue;
        }
        if let DownloadPolicy::FromPage { foreground } = policy {
            if !foreground || !page_download_slot() {
                return Err(if russian {
                    "Языковая модель ещё не скачана. Переведите страницу на этом языке или скачайте модель в Настройках → Перевод.".to_string()
                } else {
                    "This language's model is not downloaded yet. Translate a page in it once, or download it in Settings → Translation.".to_string()
                });
            }
        }
        models::download(&cache_root, from, to, |_, _| {})
            .await
            .map_err(|e| e.to_string())?;
        app.state::<Arc<SegmentCache>>().clear();
        spawn_reverse_download(cache_root.clone(), &source, &target);
    }

    let cache = app.state::<Arc<SegmentCache>>().inner().clone();
    let one = vec![trimmed.clone()];
    if let Some(hit) = cache
        .lookup(&source, &target, &one)
        .into_iter()
        .next()
        .flatten()
    {
        return Ok(PhraseTranslation {
            source,
            target,
            text: hit,
            same_language: false,
        });
    }

    let dirs: Vec<(String, String, std::path::PathBuf)> = legs
        .iter()
        .map(|(f, t)| (f.clone(), t.clone(), models::model_dir(&cache_root, f, t)))
        .collect();
    let input = one.clone();
    let out = tauri::async_runtime::spawn_blocking(move || {
        let engine = TranslationEngine::shared(DEFAULT_WORKERS).map_err(|e| e.to_string())?;
        let mut current = input;
        for (from, to, dir) in &dirs {
            engine
                .load_model_lru(from, to, dir)
                .map_err(|e| e.to_string())?;
            current = engine
                .translate(from, to, &current)
                .map_err(|e| e.to_string())?;
        }
        Ok::<Vec<String>, String>(current)
    })
    .await
    .map_err(|e| format!("translation task failed: {e}"))??;

    let result = out.into_iter().next().unwrap_or_default();
    cache.store(&source, &target, &one, std::slice::from_ref(&result));
    Ok(PhraseTranslation {
        source,
        target,
        text: result,
        same_language: false,
    })
}

/// Cache hits, misses and size, for the settings page.
#[tauri::command]
pub fn translation_cache_stats(app: AppHandle) -> (u64, u64, usize) {
    app.state::<Arc<SegmentCache>>().stats()
}

#[tauri::command]
pub fn clear_translation_cache(app: AppHandle) {
    app.state::<Arc<SegmentCache>>().clear();
}

/// Puts a translated page back to its original text.
#[tauri::command]
pub fn revert_translation(app: AppHandle, id: String) -> Result<(), String> {
    // Retires the incremental pass too. Left running, it went on translating
    // whatever the page added next — a page shown "in the original" slowly
    // turning back into a translation as the reader scrolled.
    app.state::<TranslationState>().begin(&id);
    let webview = app
        .get_webview(&tab_webview_label(&id))
        .ok_or_else(|| format!("tab {id} has no webview"))?;
    webview
        .eval(pipeline::REVERT_SCRIPT)
        .map_err(|e| format!("failed to revert: {e}"))
}

/// Runs the collector in the page and parses what it reports.
///
/// `eval` has no return value, so this goes through `eval_with_callback` and a
/// oneshot channel — the same round trip `reader_mode` and the adblock generic
/// pass already use.
async fn collect_blocks(app: &AppHandle, id: &str) -> Result<Vec<Block>, String> {
    let raw = eval_for_string(app, id, pipeline::COLLECT_SCRIPT).await?;
    serde_json::from_str(&raw).map_err(|e| format!("could not parse page text: {e}"))
}

/// Evaluates `script` in the tab and returns the string it produced.
///
/// `eval` has no return value, so this goes through `eval_with_callback` and a
/// oneshot channel — the same round trip `reader_mode` already uses.
async fn eval_for_string(app: &AppHandle, id: &str, script: &str) -> Result<String, String> {
    let webview = app
        .get_webview(&tab_webview_label(id))
        .ok_or_else(|| format!("tab {id} has no webview"))?;

    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx = std::sync::Mutex::new(Some(tx));
    webview
        .eval_with_callback(script, move |result: String| {
            if let Ok(mut guard) = tx.lock() {
                if let Some(tx) = guard.take() {
                    let _ = tx.send(result);
                }
            }
        })
        .map_err(|e| format!("failed to read the page: {e}"))?;

    let raw = tokio::time::timeout(std::time::Duration::from_secs(15), rx)
        .await
        .map_err(|_| "the page did not respond in time".to_string())?
        .map_err(|_| "the page closed while being read".to_string())?;

    serde_json::from_str(&raw).map_err(|e| format!("unexpected reply from the page: {e}"))
}

/// Every direction Mozilla publishes, marked with whether it is on disk.
///
/// Falls back to the downloaded set when the catalogue cannot be fetched: a
/// picker that shows nothing offline would be worse than one that shows only
/// what already works offline.
#[tauri::command]
pub async fn list_translation_models(app: AppHandle) -> Result<Vec<models::ModelEntry>, String> {
    let cache_root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no local data dir: {e}"))?;

    match models::list_available(&cache_root).await {
        Ok(list) => Ok(list),
        Err(e) => {
            log::warn!("translation catalogue unavailable, listing local models only: {e}");
            Ok(models::list_downloaded(&cache_root))
        }
    }
}

/// Deletes a downloaded direction. Returns whether anything was removed.
#[tauri::command]
pub fn remove_translation_model(
    app: AppHandle,
    source: String,
    target: String,
) -> Result<bool, String> {
    let cache_root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no local data dir: {e}"))?;
    // Both directions, as they were downloaded (see `spawn_reverse_download`).
    let forward = models::remove(&cache_root, &source, &target).map_err(|e| e.to_string())?;
    let reverse = models::remove(&cache_root, &target, &source).unwrap_or(false);
    Ok(forward || reverse)
}

/// Fetches the opposite direction of a pair that was just downloaded, in the
/// background.
///
/// Each model translates one way only — that is how Mozilla trains and ships
/// them, so Russian → English and English → Russian really are two files. But
/// nobody thinks of them as two downloads: having fetched one, a reader
/// expects the language to be "installed", and being sent back to download
/// again for the reverse direction looked like the same thing asked for twice.
/// Quiet on failure: the forward direction the reader asked for already works,
/// and the reverse will simply be fetched on first use instead.
fn spawn_reverse_download(cache_root: std::path::PathBuf, source: &str, target: &str) {
    let (source, target) = (target.to_string(), source.to_string());
    tauri::async_runtime::spawn(async move {
        let Some(route) = models::route(&source, &target).await else {
            return;
        };
        for (from, to) in models::legs(&source, &target, &route) {
            if models::is_downloaded(&cache_root, &from, &to) {
                continue;
            }
            if let Err(e) = models::download(&cache_root, &from, &to, |_, _| {}).await {
                log::info!("background download of {from}->{to} failed: {e}");
                return;
            }
        }
    });
}

/// Translates the page automatically when its language is on the auto list.
///
/// Called after a page finishes loading. Does nothing at all when the list is
/// empty, which is the default — no detection, no work, no surprise.
pub fn maybe_auto_translate(app: &AppHandle, id: &str) {
    let (auto, target, never) = {
        let state = app.state::<SettingsState>();
        let settings = state.settings.lock();
        (
            settings.translation_auto_languages.clone(),
            settings.translation_target_lang.clone(),
            settings.translation_never_sites.clone(),
        )
    };
    if auto.is_empty() {
        return;
    }

    let app = app.clone();
    let id = id.to_string();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;

        // Web pages only. The browser's own pages load through the same
        // path, so with Russian on the auto list the New Tab page itself was
        // being "translated" — its shortcut names and tagline turned into
        // English. Read from the tab as it is now, after the delay above.
        let page = app.get_webview(&tab_webview_label(&id)).and_then(|w| w.url().ok());
        let on_web_page = page
            .as_ref()
            .is_some_and(|u| crate::url_policy::is_web_content(u.as_str()));
        if !on_web_page {
            return;
        }
        // "Never translate this site", from the translate menu.
        let host = page.as_ref().and_then(|u| u.host_str()).unwrap_or_default();
        if crate::url_policy::host_matches_list(&never, host) {
            return;
        }

        let Ok(plan) = plan_translation(app.clone(), id.clone()).await else {
            return;
        };
        let Some(source) = plan.source else { return };
        if plan.same_language || !plan.supported || !auto.contains(&source) {
            return;
        }
        if !plan.downloaded {
            log::debug!("auto-translate skipped for {source}: model not downloaded");
            return;
        }
        let _ = translate_page(app, id, source, target).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A page may start a few model downloads in a while, not an unbounded
    /// number: this is the only thing standing between a hostile site and a
    /// disk full of language models.
    #[test]
    fn a_page_gets_only_a_few_model_downloads_in_a_while() {
        PAGE_DOWNLOAD_TIMES.lock().clear();
        for _ in 0..PAGE_DOWNLOADS {
            assert!(page_download_slot());
        }
        assert!(!page_download_slot());
        PAGE_DOWNLOAD_TIMES.lock().clear();
    }
}
