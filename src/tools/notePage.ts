import { Buffer } from "node:buffer";
import type { Memo } from "../models/memo.js";
import { toPublicMemo } from "./common.js";

export const projections = ["auto", "metadata", "preview", "full"] as const;
type Projection = (typeof projections)[number];
const PAGE_BYTES = 32 * 1024;
const PREVIEW_LENGTH = 160;

function metadata({ slug, tags, url, createdAt, updatedAt }: Memo) {
  return { slug, tags, url, createdAt, updatedAt };
}

function excerpt(content: string, query?: string) {
  // A tag-only match has no text anchor. Keep the opening in that case.
  if (content.length <= PREVIEW_LENGTH * 2 && Array.from(content).length <= PREVIEW_LENGTH) return content;
  let start = 0;
  if (query) {
    const lower = content.toLowerCase();
    let hit = lower.indexOf(query);
    // Some Unicode case mappings expand, so the index may be in a longer string.
    if (hit > 0 && lower.length !== content.length) {
      let original = 0;
      let folded = 0;
      for (const char of content) {
        folded += char.toLowerCase().length;
        if (folded > hit) break;
        original += char.length;
      }
      hit = original;
    }
    if (hit > 0) {
      const context = Math.max(0, Math.floor((PREVIEW_LENGTH - query.length) / 2));
      start = Math.max(0, hit - context);
      if (/[\uDC00-\uDFFF]/.test(content[start])) start--;
    }
  }
  // Bound the temporary array even for very large notes.
  return Array.from(content.slice(start, start + PREVIEW_LENGTH * 2)).slice(0, PREVIEW_LENGTH).join("");
}

function project(memo: Memo, mode: Exclude<Projection, "auto">, query?: string) {
  if (mode === "full") return toPublicMemo(memo);
  if (mode === "metadata") return metadata(memo);
  const preview = excerpt(memo.content, query);
  return {
    ...metadata(memo),
    preview,
    truncated: preview.length < memo.content.length,
    ...(memo.files?.length ? { fileCount: memo.files.length } : {}),
  };
}

export function notePage(rows: Memo[], requested: Projection, query?: string) {
  const projection = requested === "auto" ? "full" : requested;
  const items: ReturnType<typeof project>[] = [];
  let bytes = 2; // JSON array delimiters
  for (const row of rows) {
    const item = project(row, projection, query);
    bytes += Buffer.byteLength(JSON.stringify(item)) + Number(items.length > 0);
    if (bytes > PAGE_BYTES) {
      if (requested === "auto") return notePage(rows, "preview", query);
      // Never split an individual record or issue a cursor that makes no progress.
      if (items.length) break;
    }
    items.push(item);
  }
  return { projection, items };
}
