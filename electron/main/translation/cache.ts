const MAX_ENTRIES = 20_000;
const EVICT_BATCH = MAX_ENTRIES / 5;
const MAX_CHARS = 48 * 1024 * 1024;

interface Entry {
  translation: string;
  usedAt: number;
}

export class SegmentCache {
  private readonly entries = new Map<string, Entry>();
  private clock = 0;
  private hits = 0;
  private misses = 0;
  private chars = 0;

  private key(source: string, target: string, text: string): string {
    return `${source}\0${target}\0${text}`;
  }

  lookup(source: string, target: string, segments: string[]): (string | null)[] {
    return segments.map((text) => {
      const entry = this.entries.get(this.key(source, target, text));
      if (!entry) {
        this.misses++;
        return null;
      }
      entry.usedAt = ++this.clock;
      this.hits++;
      return entry.translation;
    });
  }

  store(source: string, target: string, sources: string[], translations: string[]): void {
    if (sources.length !== translations.length) return;
    sources.forEach((text, i) => {
      const translation = translations[i];
      if (translation === "") return;
      const key = this.key(source, target, text);
      const old = this.entries.get(key);
      if (old) this.chars -= old.translation.length + key.length;
      this.entries.set(key, { translation, usedAt: ++this.clock });
      this.chars += translation.length + key.length;
    });
    if (this.entries.size > MAX_ENTRIES || this.chars > MAX_CHARS) this.evict();
  }

  private evict(): void {
    const oldest = [...this.entries].sort((a, b) => a[1].usedAt - b[1].usedAt);
    let dropped = 0;
    for (const [key, entry] of oldest) {
      if (dropped >= EVICT_BATCH && this.chars <= MAX_CHARS) break;
      this.entries.delete(key);
      this.chars -= entry.translation.length + key.length;
      dropped++;
    }
  }

  stats(): [number, number, number] {
    return [this.hits, this.misses, this.entries.size];
  }

  clear(): void {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
    this.chars = 0;
  }
}
