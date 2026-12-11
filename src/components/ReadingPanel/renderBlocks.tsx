import { createElement, ReactNode } from "react";
import { ReadingBlock } from "../../lib/ipcApi";
import styles from "./ReadingPanel.module.css";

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
