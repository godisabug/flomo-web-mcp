import { matchesTags } from "../randomMemo.js";
import { normalizeTags } from "../parsers/tagParser.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { matchingMemos } from "../clients/flomoReadClient.js";
import type { Memo } from "../models/memo.js";
import type { FlomoReadClient } from "../types/flomo.js";
import { FlomoRequestError } from "../utils/errors.js";
import { allSyncedNotesScope, limitSchema, recentNotesScope, scopeSchema, toPublicMemos } from "./common.js";
import { loadHistory } from "./history.js";

const timestamp = z.iso.datetime({offset:true}).optional();
export const queryFields = {
  projection: z.enum(["metadata","full"]).optional().describe("Return only slug, tags, URL and dates, or full notes (default)."),
  createdFrom: timestamp.describe("Inclusive creation time, ISO 8601 with offset."),
  createdTo: timestamp.describe("Exclusive creation time, ISO 8601 with offset."),
  updatedFrom: timestamp.describe("Inclusive update time, ISO 8601 with offset."),
  updatedTo: timestamp.describe("Exclusive update time, ISO 8601 with offset."),
  sortBy: z.enum(["createdAt","updatedAt"]).optional().describe("Order by creation (default) or update time."),
  order: z.enum(["asc","desc"]).optional().describe("Sort direction, descending by default."),
  limit: limitSchema,
  tags: z.array(z.string()).optional().describe("Include these tags and descendants."),
  tagMode: z.enum(["any","all"]).optional().describe("Require any (default) or all included tags."),
  excludeTags: z.array(z.string()).optional().describe("Exclude these tags and descendants even when included."),
  scope: scopeSchema,
  cursor: z.string().optional().describe("Continue the same query with page.nextCursor, keeping all arguments unchanged."),
};
const schema = z.object({...queryFields, query: z.string().optional()});
type Query = z.infer<typeof schema>;

interface Continuation {
  key: string;
  offset: number;
  items: WeakRef<readonly Memo[]> | readonly Memo[];
  refresh?: Awaited<ReturnType<typeof loadHistory>>["refresh"];
  syncedAt?: string;
}

// The remote adapter creates a server per request but keeps one read client.
const sessions = new WeakMap<FlomoReadClient, Map<string, Continuation>>();

function expired(): never {
  throw new FlomoRequestError("CURSOR_EXPIRED", "查询游标已失效，请去掉 cursor 从第一页重新查询。");
}

function range(from?: string, to?: string) {
  if (!from && !to) return;
  const start = from ? Date.parse(from) : -Infinity;
  const end = to ? Date.parse(to) : Infinity;
  if (!(start < end)) throw new FlomoRequestError("BAD_REQUEST", "时间下界必须早于上界。");
  return { start, end };
}

export async function queryNotes(client: FlomoReadClient, args: Query) {
  const { scope = "recent_notes", limit = 20, cursor } = args;
  const query = args.query?.trim().toLowerCase();
  const filters = { tags: normalizeTags(args.tags).sort(), excludeTags: normalizeTags(args.excludeTags).sort() };
  const tagMode = args.tagMode ?? "any";
  const { sortBy = "createdAt", order = "desc" } = args;
  const created = range(args.createdFrom, args.createdTo);
  const updated = range(args.updatedFrom, args.updatedTo);
  const key = JSON.stringify([scope, limit, query, filters, tagMode, created, updated, sortBy, order, args.projection ?? "full"]);
  const pages = sessions.get(client) ?? new Map<string, Continuation>();
  sessions.set(client, pages);
  let offset = 0;
  let items: readonly Memo[];
  let refresh: Continuation["refresh"];
  let status = client.getSyncStatus();
  if (cursor !== undefined) {
    const entry = pages.get(cursor);
    if (!entry || entry.key !== key) expired();
    if (entry.items instanceof WeakRef) {
      const current = client.currentItems?.(scope);
      if (!current || entry.items.deref() !== current) expired();
      items = current;
    } else {
      if (entry.syncedAt !== status.syncedAt) expired();
      items = entry.items;
    }
    ({offset,refresh} = entry);
  } else if (scope === "all_synced_notes") {
    ({items,status,refresh} = await loadHistory(client));
  } else {
    items = await client.getRecentBatch();
  }

  const candidates = items.filter(item => matchesTags(item, filters, tagMode));
  const found = query === undefined ? candidates : matchingMemos(candidates, query);
  let excludedInvalidTime = 0;
  const matches = found.filter(item => {
    const c = Date.parse(item.createdAt);
    const u = Date.parse(item.updatedAt);
    if ((created && !Number.isFinite(c)) || (updated && !Number.isFinite(u))) {
      excludedInvalidTime++;
      return false;
    }
    return (!created || (created.start <= c && c < created.end)) &&
      (!updated || (updated.start <= u && u < updated.end));
  });
  matches.sort((a,b) => {
    const left = Date.parse(a[sortBy]), right = Date.parse(b[sortBy]);
    const difference = Number.isFinite(left) && Number.isFinite(right)
      ? (left - right) * (order === "asc" ? 1 : -1)
      : Number(Number.isFinite(right)) - Number(Number.isFinite(left));
    return difference || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
  });
  const end = offset + limit;
  const hasMore = matches.length > end;
  const nextCursor = hasMore ? randomUUID() : undefined;
  if (nextCursor) {
    if (pages.size >= 256) pages.delete(pages.keys().next().value!);
    pages.set(nextCursor, { key, offset:end, items: client.currentItems ? new WeakRef(items) : items, refresh, syncedAt:status.syncedAt });
  }
  const selected = matches.slice(offset, end);
  return {
    ok: true,
    excludedInvalidTime,
    items: args.projection === "metadata"
      ? selected.map(({ slug, tags, url, createdAt, updatedAt }) => ({ slug, tags, url, createdAt, updatedAt }))
      : toPublicMemos(selected),
    refresh,
    scope: scope === "all_synced_notes" ? allSyncedNotesScope(status.complete, status.syncedAt) : recentNotesScope(),
    page: { hasMore, nextCursor },
  };
}
