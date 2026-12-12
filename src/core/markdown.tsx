import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownView } from "../ui/MarkdownView";

export function splitMarkdownBlocks(text: string): string[] {
  const blocks: string[] = [];
  let start = 0;
  let fence: string | undefined;
  const fencesOrBlankLines = /^ {0,3}(`{3,}|~{3,})([^\n]*)|\n\s*\n/gm;

  for (const match of text.matchAll(fencesOrBlankLines)) {
    const [matched, marker, rest] = match;
    if (marker) {
      if (fence) {
        if (marker[0] === fence[0] && marker.length >= fence.length && !rest.trim()) {
          fence = undefined;
        }
      } else if (marker[0] === "~" || !rest.includes("`")) {
        fence = marker;
      }
    } else if (!fence) {
      blocks.push(text.slice(start, match.index));
      start = match.index + matched.length;
    }
  }

  blocks.push(text.slice(start));
  return blocks;
}

// Derived only from our safe React renderer. User HTML is skipped before this step.
// The DOM text and these code-point offsets share the same renderer version.
export function markdownText(text: string) {
  const html = renderToStaticMarkup(<MarkdownView text={text} />);
  return html
    .replace(/<[^>]*>/g, "")
    .replace(
      /&(amp|lt|gt|quot|#x27|#\d+|#x[\da-f]+);/gi,
      (_, entity: string) => {
        const named: Record<string, string> = {
          amp: "&",
          lt: "<",
          gt: ">",
          quot: '"',
          "#x27": "'",
        };
        return (
          named[entity] ??
          String.fromCodePoint(
            entity.startsWith("#x")
              ? parseInt(entity.slice(2), 16)
              : parseInt(entity.slice(1), 10),
          )
        );
      },
    );
}
