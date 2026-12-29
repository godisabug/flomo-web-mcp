import { matchesTags } from "../randomMemo.js";
import { normalizeTags } from "../parsers/tagParser.js";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { CACHE_TTL_MS, matchingMemos } from "../clients/flomoReadClient.js";
import type { Memo } from "../models/memo.js";
import type { FlomoReadClient, SyncNotesStatus } from "../types/flomo.js";
import { parseDateTimeInTimeZone } from "../utils/time.js";
import { FlomoRequestError } from "../utils/errors.js";
import { allSyncedNotesScope, limitSchema, recentNotesScope, scopeSchema, toPublicMemos } from "./common.js";
import { notePage, projections } from "./notePage.js";
import { loadHistory, sameHistory } from "./history.js";

const isoTime = z.iso.datetime({ offset: true });
const midnight = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T24:00(?::00(?:\.0{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/)
  .refine((value) => isoTime.safeParse(value.replace("T24:", "T00:")).success);
const timestamp = z
  .union([isoTime, midnight])
  .refine((value) => !/\.\d{4}/u.test(value), "Use at most three fractional second digits.")
  .optional();
export const queryFields = {
  projection: z
    .enum(projections)
    .optional()
    .describe("auto (default) returns full text when it fits, otherwise previews. Preview shows up to 160 characters near a match. For a complete summary start with full and follow every page. Use metadata for references only."),
  createdFrom: timestamp.describe("Inclusive creation time, ISO 8601 with offset."),
  createdTo: timestamp.describe("Exclusive creation time, ISO 8601 with offset."),
  updatedFrom: timestamp.describe("Inclusive update time, ISO 8601 with offset."),
  updatedTo: timestamp.describe("Exclusive update time, ISO 8601 with offset."),
  sortBy: z.enum(["createdAt", "updatedAt"]).optional().describe("Order by creation (default) or update time."),
  order: z.enum(["asc", "desc"]).optional().describe("Sort direction, descending by default."),
  limit: limitSchema,
  tags: z.array(z.string()).optional().describe("Include these tags and descendants."),
  tagMode: z.enum(["any", "all"]).optional().describe("Require any (default) or all included tags."),
  excludeTags: z.array(z.string()).optional().describe("Exclude these tags and descendants even when included."),
  scope: scopeSchema,
  cursor: z
    .string()
    .optional()
    .describe("Continue the same query with page.nextCursor, keeping all arguments unchanged."),
};
const schema = z.object({ ...queryFields, query: z.string().optional() });
type Query = z.infer<typeof schema>;

interface Continuation {
  key: string;
  offset: number;
  identity?: WeakRef<readonly Memo[]>;
  revision?: string;
  generation?: number;
  expiresAt?: number;
  refresh?: Awaited<ReturnType<typeof loadHistory>>["refresh"];
  status: SyncNotesStatus;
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

function normalize(args: Query) {
  const { scope = "recent_notes", limit = 20 } = args;
  const query = args.query?.trim().toLowerCase();
  const filters = { tags: normalizeTags(args.tags).sort(), excludeTags: normalizeTags(args.excludeTags).sort() };
  const tagMode = args.tagMode ?? "any";
  const { sortBy = "createdAt", order = "desc" } = args;
  const created = range(args.createdFrom, args.createdTo);
  const updated = range(args.updatedFrom, args.updatedTo);
  return {
    scope,
    limit,
    query,
    filters,
    tagMode,
    created,
    updated,
    sortBy,
    order,
    projection: args.projection ?? "auto",
  };
}

type Conditions = ReturnType<typeof normalize>;

// Only server-owned clients keep their arrays private and replace them on changes.
// Per-client weak keys let old snapshots disappear even while cursors are outstanding.
type Selection = ReturnType<typeof select>;
const managed = new WeakMap<FlomoReadClient, WeakMap<readonly Memo[], Map<string, Selection>>>();

export function enableSelectionCache(client: FlomoReadClient) {
  managed.set(client, new WeakMap());
}

function cachedSelection(client: FlomoReadClient, items: readonly Memo[], conditions: Conditions) {
  const snapshots = managed.get(client);
  if (!snapshots) return select(items, conditions);
  const { limit, projection, ...filters } = conditions;
  const key = JSON.stringify(filters);
  let cache = snapshots.get(items);
  if (!cache) {
    cache = new Map();
    snapshots.set(items, cache);
  }
  let result = cache.get(key);
  if (!result) {
    result = select(items, conditions, Date.parse);
    if (cache.size >= 8) cache.delete(cache.keys().next().value!);
    cache.set(key, result);
  }
  return result;
}

// Even with stable identity, library callers can mutate a batch or a memo in place.
function fingerprint(items: readonly Memo[]) {
  const hash = createHash("sha256");
  for (const item of items) hash.update(JSON.stringify(item));
  return hash.digest("hex");
}

async function readPageSource(client: FlomoReadClient, conditions: Conditions, cursor?: string) {
  const { scope } = conditions;
  const key = createHash("sha256").update(JSON.stringify(conditions)).digest("hex");
  const pages = sessions.get(client) ?? new Map<string, Continuation>();
  sessions.set(client, pages);
  const generation = scope === "recent_notes" ? client.recentGeneration : undefined;
  let offset = 0;
  let prior: Continuation | undefined;
  let identity: Continuation["identity"];
  let items: readonly Memo[];
  let refresh: Continuation["refresh"];
  let status = { ...client.getSyncStatus() };
  if (cursor !== undefined) {
    const entry = pages.get(cursor);
    if (!entry || entry.key !== key || entry.generation !== generation) expired();
    if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) expired();
    if (scope === "all_synced_notes" && !sameHistory(entry.status, status)) expired();
    if (entry.identity) {
      const current = client.currentItems?.(scope);
      if (!current || entry.identity.deref() !== current) expired();
      items = current;
      identity = entry.identity;
    } else if (scope === "recent_notes") {
      const batch = await client.getRecentBatch();
      const snapshot = client.currentItems?.(scope);
      items = snapshot ?? batch;
      if (snapshot) identity = new WeakRef(snapshot);
    } else {
      ({ items, status, identity } = await loadHistory(client, { force: false }));
      if (!sameHistory(entry.status, status)) expired();
    }
    prior = entry;
    ({ offset, refresh } = entry);
  } else if (scope === "all_synced_notes") {
    ({ items, status, refresh, identity } = await loadHistory(client));
  } else {
    const batch = await client.getRecentBatch();
    const snapshot = client.currentItems?.(scope);
    items = snapshot ?? batch;
    if (snapshot) identity = new WeakRef(snapshot);
  }

  function continueAt(offset: number) {
    const token = randomUUID();
    if (pages.size >= 256) pages.delete(pages.keys().next().value!);
    pages.set(token, {
      key,
      offset,
      identity,
      generation,
      expiresAt: scope === "recent_notes" ? (prior?.expiresAt ?? Date.now() + CACHE_TTL_MS) : undefined,
      revision: identity && managed.has(client) ? undefined : prior?.revision ?? fingerprint(items),
      refresh,
      status: prior?.status ?? status,
    });
    return token;
  }
  return { items, offset, refresh, status, continueAt, prior, generation, identity };
}

// Server-owned memos already carry validated UTC ISO dates. External clients can supply arbitrary strings.
function select(items: readonly Memo[], conditions: Conditions, parse = (value: string) => parseDateTimeInTimeZone(value, "UTC")) {
  const { query, filters, tagMode, created, updated, sortBy, order } = conditions;
  const candidates = items.filter((item) => matchesTags(item, filters, tagMode));
  const found = query === undefined ? candidates : matchingMemos(candidates, query);
  let excludedInvalidTime = 0;
  const ranked: { item: Memo; time: number }[] = [];
  for (const item of found) {
    const c = created || sortBy === "createdAt" ? parse(item.createdAt) : NaN;
    const u = updated || sortBy === "updatedAt" ? parse(item.updatedAt) : NaN;
    if ((created && !Number.isFinite(c)) || (updated && !Number.isFinite(u))) {
      excludedInvalidTime++;
      continue;
    }
    if (created && (c < created.start || c >= created.end)) continue;
    if (updated && (u < updated.start || u >= updated.end)) continue;
    ranked.push({ item, time: sortBy === "createdAt" ? c : u });
  }
  ranked.sort(({ item: a, time: left }, { item: b, time: right }) => {
    const difference =
      Number.isFinite(left) && Number.isFinite(right)
        ? (left - right) * (order === "asc" ? 1 : -1)
        : Number(Number.isFinite(right)) - Number(Number.isFinite(left));
    return difference || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
  });
  const matches = ranked.map((row) => row.item);
  return { matches, excludedInvalidTime };
}

export async function queryNotes(client: FlomoReadClient, args: Query) {
  // Older hosts own matching and ranking. Their capped results do not indicate whether more rows exist.
  const originalRequest = Object.entries(args).every(
    ([key, value]) => value === undefined || ["scope", "query", "limit"].includes(key),
  );
  const requestedScope = args.scope ?? "recent_notes";
  if (client.supportsSnapshotQueries?.(requestedScope) !== true) {
    if (args.cursor !== undefined) expired();
    if (!originalRequest) {
      throw new FlomoRequestError("BAD_REQUEST", "当前宿主未启用该范围的快照查询。");
    }
    const { query, limit, scope } = args;
    if (scope !== "all_synced_notes") {
      const items = query === undefined ? await client.list(limit) : await client.search(query, limit);
      return { ok: true, items: toPublicMemos(items), scope: recentNotesScope() };
    }
    if (query === undefined) throw new FlomoRequestError("BAD_REQUEST", "当前宿主未启用历史列表。");
    const { items, status, refresh } = await loadHistory(client, { read: () => client.searchSynced(query, limit) });
    return {
      ok: true,
      items: toPublicMemos([...items]),
      scope: allSyncedNotesScope(status.complete, status.syncedAt),
      refresh,
    };
  }
  const conditions = normalize(args);
  const { scope, limit } = conditions;
  const { items, offset, refresh, status, continueAt, prior, generation, identity } = await readPageSource(
    client,
    conditions,
    args.cursor,
  );
  if (prior?.expiresAt !== undefined && Date.now() >= prior.expiresAt) expired();
  // Check the version after the final await. Selection and slicing must run in this same turn.
  if (
    client.supportsSnapshotQueries?.(scope) !== true ||
    (scope === "recent_notes" && client.recentGeneration !== generation) ||
    (identity && client.currentItems?.(scope) !== items) ||
    (scope === "all_synced_notes" && !sameHistory(prior?.status ?? status, client.getSyncStatus()))
  ) {
    if (prior) expired();
    throw new FlomoRequestError("REMOTE_CHANGED", "读取期间笔记快照已变化，请重新查询。");
  }
  if (prior?.revision !== undefined && fingerprint(items) !== prior.revision) expired();
  const { matches, excludedInvalidTime } = cachedSelection(client, items, conditions);
  const selected = notePage(matches.slice(offset, offset + limit), conditions.projection, conditions.query);
  const end = offset + selected.items.length;
  const hasMore = matches.length > end;
  const nextCursor = hasMore ? continueAt(end) : undefined;
  return {
    ok: true,
    excludedInvalidTime,
    ...selected,
    ...(selected.projection === "preview" && {
      guidance: "Previews may omit text and attachment details. Use get_note with the same scope for selected originals, or restart with projection full and follow every page for a complete summary.",
    }),
    refresh,
    scope: scope === "all_synced_notes" ? allSyncedNotesScope(status.complete, status.syncedAt) : recentNotesScope(),
    page: { hasMore, nextCursor },
  };
}
