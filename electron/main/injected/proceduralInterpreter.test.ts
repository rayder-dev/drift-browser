// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const source = fs.readFileSync(path.join(__dirname, "proceduralInterpreter.inject.js"), "utf8");

let queue: FrameRequestCallback[] = [];
(globalThis as unknown as Record<string, unknown>).requestAnimationFrame = (fn: FrameRequestCallback) => queue.push(fn);

const started: MutationObserver[] = [];
const RealObserver = globalThis.MutationObserver;
globalThis.MutationObserver = class extends RealObserver {
  constructor(callback: MutationCallback) {
    super(callback);
    started.push(this);
  }
};
afterAll(() => {
  for (const o of started) o.disconnect();
  globalThis.MutationObserver = RealObserver;
});

async function frame(): Promise<number> {
  await new Promise((r) => setTimeout(r, 0));
  const due = queue.splice(0);
  for (const fn of due) fn(0);
  return due.length;
}

function run(html: string, filters: unknown[]): void {
  document.body.innerHTML = html;
  (window as unknown as Record<string, unknown>).__driftProceduralRan = undefined;
  queue = [];
  new Function("filters", `${source}\n__driftProcedural(filters);`)(filters);
}

describe("procedural cosmetic filters", () => {
  it("hides what a text rule matches and leaves the rest", () => {
    run(`<div class="card">Sponsored post</div><div class="card">News</div>`, [
      { selector: [{ type: "css-selector", arg: ".card" }, { type: "has-text", arg: "Sponsored" }] },
    ]);
    const [ad, news] = Array.from(document.querySelectorAll<HTMLElement>(".card"));
    expect(ad.style.display).toBe("none");
    expect(news.style.display).toBe("");
  });

  it("a remove-class rule comes to rest once the class is gone", async () => {
    run(`<div id="box" class="locked wide"></div>`, [
      { selector: [{ type: "css-selector", arg: "#box" }], action: { type: "remove-class", arg: "locked" } },
    ]);
    expect(document.getElementById("box")?.className).toBe("wide");
    document.body.appendChild(document.createElement("p"));
    expect(await frame()).toBeGreaterThan(0);
    expect(await frame()).toBe(0);
    expect(await frame()).toBe(0);
  });
});
