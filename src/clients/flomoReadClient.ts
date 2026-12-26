import type { EnvConfig } from "../config/env.js";
import type { Memo } from "../models/memo.js";
import { parseMemo } from "../parsers/memoParser.js";
import { SessionSyncCache, type SyncPage } from "../sync/sessionSyncCache.js";
import type {
  FlomoReadClient,
  MemoPageCursor,
  NotesScopeSource,
  SyncNotesOptions,
  SyncNotesResult,
  SyncNotesStatus,
} from "../types/flomo.js";
import { normalizeBoundedInteger } from "../utils/bounds.js";
import { FlomoRequestError } from "../utils/errors.js";
import { parseDateTimeInTimeZone } from "../utils/time.js";
import { appendQueryString, buildFlomoWebQuery, getFlomoTz } from "./flomoWeb.js";
import type { FlomoHttpClient } from "./http.js";

const CACHE_TTL_MS = 45_000;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_READ_ENDPOINT = "/api/v1/memo/latest_updated_desc";
const DEFAULT_SYNC_ENDPOINT = "/api/v1/memo/updated/";

export class BearerFlomoReadClient implements FlomoReadClient {
  private cache?: { expiresAt: number; items: Memo[] };
  private loadingRecent?: Promise<Memo[]>;
  private readonly syncCache: SessionSyncCache;

  constructor(
    private readonly config: EnvConfig,
    private readonly httpClient: FlomoHttpClient,
  ) {
    this.syncCache = new SessionSyncCache((cursor, pageSize) => this.getSyncPage(cursor, pageSize));
  }

  async list(limit = DEFAULT_LIMIT): Promise<Memo[]> {
    const items = await this.getRecentBatch();
    return sortMemosByCreatedAtDesc(items).slice(0, normalizeLimit(limit));
  }

  async search(query: string, limit = DEFAULT_LIMIT): Promise<Memo[]> {
    const items = await this.getRecentBatch();
    return filterMemos(items, query, normalizeLimit(limit));
  }

  async getBySlug(slug: string): Promise<Memo | null> {
    const items = await this.getRecentBatch();
    return items.find((item) => item.slug === slug) ?? null;
  }

  async getRecentBatch(_cursor?: string): Promise<Memo[]> {
    if (this.cache && this.cache.expiresAt > Date.now()) {
      return this.cache.items;
    }

    if (this.loadingRecent) return this.loadingRecent;
    const pending = this.fetchRecentBatch();
    this.loadingRecent = pending;
    try {
      const items = await pending;
      // A creation may invalidate this request before its response arrives.
      if (this.loadingRecent === pending) this.cache = { expiresAt: Date.now() + CACHE_TTL_MS, items };
      return items;
    } finally {
      if (this.loadingRecent === pending) this.loadingRecent = undefined;
    }
  }

  private async fetchRecentBatch(): Promise<Memo[]> {
    const endpoint = this.buildReadEndpoint(this.config.readEndpoint ?? DEFAULT_READ_ENDPOINT);
    const raw = await this.httpClient.requestJson<unknown>(endpoint);
    const rawItems = extractMemoArray(raw);
    return rawItems.map((item) =>
      parseMemo(item, this.config.webBaseUrl ?? this.config.baseUrl, this.config.timezone),
    );
  }

  syncAll(options: SyncNotesOptions = {}): Promise<SyncNotesResult> {
    return this.syncCache.sync(options);
  }

  async searchSynced(query: string, limit = DEFAULT_LIMIT): Promise<Memo[]> {
    return filterMemos(this.requireSyncedItems(), query, normalizeLimit(limit));
  }

  async listSynced(): Promise<Memo[]> {
    return [...this.requireSyncedItems()];
  }

  async getSyncedBySlug(slug: string): Promise<Memo | null> {
    return this.requireSyncedItems().find((item) => item.slug === slug) ?? null;
  }

  supportsSnapshotQueries(scope: NotesScopeSource): boolean {
    // Hosts that customize matching or visibility must explicitly opt back in.
    const builtIn = BearerFlomoReadClient.prototype;
    return scope === "recent_notes"
      ? this.list === builtIn.list && this.search === builtIn.search && this.getRecentBatch === builtIn.getRecentBatch
      : this.searchSynced === builtIn.searchSynced && this.listSynced === builtIn.listSynced;
  }

  currentItems(scope: NotesScopeSource): readonly Memo[] | undefined {
    return scope === "recent_notes" ? this.cache?.items : this.syncCache.snapshot()?.items;
  }

  isSyncing(): boolean {
    return this.syncCache.syncing;
  }

  getSyncStatus(): SyncNotesStatus {
    return this.syncCache.snapshot()?.status ?? { synced: false, totalCached: 0, complete: false };
  }

  recordCreated(memo: Memo): void {
    this.cache = undefined;
    this.loadingRecent = undefined;
    this.syncCache.recordCreated(memo);
  }

  private buildReadEndpoint(endpoint: string): string {
    if (/[?&]sign=/.test(endpoint)) {
      return endpoint;
    }

    const params = buildFlomoWebQuery({
      tz: getFlomoTz(this.config.timezone),
    });
    return appendQueryString(endpoint, params);
  }

  private async getSyncPage(cursor: MemoPageCursor, pageSize: number): Promise<SyncPage> {
    const endpoint = this.buildSyncEndpoint(this.config.syncEndpoint ?? DEFAULT_SYNC_ENDPOINT, cursor, pageSize);
    const raw = await this.httpClient.requestJson<unknown>(endpoint);
    const rawItems = extractMemoArray(raw);

    return {
      items: rawItems
        .filter((item) => !isDeletedMemo(item))
        .map((item) => parseMemo(item, this.config.webBaseUrl ?? this.config.baseUrl, this.config.timezone)),
      deletedSlugs: rawItems
        .filter(isDeletedMemo)
        .flatMap((item) => (isRecord(item) ? [pickString(item, ["slug", "memo_slug", "memo_id", "id"])] : []))
        .filter((slug): slug is string => slug !== undefined),
      rawCount: rawItems.length,
      nextCursor: extractNextCursor(rawItems, this.config.timezone),
    };
  }

  private buildSyncEndpoint(endpoint: string, cursor: MemoPageCursor, pageSize: number): string {
    if (/[?&]sign=/.test(endpoint)) {
      return endpoint;
    }

    const params = buildFlomoWebQuery({
      limit: pageSize,
      latest_updated_at: cursor.latestUpdatedAt,
      latest_slug: cursor.latestSlug,
      tz: getFlomoTz(this.config.timezone),
    });
    return appendQueryString(endpoint, params);
  }

  private requireSyncedItems(): readonly Memo[] {
    const snapshot = this.syncCache.snapshot();
    if (!snapshot) {
      throw new FlomoRequestError("BAD_REQUEST", "尚未同步全量 flomo 笔记，请先调用 sync_notes。");
    }

    return snapshot.items;
  }
}

export function filterMemos(items: readonly Memo[], query: string, limit = DEFAULT_LIMIT): Memo[] {
  return matchingMemos(items, query).slice(0, normalizeLimit(limit));
}

export function matchingMemos(items: readonly Memo[], query: string): Memo[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return [];
  }

  return items.filter((item) => {
    const haystack = `${item.content}\n${item.tags.join(" ")}`.toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

function extractMemoArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }

  if (!isRecord(raw)) {
    throw new FlomoRequestError("PARSER_FAILED", "读取接口返回体不是对象或数组。");
  }

  const candidates = [raw.memos, raw.memo_list, raw.items, raw.list, raw.data, raw.result];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate;
    }

    if (isRecord(candidate)) {
      const nested = tryExtractMemoArray(candidate);
      if (nested) {
        return nested;
      }
    }
  }

  throw new FlomoRequestError("PARSER_FAILED", "读取接口返回体中找不到 memo 数组字段。");
}

function tryExtractMemoArray(raw: Record<string, unknown>): unknown[] | undefined {
  const candidates = [raw.memos, raw.memo_list, raw.items, raw.list, raw.data, raw.result];
  return candidates.find(Array.isArray);
}

function normalizeLimit(limit: number): number {
  return normalizeBoundedInteger(limit, DEFAULT_LIMIT, MAX_LIMIT);
}

function sortMemosByCreatedAtDesc(items: Memo[]): Memo[] {
  return items
    .map((item, index) => ({ item, index, createdAt: timestampToMilliseconds(item.createdAt) }))
    .sort((left, right) => right.createdAt - left.createdAt || left.index - right.index)
    .map(({ item }) => item);
}

function timestampToMilliseconds(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDeletedMemo(raw: unknown): boolean {
  if (!isRecord(raw) || !Object.hasOwn(raw, "deleted_at")) {
    return false;
  }

  const deletedAt = raw.deleted_at;
  return deletedAt !== null && deletedAt !== undefined && String(deletedAt).trim() !== "";
}

function extractNextCursor(rawItems: unknown[], timezone: string): MemoPageCursor | undefined {
  const raw = rawItems.at(-1);
  if (!isRecord(raw)) {
    return undefined;
  }

  const latestSlug = pickString(raw, ["slug", "memo_slug", "memo_id", "id"]);
  const latestUpdatedAt = pickUnixSeconds(
    raw.updated_at ?? raw.updatedAt ?? raw.updated_time ?? raw.modified_at ?? raw.modified,
    timezone,
  );
  if (!latestSlug || latestUpdatedAt === undefined) {
    return undefined;
  }

  return {
    latestUpdatedAt,
    latestSlug,
  };
}

function pickString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      return value;
    }

    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }

  return undefined;
}

function pickUnixSeconds(value: unknown, timezone: string): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? Math.trunc(value) : Math.trunc(value / 1000);
  }

  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      return pickUnixSeconds(numeric, timezone);
    }

    const parsed = parseDateTimeInTimeZone(value, timezone);
    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed / 1000);
    }
  }

  return undefined;
}
