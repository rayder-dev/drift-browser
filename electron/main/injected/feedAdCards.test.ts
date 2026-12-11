// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = fs.readFileSync(path.join(__dirname, "feedAdCards.inject.js"), "utf8");

const TEXT = "A headline long enough to be an item of a feed, and some words under it that say what it is about.";
const news = (n: number) => `<article class="post"><h2><a href="/n/${n}">${TEXT} ${n}</a></h2><a href="/c/${n}">comments</a></article>`;

function run(html: string, sizeOf: (el: Element) => { w: number; h: number } = () => ({ w: 300, h: 400 })) {
  document.body.innerHTML = html;
  (window as unknown as Record<string, unknown>).__driftFeedAds = undefined;
  (window as unknown as Record<string, unknown>).__driftAdblockOff = undefined;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const { w, h } = sizeOf(this);
    return { width: w, height: h, top: 0, left: 0, right: w, bottom: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  new Function(source)();
  vi.advanceTimersByTime(10_000);
  return Array.from(document.querySelectorAll("[data-drift-feed-ad]")) as HTMLElement[];
}

describe("ad cards among the items of a feed", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("hides a card that holds only a picture, or a frame, among text items", () => {
    const html = `<main>${news(1)}${news(2)}<article class="post"><a href="/x"><img src="/a.jpg"></a></article>${news(3)}${news(4)}<article class="post"><iframe src="/slot.html"></iframe></article>${news(5)}${news(6)}${news(7)}${news(8)}${news(9)}${news(10)}</main>`;
    const hidden = run(html);
    expect(hidden).toHaveLength(2);
    expect(hidden.every((el) => el.style.display === "none")).toBe(true);
    expect(document.querySelectorAll("article.post:not([data-drift-feed-ad])")).toHaveLength(10);
  });

  it("leaves a gallery alone, where every card is a picture", () => {
    const cards = Array.from({ length: 10 }, (_, i) => `<div class="tile"><img src="/p${i}.jpg"></div>`).join("");
    expect(run(`<section>${cards}</section>`)).toHaveLength(0);
  });

  it("leaves an icon in a row of links, and anything small", () => {
    const links = Array.from({ length: 7 }, (_, i) => `<li><a href="/p${i}">A menu entry number ${i} with its words in it for a while</a></li>`).join("");
    const html = `<ul>${links}<li><a href="/cart"><svg></svg></a></li></ul>`;
    expect(run(html, (el) => (el.tagName === "LI" && el.querySelector("svg") ? { w: 24, h: 24 } : { w: 300, h: 40 }))).toHaveLength(0);
  });

  it("leaves a video that is a post of its own", () => {
    const html = `<main>${news(1)}${news(2)}${news(3)}${news(4)}<article class="post"><iframe src="https://www.youtube.com/embed/x"></iframe></article>${news(5)}${news(6)}${news(7)}${news(8)}</main>`;
    expect(run(html)).toHaveLength(0);
  });

  it("does nothing when many cards are picture-only: that is not an ad here", () => {
    const html = `<main>${news(1)}${news(2)}${news(3)}${news(4)}${news(5)}${news(6)}${news(7)}${news(8)}<div><img src="/1.jpg"></div></main>`.replace(/<div><img/, '<article class="post"><img').replace('.jpg"></div>', '.jpg"></article>');
    expect(run(html)).toHaveLength(1);
    const many = `<main>${news(1)}${news(2)}${news(3)}${news(4)}${news(5)}${news(6)}${news(7)}<article class="post"><img src="/1.jpg"></article><article class="post"><img src="/2.jpg"></article><article class="post"><img src="/3.jpg"></article></main>`;
    expect(run(many)).toHaveLength(0);
  });

  it("stands down on a site the person allowed ads on, and on a short list", () => {
    document.body.innerHTML = `<main>${news(1)}${news(2)}<article class="post"><img src="/a.jpg"></article></main>`;
    expect(run(`<main>${news(1)}${news(2)}<article class="post"><img src="/a.jpg"></article></main>`)).toHaveLength(0);
    document.body.innerHTML = `<main>${Array.from({ length: 7 }, (_, i) => news(i)).join("")}<article class="post"><img src="/a.jpg"></article></main>`;
    (window as unknown as Record<string, unknown>).__driftFeedAds = undefined;
    (window as unknown as Record<string, unknown>).__driftAdblockOff = 1;
    new Function(source)();
    vi.advanceTimersByTime(10_000);
    expect(document.querySelectorAll("[data-drift-feed-ad]")).toHaveLength(0);
  });
});

describe("a picture post is not an ad", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const post = (n: number, body: string) =>
    `<article class="story" data-story-id="${n}" data-rating="1"><div class="story__left"><span class="story__pin"></span></div><div class="story__main"><h2 class="story__title"><a class="story__title-link" href="/s/${n}">${body}</a></h2><div class="story__content"><div class="story__content-inner">${n % 5 === 0 ? '<img src="/p.jpg">' : "Some text of the post that is long enough to count as words"}</div></div></div></article>`;

  it("leaves a post made only of a picture, built like the posts around it", () => {
    const posts = Array.from({ length: 10 }, (_, i) => post(i + 1, i % 5 === 4 ? "Hi" : "A title that says what the post is about in a line")).join("");
    document.body.innerHTML = `<main>${posts}</main>`;
    (window as unknown as Record<string, unknown>).__driftFeedAds = undefined;
    (window as unknown as Record<string, unknown>).__driftAdblockOff = undefined;
    Element.prototype.getBoundingClientRect = () => ({ width: 300, height: 400, top: 0, left: 0, right: 300, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    new Function(source)();
    vi.advanceTimersByTime(10_000);
    expect(document.querySelectorAll("[data-drift-feed-ad]")).toHaveLength(0);
  });

  it("still hides a card of another make among them", () => {
    const posts = Array.from({ length: 9 }, (_, i) => post(i + 1, "A title that says what the post is about in a line")).join("");
    document.body.innerHTML = `<main>${posts}<article class="story"><div class="slot-x1"><a class="slot-link" href="/ad"><img src="/ad.jpg"></a></div></article></main>`;
    (window as unknown as Record<string, unknown>).__driftFeedAds = undefined;
    (window as unknown as Record<string, unknown>).__driftAdblockOff = undefined;
    Element.prototype.getBoundingClientRect = () => ({ width: 300, height: 400, top: 0, left: 0, right: 300, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    new Function(source)();
    vi.advanceTimersByTime(10_000);
    const hidden = Array.from(document.querySelectorAll("[data-drift-feed-ad]"));
    expect(hidden).toHaveLength(1);
    expect(hidden[0].querySelector(".slot-x1")).not.toBeNull();
  });
});

describe("the blocks of one article are not a feed", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("leaves a picture between the paragraphs of a post", () => {
    const text = (n: number) => `<div class="block block_t"><p>A paragraph of the post number ${n}, long enough to be a few words of it.</p></div>`;
    document.body.innerHTML = `<article>${text(1)}${text(2)}<div class="block block_i"><img src="/p.jpg"></div>${text(3)}${text(4)}${text(5)}${text(6)}${text(7)}</article>`;
    (window as unknown as Record<string, unknown>).__driftFeedAds = undefined;
    (window as unknown as Record<string, unknown>).__driftAdblockOff = undefined;
    Element.prototype.getBoundingClientRect = () => ({ width: 300, height: 400, top: 0, left: 0, right: 300, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    new Function(source)();
    vi.advanceTimersByTime(10_000);
    expect(document.querySelectorAll("[data-drift-feed-ad]")).toHaveLength(0);
  });
});
