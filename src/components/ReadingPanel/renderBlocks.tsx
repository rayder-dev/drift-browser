import { createElement, ReactNode } from "react";
import { ReadingBlock } from "../../lib/tauriApi";
import styles from "./ReadingPanel.module.css";

/** Groups consecutive `listItem` blocks into one <ul> each, same as how a
 * page's own <li> siblings render — the extraction script (reader_mode.rs)
 * emits them flat since it has no notion of "this run of blocks was one
 * list" beyond adjacency.
 *
 * Its own module rather than a second export from `ReadingPanel.tsx`, for two
 * reasons: SavedArticlesPage renders a saved snapshot's `blocks` with it and
 * has no use for the panel around it, and a file exporting both a component
 * and a plain function cannot be hot-reloaded on its own while developing.
 * The styles stay with the panel — this is what the panel's markup looks
 * like, wherever it is drawn. */
export function renderBlocks(blocks: ReadingBlock[]) {
  const nodes: ReactNode[] = [];
  let listBuffer: string[] = [];

  function flushList(key: string) {
    if (listBuffer.length === 0) return;
    nodes.push(
      <ul className={styles.list} key={key}>
        {listBuffer.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ul>,
    );
    listBuffer = [];
  }

  blocks.forEach((block, i) => {
    if (block.type === "listItem") {
      listBuffer.push(block.text);
      return;
    }
    flushList(`list-${i}`);
    switch (block.type) {
      case "heading": {
        const tag = `h${Math.min(Math.max(block.level, 1), 4) + 1}`;
        nodes.push(createElement(tag, { className: styles.heading, key: i }, block.text));
        break;
      }
      case "paragraph":
        nodes.push(
          <p className={styles.paragraph} key={i}>
            {block.text}
          </p>,
        );
        break;
      case "quote":
        nodes.push(
          <blockquote className={styles.quote} key={i}>
            {block.text}
          </blockquote>,
        );
        break;
      case "image":
        // The address is the page's. Only a web or inline image is drawn, and
        // without a `Referer`: this document is the browser's own, and its
        // address is not something a site being read should be told.
        if (!/^(https?:\/\/|data:image\/)/i.test(block.src)) break;
        nodes.push(
          <img
            className={styles.image}
            key={i}
            src={block.src}
            alt={block.alt}
            loading="lazy"
            referrerPolicy="no-referrer"
          />,
        );
        break;
    }
  });
  flushList("list-end");

  return nodes;
}
