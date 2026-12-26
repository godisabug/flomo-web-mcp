import type { Memo } from "../models/memo.js";
import type { MemoPageCursor, SyncNotesOptions, SyncNotesResult, SyncNotesStatus } from "../types/flomo.js";
import { normalizeBoundedInteger } from "../utils/bounds.js";
import { FlomoParseError } from "../utils/errors.js";

const DEFAULT_SYNC_PAGE_SIZE = 200;
const MAX_SYNC_PAGE_SIZE = 200;
const DEFAULT_SYNC_MAX_PAGES = 50;
const MAX_SYNC_MAX_PAGES = 100;

/** One page of the flomo sync endpoint, already parsed. */
export interface SyncPage {
  /** Memos added or updated after the requested cursor. */
  items: Memo[];
  /** Slugs flomo reported as deleted after the requested cursor. */
  deletedSlugs: string[];
  /** Rows in the raw response, deleted rows included; a short page means the end was reached. */
  rawCount: number;
  /** Cursor of the last raw row, where the next page continues; required on a full page. */
  nextCursor?: MemoPageCursor;
}

export type FetchSyncPage = (cursor: MemoPageCursor, pageSize: number) => Promise<SyncPage>;

export interface SessionSyncSnapshot {
  items: readonly Memo[];
  status: SyncNotesStatus;
}

interface CommittedSync {
  complete: boolean;
  items: readonly Memo[];
  syncedAt: string;
  /** Cursor of the last memo received; the next sync continues after it. */
  resumeCursor?: MemoPageCursor;
  visited?: ReadonlySet<string>;
}

/**
 * The Session Sync Cache: the memo snapshot built by synchronization for the current server
 * session. It owns how a sync walks the flomo pages and how its result replaces the snapshot.
 */
export class SessionSyncCache {
  private committed?: CommittedSync;
  /** The last sync scheduled; syncs run one at a time in the order they were requested. */
  private tail?: { key: string; promise: Promise<SyncNotesResult> };
  /** Memos created through this server while the current sync runs, oldest first. */
  private createdDuringSync?: Memo[];

  constructor(
    private readonly fetchPage: FetchSyncPage,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get syncing(): boolean {
    return this.tail !== undefined;
  }

  sync(options: SyncNotesOptions = {}): Promise<SyncNotesResult> {
    const pageSize = normalizeBoundedInteger(options.pageSize, DEFAULT_SYNC_PAGE_SIZE, MAX_SYNC_PAGE_SIZE);
    const maxPages = normalizeBoundedInteger(options.maxPages, DEFAULT_SYNC_MAX_PAGES, MAX_SYNC_MAX_PAGES);
    const full = options.full === true;
    const key = `${pageSize}:${maxPages}:${full}`;
    // A caller asking for the same sync as the last one scheduled shares it: that sync has not
    // committed yet, so its result is as fresh as a new run queued behind it would be.
    if (this.tail?.key === key) {
      return this.tail.promise;
    }

    const previous = this.tail?.promise.catch(() => undefined) ?? Promise.resolve();
    const promise = previous
      .then(() => this.run(pageSize, maxPages, full))
      .finally(() => {
        if (this.tail?.promise === promise) {
          this.tail = undefined;
        }
      });
    this.tail = { key, promise };
    return promise;
  }

  /** The committed memos and their status, read together; undefined before the first sync. */
  snapshot(): SessionSyncSnapshot | undefined {
    const committed = this.committed;
    if (!committed) {
      return undefined;
    }

    return {
      items: committed.items,
      status: {
        synced: true,
        totalCached: committed.items.length,
        complete: committed.complete,
        syncedAt: committed.syncedAt,
        ...(!committed.complete && committed.resumeCursor ? { nextCursor: committed.resumeCursor } : {}),
      },
    };
  }

  /**
   * Puts a memo created through this server at the front of the snapshot, if one exists. A sync
   * running at the time keeps it when it commits, unless flomo itself reported that slug.
   */
  recordCreated(memo: Memo): void {
    this.createdDuringSync?.push(memo);
    if (this.committed) {
      this.committed = { ...this.committed, items: withCreated(this.committed.items, memo) };
    }
  }

  private async run(pageSize: number, maxPages: number, full: boolean): Promise<SyncNotesResult> {
    const created: Memo[] = [];
    this.createdDuringSync = created;
    try {
      return await this.walk(pageSize, maxPages, full, created);
    } finally {
      this.createdDuringSync = undefined;
    }
  }

  private async walk(
    pageSize: number,
    maxPages: number,
    full: boolean,
    created: readonly Memo[],
  ): Promise<SyncNotesResult> {
    // The sync endpoint returns every memo changed after the cursor, deletions included, so an
    // existing snapshot only needs the changes since its resume cursor.
    const previous = full ? undefined : this.committed;
    const bySlug = new Map<string, Memo>(previous?.items.map((item) => [item.slug, item]) ?? []);
    const upserted = new Set<string>();
    /** Slugs flomo reported in this run, updated or deleted; flomo's version wins over local ones. */
    const reported = new Set<string>();
    let removed = 0;
    let resumeCursor = previous?.resumeCursor;
    let cursor: MemoPageCursor = resumeCursor ?? { latestUpdatedAt: 0, latestSlug: "" };
    const visited = new Set(previous?.visited);
    visited.add(cursorKey(cursor));
    let complete = false;
    let pages = 0;

    while (pages < maxPages) {
      const page = await this.fetchPage(cursor, pageSize);
      pages += 1;

      for (const item of page.items) {
        bySlug.set(item.slug, item);
        upserted.add(item.slug);
        reported.add(item.slug);
      }
      for (const slug of page.deletedSlugs) {
        upserted.delete(slug);
        reported.add(slug);
        if (bySlug.delete(slug)) {
          removed += 1;
        }
      }

      if (page.nextCursor) {
        resumeCursor = page.nextCursor;
      }
      // A short page terminates the walk, even when the final row has no cursor.
      if (page.rawCount < pageSize) {
        complete = true;
        break;
      }
      // A full page must say where the next one starts, and that must differ from where this one
      // started; otherwise stopping here would report an incomplete cache as complete, and
      // continuing would request the same page forever.
      if (!page.nextCursor) {
        throw new FlomoParseError("flomo 同步分页缺少续读位置，内部接口可能已经变化。");
      }
      if (visited.has(cursorKey(page.nextCursor))) {
        throw new FlomoParseError("flomo 同步分页的续读位置没有前进，内部接口可能已经变化。");
      }

      cursor = page.nextCursor;
      visited.add(cursorKey(cursor));
    }

    const syncedAt = this.now().toISOString();
    let items: readonly Memo[] = [...bySlug.values()];
    for (const memo of created) {
      if (!reported.has(memo.slug)) {
        items = withCreated(items, memo);
      }
    }
    this.committed = { complete, items, syncedAt, resumeCursor, visited: complete ? undefined : visited };
    const nextCursor = complete ? undefined : resumeCursor;

    return {
      mode: previous ? "incremental" : "full",
      synced: upserted.size,
      removed,
      totalCached: items.length,
      pages,
      complete,
      stopReason: complete ? "end" : "max_pages",
      syncedAt,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }
}

function cursorKey(cursor: MemoPageCursor): string {
  return JSON.stringify([cursor.latestUpdatedAt, cursor.latestSlug]);
}

function withCreated(items: readonly Memo[], memo: Memo): readonly Memo[] {
  return [memo, ...items.filter((item) => item.slug !== memo.slug)];
}
