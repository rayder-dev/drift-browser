import { app } from "electron";
import path from "node:path";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { INJECTED } from "../injected";
import { noArgs, record, str } from "../ipc/validate";
import { hostMatchesList, isWebContent } from "../lib/urlPolicy";
import type { SettingsStore } from "../settings/settings";
import { SegmentCache } from "../translation/cache";
import { detectPage, detectPhrase } from "../translation/detect";
import { TranslationEngine } from "../translation/engine";
import * as models from "../translation/models";
import { COLLECT_SCRIPT, PENDING_SCRIPT, REVERT_SCRIPT, SAMPLE_SCRIPT, WATCH_SCRIPT, applyScript, type Block } from "../translation/pipeline";
import { reportedPalette } from "./appearance";

const UI = ["chrome", "overlay", "internal"] as const;
const SEGMENT_BATCH = 32;
const INCREMENTAL_WINDOW_MS = 10 * 60 * 1000;
const INCREMENTAL_POLL_MS = 1200;
const PAGE_READ_TIMEOUT_MS = 15_000;
const PAGE_DOWNLOADS = 3;
const PAGE_DOWNLOAD_WINDOW_MS = 10 * 60 * 1000;

export interface TranslationPlan {
  source: string | null;
  target: string;
  sameLanguage: boolean;
  supported: boolean;
  pivot: boolean;
  downloaded: boolean;
}

export interface PhraseTranslation {
  source: string;
  target: string;
  text: string;
  sameLanguage: boolean;
}

type DownloadPolicy = { kind: "always" } | { kind: "fromPage"; foreground: boolean };

export function modelsRoot(dataRoot: string): string {
  return path.join(dataRoot, "translation-models");
}

export function registerTranslationCommands(engine: BrowserEngine, settings: SettingsStore, root: string, workerFile: string): void {
  const tr = new TranslationEngine(workerFile);
  app.on("before-quit", () => tr.dispose());
  const cache = new SegmentCache();
  const generation = new Map<string, number>();
  const russian = () => settings.resolvedUiLanguage() === "ru";
  const say = (ru: string, en: string) => (russian() ? ru : en);

  const begin = (id: string): number => {
    const next = (generation.get(id) ?? 0) + 1;
    generation.set(id, next);
    return next;
  };
  const isCurrent = (id: string, gen: number) => generation.get(id) === gen;
  engine.tabs.on("closed", (id) => generation.delete(id));
  engine.tabs.on("navigated", (tab, _w, { inPage }) => {
    if (!inPage) begin(tab.id);
  });

  const toWindow = (tabId: string, event: string, payload: unknown) => {
    const windowId = engine.tabs.windowIdOf(tabId);
    if (windowId) engine.windows.get(windowId)?.send(event, payload);
  };
  const progress = (tabId: string, stage: string, percent: number | null = null, message: string | null = null) =>
    toWindow(tabId, "translation-progress", { tabId, stage, percent, message });

  const evalIn = async (id: string, script: string): Promise<unknown> => {
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed()) throw new Error(`tab ${id} has no webview`);
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        wc.executeJavaScript(script),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("the page did not respond in time")), PAGE_READ_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const run = (id: string, script: string): void => {
    const wc = engine.tabs.webContentsOf(id);
    if (wc && !wc.isDestroyed()) void wc.executeJavaScript(script).catch(() => undefined);
  };

  const collectBlocks = async (id: string): Promise<Block[]> => {
    const raw = await evalIn(id, COLLECT_SCRIPT);
    try {
      const parsed: unknown = JSON.parse(String(raw));
      if (!Array.isArray(parsed)) return [];
      const blocks: Block[] = [];
      let characters = 0;
      for (const item of parsed) {
        const block = item as Partial<Block> | null;
        if (!block || typeof block.id !== "number" || typeof block.html !== "string") continue;
        characters += block.html.length;
        if (blocks.length >= 5000 || characters > 2_000_000) break;
        blocks.push(block as Block);
      }
      return blocks;
    } catch (e) {
      throw new Error(`could not parse page text: ${(e as Error).message}`);
    }
  };

  const applyBatch = (id: string, payload: { id: number; html: string }[]): void => {
    if (payload.length === 0) return;
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed()) throw new Error(`tab ${id} has no webview`);
    void wc.executeJavaScript(applyScript(JSON.stringify(payload))).catch(() => undefined);
  };

  const translateThrough = async (dirs: [string, string, string][], segments: string[], html: boolean): Promise<string[]> => {
    let current = segments;
    for (const [from, to, dir] of dirs) {
      await tr.loadModel(from, to, dir);
      current = await tr.translate(from, to, current, html);
    }
    return current;
  };
  const dirsOf = (legs: [string, string][]): [string, string, string][] => legs.map(([f, t]) => [f, t, models.modelDir(root, f, t)]);

  const fetchReverseInBackground = (source: string, target: string) => {
    void (async () => {
      const r = await models.route(target, source);
      if (!r) return;
      for (const [from, to] of models.legs(target, source, r)) {
        if (models.isDownloaded(root, from, to)) continue;
        try {
          await models.download(root, from, to, () => undefined);
        } catch (e) {
          console.info(`background download of ${from}->${to} failed: ${(e as Error).message}`);
          return;
        }
      }
    })();
  };

  const plan = async (id: string): Promise<TranslationPlan> => {
    const target = settings.get().translationTargetLang;
    const source = detectPage(String(await evalIn(id, SAMPLE_SCRIPT)));
    let supported = false;
    let downloaded = false;
    let pivot = false;
    const sameLanguage = source !== null && source === target;
    if (source !== null && !sameLanguage) {
      const r = await models.route(source, target, root);
      if (r) {
        supported = true;
        pivot = r === "pivot";
        downloaded = models.legs(source, target, r).every(([f, t]) => models.isDownloaded(root, f, t));
      }
    }
    return { source, target, sameLanguage, supported, pivot, downloaded };
  };

  engine.commands.register("plan_translation", { allow: UI, validate: (raw) => ({ id: str(record(raw).id, 64) }), handler: (a) => plan(a.id) });

  const isPrivateTab = (id: string): boolean => engine.tabs.get(id)?.incognito === true;
  const lookup = (id: string, source: string, target: string, texts: string[]): (string | null)[] => (isPrivateTab(id) ? texts.map(() => null) : cache.lookup(source, target, texts));
  const keep = (id: string, source: string, target: string, from: string[], to: string[]): void => {
    if (!isPrivateTab(id)) cache.store(source, target, from, to);
  };

  const translatePageInner = async (id: string, source: string, target: string): Promise<number> => {
    const myGen = begin(id);
    run(id, REVERT_SCRIPT);
    const blocks = await collectBlocks(id);
    if (blocks.length === 0) throw new Error(say("На странице не нашлось текста для перевода", "No text to translate on this page"));

    const r = await models.route(source, target, root);
    if (!r) throw new Error(`no model for ${source}->${target}`);
    const legs = models.legs(source, target, r);

    let downloadedAny = false;
    for (const [from, to] of legs) {
      if (models.isDownloaded(root, from, to)) continue;
      downloadedAny = true;
      await models.download(root, from, to, (done, total) => progress(id, "downloading", total === 0 ? 0 : Math.min(100, Math.floor((done * 100) / total))));
    }
    if (downloadedAny) {
      cache.clear();
      fetchReverseInBackground(source, target);
    }

    progress(id, "translating");
    const texts = blocks.map((b) => b.html);
    const cached = lookup(id, source, target, texts);
    if (!isCurrent(id, myGen)) return 0;

    const total = blocks.length;
    let done = 0;
    let changed = 0;
    const differs = (from: string, to: string) => to !== "" && to.trim() !== from.trim();
    const percent = () => (total === 0 ? 100 : Math.min(100, Math.floor((done * 100) / total)));

    const hits = blocks.flatMap((block, i) => (cached[i] !== null ? [{ id: block.id, html: cached[i] as string }] : []));
    if (hits.length > 0) {
      changed += blocks.filter((block, i) => cached[i] !== null && differs(block.html, cached[i] as string)).length;
      done += hits.length;
      applyBatch(id, hits);
      progress(id, "translating", percent());
    }

    const dirs = dirsOf(legs);
    const pending = blocks.map((block, i) => ({ block, text: texts[i] })).filter((_, i) => cached[i] === null);
    for (let at = 0; at < pending.length; at += SEGMENT_BATCH) {
      if (!isCurrent(id, myGen)) return done;
      const chunk = pending.slice(at, at + SEGMENT_BATCH);
      const sources = chunk.map((p) => p.text);
      let fresh: string[];
      try {
        fresh = await translateThrough(dirs, sources, true);
      } catch (e) {
        progress(id, "error", null, (e as Error).message);
        throw e;
      }
      keep(id, source, target, sources, fresh);
      changed += sources.filter((from, i) => differs(from, fresh[i])).length;
      const payload = chunk.map((p, i) => ({ id: p.block.id, html: fresh[i] }));
      done += payload.length;
      applyBatch(id, payload);
      progress(id, "translating", percent());
    }

    if (!isCurrent(id, myGen)) return done;
    if (changed === 0) {
      run(id, REVERT_SCRIPT);
      throw new Error(
        say(
          `Перевод ничего не изменил – похоже, страница не на языке «${source}». Выберите направление вручную.`,
          `Translation changed nothing – the page does not seem to be in "${source}". Pick the direction by hand.`,
        ),
      );
    }
    if (!engine.tabs.webContentsOf(id)) throw new Error(`tab ${id} has no webview`);
    run(id, WATCH_SCRIPT);
    watchForNewText(id, source, target, myGen);
    toWindow(id, "translation-applied", { tabId: id, source, target });
    progress(id, "done");
    return done;
  };

  const watchForNewText = (id: string, source: string, target: string, gen: number): void => {
    void (async () => {
      const started = Date.now();
      while (Date.now() - started < INCREMENTAL_WINDOW_MS) {
        await new Promise((resolve) => setTimeout(resolve, INCREMENTAL_POLL_MS).unref());
        if (!isCurrent(id, gen)) return;
        if (!engine.tabs.webContentsOf(id)) return;
        try {
          if ((await evalIn(id, PENDING_SCRIPT)) !== true) continue;
          await translateNewBlocks(id, source, target, gen);
        } catch (e) {
          console.debug(`incremental translation stopped for ${id}: ${(e as Error).message}`);
          return;
        }
      }
    })();
  };

  const translateNewBlocks = async (id: string, source: string, target: string, gen: number): Promise<void> => {
    const blocks = await collectBlocks(id);
    if (blocks.length === 0 || !isCurrent(id, gen)) return;
    const r = await models.route(source, target, root);
    if (!r) throw new Error(`no model for ${source}->${target}`);
    const legs = models.legs(source, target, r);
    if (!legs.every(([f, t]) => models.isDownloaded(root, f, t))) throw new Error("models are not available");

    const texts = blocks.map((b) => b.html);
    const cached = lookup(id, source, target, texts);
    const missing = texts.filter((_, i) => cached[i] === null);
    const fresh = missing.length === 0 ? [] : await translateThrough(dirsOf(legs), missing, true);
    keep(id, source, target, missing, fresh);
    if (!isCurrent(id, gen)) return;
    let next = 0;
    applyBatch(id, blocks.map((block, i) => ({ id: block.id, html: cached[i] ?? fresh[next++] ?? "" })));
  };

  engine.commands.register("translate_page", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64), source: str(record(raw).source, 16), target: str(record(raw).target, 16) }),
    handler: async (a) => {
      try {
        return await translatePageInner(a.id, a.source, a.target);
      } catch (e) {
        progress(a.id, "error", null, (e as Error).message);
        throw e;
      }
    },
  });

  engine.commands.register("revert_translation", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: async (a) => {
      begin(a.id);
      if (!engine.tabs.webContentsOf(a.id)) throw new Error(`tab ${a.id} has no webview`);
      await evalIn(a.id, REVERT_SCRIPT);
    },
  });

  const pageDownloads: number[] = [];
  const pageDownloadSlot = (): boolean => {
    const now = Date.now();
    while (pageDownloads.length > 0 && now - pageDownloads[0] > PAGE_DOWNLOAD_WINDOW_MS) pageDownloads.shift();
    if (pageDownloads.length >= PAGE_DOWNLOADS) return false;
    pageDownloads.push(now);
    return true;
  };

  const translatePhrase = async (text: string, targetArg: string | null, hint: string | null, context: string | null, policy: DownloadPolicy, privateTab = false): Promise<PhraseTranslation> => {
    const target = targetArg ?? settings.get().translationTargetLang;
    const trimmed = [...text.trim().slice(0, 20_000)].slice(0, 5000).join("");
    if (trimmed === "") return { source: target, target, text: "", sameLanguage: true };
    const source = detectPhrase(trimmed, hint, context);
    if (!source) throw new Error(say("не удалось определить язык", "couldn't tell which language this is"));
    if (source === target) return { source, target, text: trimmed, sameLanguage: true };

    const r = await models.route(source, target, root);
    if (!r) throw new Error(say(`нет модели для ${source} → ${target}`, `no model for ${source} → ${target}`));
    const legs = models.legs(source, target, r);
    for (const [from, to] of legs) {
      if (models.isDownloaded(root, from, to)) continue;
      if (policy.kind === "fromPage" && (!policy.foreground || !pageDownloadSlot())) {
        throw new Error(
          say(
            "Языковая модель ещё не скачана. Переведите страницу на этом языке или скачайте модель в Настройках → Перевод.",
            "This language's model is not downloaded yet. Translate a page in it once, or download it in Settings → Translation.",
          ),
        );
      }
      await models.download(root, from, to, () => undefined);
      cache.clear();
      fetchReverseInBackground(source, target);
    }
    const hit = privateTab ? null : cache.lookup(source, target, [trimmed])[0];
    if (hit !== null && hit !== undefined) return { source, target, text: hit, sameLanguage: false };
    const out = (await translateThrough(dirsOf(legs), [trimmed], false))[0] ?? "";
    if (!privateTab) cache.store(source, target, [trimmed], [out]);
    return { source, target, text: out, sameLanguage: false };
  };

  engine.commands.register("translate_text", {
    allow: UI,
    validate: (raw) => ({ text: str(record(raw).text, 100_000), target: record(raw).target == null ? null : str(record(raw).target, 16) }),
    handler: async (a) => (await translatePhrase(a.text, a.target, null, null, { kind: "always" })).text,
  });

  engine.scripts.provide("translationSelection", () => INJECTED.translationSelection);
  const selectionAsks = new Map<string, number[]>();
  engine.tabs.on("closed", (id) => selectionAsks.delete(id));
  engine.scripts.handle("request_selection_translation", async (ctx, args) => {
    const now = Date.now();
    const recent = (selectionAsks.get(ctx.tabId) ?? []).filter((t) => now - t < 10_000);
    if (recent.length >= 20) throw new Error("too many translation requests");
    recent.push(now);
    selectionAsks.set(ctx.tabId, recent);
    const windowId = engine.tabs.windowIdOf(ctx.tabId);
    const foreground = windowId !== undefined && engine.tabs.activeOf(windowId) === ctx.tabId;
    const lang = typeof args.lang === "string" && args.lang.length <= 35 ? args.lang : null;
    const context = typeof args.context === "string" ? [...args.context.slice(0, 4000)].slice(0, 1000).join("") : null;
    const out = await translatePhrase(typeof args.text === "string" ? args.text : "", null, lang, context, { kind: "fromPage", foreground }, ctx.incognito);
    return { ...out, ui: russian() ? "ru" : "en", ...(reportedPalette() ? { palette: reportedPalette() } : {}) };
  });

  engine.commands.register("translation_cache_stats", { allow: UI, validate: noArgs, handler: () => cache.stats() });
  engine.commands.register("clear_translation_cache", { allow: UI, validate: noArgs, handler: () => cache.clear() });

  engine.commands.register("list_translation_models", {
    allow: UI,
    validate: noArgs,
    handler: async () => {
      try {
        return await models.listAvailable(root);
      } catch (e) {
        console.warn(`translation catalogue unavailable, listing local models only: ${(e as Error).message}`);
        return models.listDownloaded(root);
      }
    },
  });

  engine.commands.register("remove_translation_model", {
    allow: UI,
    validate: (raw) => ({ source: str(record(raw).source, 16), target: str(record(raw).target, 16) }),
    handler: (a) => {
      const forward = models.remove(root, a.source, a.target);
      const reverse = models.remove(root, a.target, a.source);
      return forward || reverse;
    },
  });

  const maybeAutoTranslate = (id: string): void => {
    const s = settings.get();
    if (s.translationAutoLanguages.length === 0) return;
    void (async () => {
      await new Promise((resolve) => setTimeout(resolve, 1200).unref());
      const url = engine.tabs.get(id)?.url;
      if (!url || !isWebContent(url)) return;
      const host = new URL(url).hostname;
      if (hostMatchesList(s.translationNeverSites, host)) return;
      let p: TranslationPlan;
      try {
        p = await plan(id);
      } catch {
        return;
      }
      if (!p.source || p.sameLanguage || !p.supported || !s.translationAutoLanguages.includes(p.source)) return;
      if (!p.downloaded) return;
      try {
        await translatePageInner(id, p.source, s.translationTargetLang);
      } catch (e) {
        progress(id, "error", null, (e as Error).message);
      }
    })();
  };
  const freshDocument = new Set<string>();
  engine.tabs.on("navigated", (tab, _w, { inPage }) => {
    if (!inPage) freshDocument.add(tab.id);
  });
  engine.tabs.on("closed", (id) => freshDocument.delete(id));
  engine.tabs.on("loading", (id, _w, loading) => {
    if (!loading && freshDocument.delete(id)) maybeAutoTranslate(id);
  });

  void models.warmCatalogue();
}
