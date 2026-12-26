import type { Memo } from "./models/memo.js";
import { normalizeTags } from "./parsers/tagParser.js";

export interface RandomMemoFilters {
  tags?: string[];
  excludeTags?: string[];
}

export interface RandomMemoSelection {
  memo: Memo | null;
  filters: { tags: string[]; excludeTags: string[] };
  candidateCount: number;
}

export type RandomSource = () => number;

export function selectRandomMemo(
  items: readonly Memo[],
  filters: RandomMemoFilters = {},
  rng: RandomSource = Math.random,
): RandomMemoSelection {
  const normalizedFilters = {
    tags: normalizeTags(filters.tags),
    excludeTags: normalizeTags(filters.excludeTags),
  };
  const candidates = items.filter((memo) => matchesTags(memo, normalizedFilters));
  if (candidates.length === 0) {
    return { memo: null, filters: normalizedFilters, candidateCount: 0 };
  }
  const index = clampRandomIndex(rng(), candidates.length);
  return { memo: candidates[index] ?? null, filters: normalizedFilters, candidateCount: candidates.length };
}

export function matchesTags(
  memo: Memo,
  filters: { tags: string[]; excludeTags: string[] },
  mode: "any" | "all" = "any",
): boolean {
  const matches = (tag: string) => memo.tags.some((value) => value === tag || value.startsWith(tag + "/"));
  if (filters.excludeTags.some(matches)) return false;
  return !filters.tags.length || (mode === "all" ? filters.tags.every(matches) : filters.tags.some(matches));
}

function clampRandomIndex(value: number, length: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(length - 1, Math.floor(value * length)));
}
