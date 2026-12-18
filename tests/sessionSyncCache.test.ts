import { describe, expect, it } from "vitest";
import type { Memo } from "../src/models/memo.js";
import { SessionSyncCache, type FetchSyncPage, type SyncPage } from "../src/sync/sessionSyncCache.js";
import type { MemoPageCursor } from "../src/types/flomo.js";
import { FlomoRequestError } from "../src/utils/errors.js";

const SYNCED_AT = "2026-05-03T00:00:00.000Z";
const clock = (): Date => new Date(SYNCED_AT);

describe("SessionSyncCache", () => {
  it("has no snapshot before the first sync", () => {
    const cache = new SessionSyncCache(pageSource(() => page([])).fetchPage, clock);

    expect(cache.snapshot()).toBeUndefined();
  });

  it("walks pages from the start and merges them without duplicating the cursor row", async () => {
    const source = pageSource((cursor) =>
      cursor.latestUpdatedAt === 0
        ? page([row("new-note", 300), row("cursor-note", 200)])
        : page([row("cursor-note", 200), row("old-note", 100)]),
    );
    const cache = new SessionSyncCache(source.fetchPage, clock);

    await expect(cache.sync({ pageSize: 2, maxPages: 2 })).resolves.toEqual({
      mode: "full",
      synced: 3,
      removed: 0,
      totalCached: 3,
      pages: 2,
      complete: false,
      stopReason: "max_pages",
      syncedAt: SYNCED_AT,
      nextCursor: { latestUpdatedAt: 100, latestSlug: "old-note" },
    });
    expect(source.cursors).toEqual(["0/", "200/cursor-note"]);
    expect(source.pageSizes).toEqual([2, 2]);
    expect(cache.snapshot()?.items.map((item) => item.slug)).toEqual(["new-note", "cursor-note", "old-note"]);
    expect(cache.snapshot()?.status).toEqual({
      synced: true,
      totalCached: 3,
      complete: false,
      syncedAt: SYNCED_AT,
      nextCursor: { latestUpdatedAt: 100, latestSlug: "old-note" },
    });
  });

  it("syncs incrementally from the previous high-water cursor and merges updates and deletions", async () => {
    let round = 1;
    const source = pageSource(() => {
      if (round === 1) {
        return page([row("keep", 100), row("edit", 200, "Before edit"), row("remove", 300)]);
      }
      if (round === 2) {
        return page([row("edit", 400, "After edit"), deleted("remove", 500), row("new", 600)]);
      }
      return page([]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);

    await expect(cache.sync()).resolves.toMatchObject({
      mode: "full",
      synced: 3,
      totalCached: 3,
      complete: true,
      stopReason: "end",
    });

    round = 2;
    await expect(cache.sync()).resolves.toMatchObject({
      mode: "incremental",
      synced: 2,
      removed: 1,
      totalCached: 3,
      complete: true,
    });
    const items = cache.snapshot()?.items ?? [];
    expect(items.find((item) => item.slug === "edit")?.content).toBe("After edit");
    expect(items.find((item) => item.slug === "remove")).toBeUndefined();
    expect(items.map((item) => item.slug).sort()).toEqual(["edit", "keep", "new"]);

    round = 3;
    await cache.sync();
    expect(source.cursors).toEqual(["0/", "300/remove", "600/new"]);
  });

  it("keeps the high-water cursor when an incremental sync finds no changes", async () => {
    let calls = 0;
    const source = pageSource(() => {
      calls += 1;
      return page(calls === 1 ? [row("only", 100)] : []);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);

    await cache.sync();
    await expect(cache.sync()).resolves.toMatchObject({ mode: "incremental", synced: 0, totalCached: 1 });
    await cache.sync();
    expect(source.cursors).toEqual(["0/", "100/only", "100/only"]);
  });

  it("forces a full sync from the beginning when requested", async () => {
    let round = 1;
    const source = pageSource(() => page([round === 1 ? row("stale", 100) : row("fresh", 200)]));
    const cache = new SessionSyncCache(source.fetchPage, clock);

    await cache.sync();
    round = 2;
    await expect(cache.sync({ full: true })).resolves.toMatchObject({ mode: "full", synced: 1, totalCached: 1 });
    expect(source.cursors).toEqual(["0/", "0/"]);
    expect(cache.snapshot()?.items.map((item) => item.slug)).toEqual(["fresh"]);
  });

  it("resumes an incomplete sync from its next cursor", async () => {
    const source = pageSource((cursor) =>
      page([cursor.latestUpdatedAt === 0 ? row("first", 100) : row("second", 200)]),
    );
    const cache = new SessionSyncCache(source.fetchPage, clock);

    await expect(cache.sync({ pageSize: 1, maxPages: 1 })).resolves.toMatchObject({ complete: false });
    await expect(cache.sync({ pageSize: 2 })).resolves.toMatchObject({
      mode: "incremental",
      totalCached: 2,
      complete: true,
    });
    expect(source.cursors).toEqual(["0/", "100/first"]);
  });

  it("ends a sync at a short page even when that page has no cursor", async () => {
    const source = pageSource(() => page([row("only", 100)], { nextCursor: null }));
    const cache = new SessionSyncCache(source.fetchPage, clock);

    await expect(cache.sync({ pageSize: 2 })).resolves.toMatchObject({ complete: true, stopReason: "end", totalCached: 1 });
  });

  it("fails without committing when a full page has no cursor to continue from", async () => {
    let round = 1;
    const source = pageSource(() =>
      round === 1 ? page([row("old", 100)]) : page([row("a", 200), row("b", 300)], { nextCursor: null }),
    );
    const cache = new SessionSyncCache(source.fetchPage, clock);
    await cache.sync({ pageSize: 2 });
    const before = cache.snapshot();

    round = 2;
    await expect(cache.sync({ pageSize: 2 })).rejects.toMatchObject({ code: "PARSER_FAILED" });
    expect(cache.snapshot()).toEqual(before);
  });

  it("fails without committing when the cursor does not move forward", async () => {
    const source = pageSource((cursor) =>
      cursor.latestUpdatedAt === 0
        ? page([row("a", 100), row("b", 200)])
        : page([row("b", 200), row("c", 200)], { nextCursor: { latestUpdatedAt: 200, latestSlug: "b" } }),
    );
    const cache = new SessionSyncCache(source.fetchPage, clock);

    await expect(cache.sync({ pageSize: 2 })).rejects.toMatchObject({ code: "PARSER_FAILED" });
    expect(source.cursors).toEqual(["0/", "200/b"]);
    expect(cache.snapshot()).toBeUndefined();
  });

  it("continues past memos that share an updated time when the slug moves on", async () => {
    const source = pageSource((cursor) => {
      if (cursor.latestUpdatedAt === 0) {
        return page([row("a", 100), row("b", 200)]);
      }
      if (cursor.latestSlug === "b") {
        return page([row("c", 200), row("d", 200)]);
      }
      return page([]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);

    await expect(cache.sync({ pageSize: 2 })).resolves.toMatchObject({ complete: true, totalCached: 4 });
    expect(source.cursors).toEqual(["0/", "200/b", "200/d"]);
  });

  it("leaves the snapshot untouched when a sync fails", async () => {
    let fail = false;
    const source = pageSource(() => {
      if (fail) {
        throw new FlomoRequestError("RATE_LIMITED", "flomo 请求过于频繁，请稍后再试。");
      }
      return page([row("only", 100)]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);

    await cache.sync();
    const before = cache.snapshot();
    fail = true;
    await expect(cache.sync()).rejects.toThrow(FlomoRequestError);
    expect(cache.snapshot()).toEqual(before);
  });

  it("shares one in-flight sync between concurrent callers with the same options", async () => {
    const gate = deferred();
    let calls = 0;
    const source = pageSource(async () => {
      calls += 1;
      await gate.promise;
      return page([row("only", 100)]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);

    const first = cache.sync();
    const second = cache.sync();
    gate.resolve();

    await expect(Promise.all([first, second])).resolves.toMatchObject([{ synced: 1 }, { synced: 1 }]);
    expect(calls).toBe(1);

    await cache.sync();
    expect(calls).toBe(2);
  });

  it("runs a sync with different options after the one in flight, as if called one after the other", async () => {
    const gate = deferred();
    const source = pageSource(async (cursor) => {
      if (cursor.latestUpdatedAt === 0) {
        await gate.promise;
        return page([row("first", 100)]);
      }
      return page([row("second", 200)]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);

    const first = cache.sync({ pageSize: 1, maxPages: 1 });
    const second = cache.sync({ pageSize: 2 });
    await fetchesStarted(source, 1);
    expect(source.cursors).toEqual(["0/"]);
    gate.resolve();

    await expect(first).resolves.toMatchObject({ mode: "full", complete: false });
    await expect(second).resolves.toMatchObject({ mode: "incremental", totalCached: 2, complete: true });
    expect(source.cursors).toEqual(["0/", "100/first"]);
    expect(cache.snapshot()?.items.map((item) => item.slug)).toEqual(["first", "second"]);
    expect(cache.snapshot()?.status.complete).toBe(true);
  });

  it("shares a queued sync with a later caller that asks for the same options", async () => {
    const gate = deferred();
    let calls = 0;
    const source = pageSource(async () => {
      calls += 1;
      await gate.promise;
      return page([row(`memo-${calls}`, calls * 100)]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);

    const running = cache.sync({ full: true });
    const queued = cache.sync();
    const joined = cache.sync();
    gate.resolve();

    await Promise.all([running, queued, joined]);
    expect(joined).toBe(queued);
    expect(calls).toBe(2);
  });

  it("still runs a queued sync when the one before it fails", async () => {
    let calls = 0;
    const source = pageSource(async () => {
      calls += 1;
      if (calls === 1) {
        throw new FlomoRequestError("RATE_LIMITED", "flomo 请求过于频繁，请稍后再试。");
      }
      return page([row("only", 100)]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);

    const failing = cache.sync({ full: true });
    const next = cache.sync();

    await expect(failing).rejects.toThrow(FlomoRequestError);
    await expect(next).resolves.toMatchObject({ mode: "full", totalCached: 1 });
  });

  it("puts a created memo at the front of the snapshot, replacing a memo with the same slug", async () => {
    const cache = new SessionSyncCache(pageSource(() => page([row("synced", 100), row("edited", 90)])).fetchPage, clock);
    await cache.sync();

    cache.recordCreated(memo("created", 200));
    cache.recordCreated(memo("edited", 210, "Edited again"));

    expect(cache.snapshot()?.items.map((item) => item.slug)).toEqual(["edited", "created", "synced"]);
    expect(cache.snapshot()?.items[0]?.content).toBe("Edited again");
    expect(cache.snapshot()?.status).toMatchObject({ synced: true, totalCached: 3, complete: true });
  });

  it("keeps a memo created while a sync is running when that sync commits", async () => {
    let round = 1;
    const gate = deferred();
    const source = pageSource(async () => {
      if (round === 1) {
        return page([row("old", 100)]);
      }
      await gate.promise;
      return page([row("changed", 200)]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);
    await cache.sync();

    round = 2;
    const running = cache.sync();
    await fetchesStarted(source, source.cursors.length + 1);
    cache.recordCreated(memo("created", 300));
    expect(cache.snapshot()?.items.map((item) => item.slug)).toEqual(["created", "old"]);
    gate.resolve();

    await expect(running).resolves.toMatchObject({ synced: 1, totalCached: 3 });
    expect(cache.snapshot()?.items.map((item) => item.slug)).toEqual(["created", "old", "changed"]);
  });

  it("keeps a memo created during the first sync, before any snapshot exists", async () => {
    const gate = deferred();
    const source = pageSource(async () => {
      await gate.promise;
      return page([row("synced", 100)]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);

    const running = cache.sync();
    await fetchesStarted(source, source.cursors.length + 1);
    cache.recordCreated(memo("created", 200));
    expect(cache.snapshot()).toBeUndefined();
    gate.resolve();

    await expect(running).resolves.toMatchObject({ totalCached: 2 });
    expect(cache.snapshot()?.items.map((item) => item.slug)).toEqual(["created", "synced"]);
  });

  it("lets the sync result win over a memo created during it with the same slug", async () => {
    let round = 1;
    const gate = deferred();
    const source = pageSource(async () => {
      if (round === 1) {
        return page([row("old", 100)]);
      }
      await gate.promise;
      return page([row("created", 300, "From flomo"), deleted("created-then-deleted", 310)]);
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);
    await cache.sync();

    round = 2;
    const running = cache.sync();
    await fetchesStarted(source, source.cursors.length + 1);
    cache.recordCreated(memo("created", 300, "Local copy"));
    cache.recordCreated(memo("created-then-deleted", 305));
    gate.resolve();

    await running;
    const items = cache.snapshot()?.items ?? [];
    expect(items.find((item) => item.slug === "created")?.content).toBe("From flomo");
    expect(items.find((item) => item.slug === "created-then-deleted")).toBeUndefined();
  });

  it("keeps a memo created during a sync that fails", async () => {
    let round = 1;
    const gate = deferred();
    const source = pageSource(async () => {
      if (round === 1) {
        return page([row("old", 100)]);
      }
      await gate.promise;
      throw new FlomoRequestError("RATE_LIMITED", "flomo 请求过于频繁，请稍后再试。");
    });
    const cache = new SessionSyncCache(source.fetchPage, clock);
    await cache.sync();

    round = 2;
    const running = cache.sync();
    await fetchesStarted(source, source.cursors.length + 1);
    cache.recordCreated(memo("created", 200));
    gate.resolve();

    await expect(running).rejects.toThrow(FlomoRequestError);
    expect(cache.snapshot()?.items.map((item) => item.slug)).toEqual(["created", "old"]);
  });

  it("does not create a snapshot when a memo is recorded before any sync", () => {
    const cache = new SessionSyncCache(pageSource(() => page([])).fetchPage, clock);

    cache.recordCreated(memo("created", 100));

    expect(cache.snapshot()).toBeUndefined();
  });
});

interface Row {
  slug: string;
  updatedAt: number;
  content?: string;
  deleted?: true;
}

function row(slug: string, updatedAt: number, content = slug): Row {
  return { slug, updatedAt, content };
}

function deleted(slug: string, updatedAt: number): Row {
  return { slug, updatedAt, deleted: true };
}

function memo(slug: string, updatedAt: number, content = slug): Memo {
  const timestamp = new Date(updatedAt * 1000).toISOString();
  return { slug, content, tags: [], url: `https://v.flomoapp.com/mine/?memo_id=${slug}`, createdAt: timestamp, updatedAt: timestamp };
}

/**
 * Builds a parsed sync page the way the flomo Web adapter does: the cursor is the last raw row.
 * Pass nextCursor to override it, or null for a page whose cursor could not be read.
 */
function page(rows: Row[], options: { nextCursor?: MemoPageCursor | null } = {}): SyncPage {
  const last = rows.at(-1);
  const nextCursor =
    options.nextCursor === undefined
      ? last && { latestUpdatedAt: last.updatedAt, latestSlug: last.slug }
      : options.nextCursor ?? undefined;
  return {
    items: rows.filter((item) => !item.deleted).map((item) => memo(item.slug, item.updatedAt, item.content)),
    deletedSlugs: rows.filter((item) => item.deleted).map((item) => item.slug),
    rawCount: rows.length,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

function pageSource(respond: (cursor: MemoPageCursor, pageSize: number) => SyncPage | Promise<SyncPage>): {
  fetchPage: FetchSyncPage;
  cursors: string[];
  pageSizes: number[];
} {
  const cursors: string[] = [];
  const pageSizes: number[] = [];
  return {
    cursors,
    pageSizes,
    fetchPage: async (cursor, pageSize) => {
      cursors.push(`${cursor.latestUpdatedAt}/${cursor.latestSlug}`);
      pageSizes.push(pageSize);
      return respond(cursor, pageSize);
    },
  };
}

/** Waits until the page source has been asked for `count` pages in total. */
async function fetchesStarted(source: { cursors: string[] }, count: number): Promise<void> {
  for (let turn = 0; source.cursors.length < count; turn += 1) {
    if (turn > 100) {
      throw new Error(`expected ${count} page fetches, saw ${source.cursors.length}`);
    }
    await Promise.resolve();
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
