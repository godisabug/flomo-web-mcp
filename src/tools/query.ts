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

export const queryFields = {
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

export async function queryNotes(client: FlomoReadClient, args: Query) {
  const { scope = "recent_notes", limit = 20, cursor } = args;
  const query = args.query?.trim().toLowerCase();
  const filters = { tags: normalizeTags(args.tags).sort(), excludeTags: normalizeTags(args.excludeTags).sort() };
  const tagMode = args.tagMode ?? "any";
  const key = JSON.stringify([scope, limit, query, filters, tagMode]);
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
  const matches = query === undefined ? candidates : matchingMemos(candidates, query);
  matches.sort((a,b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) ||
    (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const end = offset + limit;
  const hasMore = matches.length > end;
  const nextCursor = hasMore ? randomUUID() : undefined;
  if (nextCursor) {
    if (pages.size >= 256) pages.delete(pages.keys().next().value!);
    pages.set(nextCursor, { key, offset:end, items: client.currentItems ? new WeakRef(items) : items, refresh, syncedAt:status.syncedAt });
  }
  return {
    ok: true,
    items: toPublicMemos(matches.slice(offset, end)),
    refresh,
    scope: scope === "all_synced_notes" ? allSyncedNotesScope(status.complete, status.syncedAt) : recentNotesScope(),
    page: { hasMore, nextCursor },
  };
}
