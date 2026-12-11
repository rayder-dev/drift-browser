import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";

export const MAX_RESIDENT_PAIRS = 4;

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export function evictVictim(recency: ReadonlyMap<string, number>, justLoaded: string): string | null {
  if (recency.size <= MAX_RESIDENT_PAIRS) return null;
  let victim: string | null = null;
  let oldest = Infinity;
  for (const [pair, seen] of recency) {
    if (pair !== justLoaded && seen < oldest) {
      oldest = seen;
      victim = pair;
    }
  }
  return victim;
}

const toArrayBuffer = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

const CALL_TIMEOUT_MS = 180_000;

export class TranslationEngine {
  private readonly pairNames = new Map<string, { from: string; to: string }>();
  private worker: Worker | null = null;
  private starting: Promise<Worker> | null = null;
  private serial = 0;
  private readonly waiting = new Map<number, Waiting>();
  private readonly recency = new Map<string, number>();
  private tick = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly workerFile: string) {}

  private disposed = false;

  private async start(): Promise<Worker> {
    if (this.disposed) throw new Error("translation engine is shut down");
    if (this.worker) return this.worker;
    this.starting ??= (async () => {
      const worker = new Worker(this.workerFile);
      worker.on("message", ({ id, result, error }: { id: number; result?: unknown; error?: { message?: string } }) => {
        const w = this.waiting.get(id);
        this.waiting.delete(id);
        if (!w) return;
        if (error) w.reject(new Error(error.message ?? "translation engine failed"));
        else w.resolve(result);
      });
      const gone = (reason: string) => {
        if (this.worker !== null && this.worker !== worker) return;
        if (this.worker === worker) this.worker = null;
        this.starting = null;
        this.recency.clear();
        this.pairNames.clear();
        for (const w of this.waiting.values()) w.reject(new Error(reason));
        this.waiting.clear();
      };
      worker.on("error", (e) => gone(`translation engine stopped: ${e.message}`));
      worker.on("exit", () => gone("translation engine stopped"));
      this.worker = worker;
      await this.call("initialize", { cacheSize: 0 });
      return worker;
    })();
    try {
      return await this.starting;
    } catch (e) {
      this.abandonWorker();
      throw e;
    }
  }

  private abandonWorker(): void {
    const failed = this.worker;
    this.starting = null;
    this.worker = null;
    void failed?.terminate();
  }

  private call(name: string, ...args: unknown[]): Promise<unknown> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error("translation engine is not running"));
    return new Promise((resolve, reject) => {
      const id = ++this.serial;
      const timer = setTimeout(() => {
        if (!this.waiting.delete(id)) return;
        reject(new Error("translation engine did not answer"));
        this.abandonWorker();
        this.recency.clear();
        this.pairNames.clear();
      }, CALL_TIMEOUT_MS);
      timer.unref();
      this.waiting.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      worker.postMessage({ id, name, args });
    });
  }

  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private static readModel(dir: string): { model: ArrayBuffer; shortlist: ArrayBuffer | undefined; vocab: ArrayBuffer } {
    const names = fs.readdirSync(dir);
    const find = (start: string, end: string) => names.find((n) => n.startsWith(start) && n.endsWith(end));
    const model = find("model.", ".bin");
    const vocab = find("vocab.", ".spm");
    const lex = find("lex.", ".bin");
    if (!model) throw new Error(`no model.*.bin in ${dir}`);
    if (!vocab) throw new Error(`no vocab.*.spm in ${dir}`);
    const read = (n: string) => toArrayBuffer(fs.readFileSync(path.join(dir, n)));
    return { model: read(model), shortlist: lex ? read(lex) : undefined, vocab: read(vocab) };
  }

  loadModel(source: string, target: string, dir: string): Promise<void> {
    return this.exclusive(async () => {
      await this.start();
      const pair = `${source}-${target}`;
      if (!this.recency.has(pair)) {
        const { model, shortlist, vocab } = TranslationEngine.readModel(dir);
        await this.call(
          "loadTranslationModel",
          { from: source, to: target },
          { model, shortlist, vocabs: [vocab, vocab], config: { "beam-size": "1", "gemm-precision": "int8shiftAlphaAll" } },
        );
      }
      this.recency.set(pair, ++this.tick);
      this.pairNames.set(pair, { from: source, to: target });
      const victim = evictVictim(this.recency, pair);
      if (victim) {
        const names = this.pairNames.get(victim);
        if (names) await this.call("freeTranslationModel", names);
        this.recency.delete(victim);
        this.pairNames.delete(victim);
      }
    });
  }

  translate(source: string, target: string, segments: string[], html: boolean): Promise<string[]> {
    if (segments.length === 0) return Promise.resolve([]);
    return this.exclusive(async () => {
      await this.start();
      const result = (await this.call("translate", {
        models: [{ from: source, to: target }],
        texts: segments.map((text) => ({ text: text.replaceAll("\0", " "), html })),
      })) as { target: { text: string } }[];
      if (result.length !== segments.length) throw new Error(`engine returned ${result.length} results for ${segments.length} segments`);
      this.recency.set(`${source}-${target}`, ++this.tick);
      return result.map((r) => r.target.text);
    });
  }

  isLoaded(source: string, target: string): boolean {
    return this.recency.has(`${source}-${target}`);
  }

  dispose(): void {
    this.disposed = true;
    const worker = this.worker;
    this.worker = null;
    this.starting = null;
    this.recency.clear();
    this.pairNames.clear();
    void worker?.terminate();
  }
}
