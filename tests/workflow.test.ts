import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it, vi } from "vitest";
import { createFlomoClients, createFlomoMcpServer, loadEnv } from "../src/lib.js";

const clients: Client[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

function instance(readOnly?: boolean) {
  const config = { ...loadEnv({ FLOMO_AUTHORIZATION: "Bearer synthetic" }), readOnly };
  const shared = createFlomoClients(config);
  return {
    ...shared,
    async connect() {
      const [a, b] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test", version: "1" });
      clients.push(client);
      await createFlomoMcpServer(config, shared).connect(a);
      await client.connect(b);
      return client;
    },
  };
}

async function call(client: Client, name: string, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  return JSON.parse((result.content as { text: string }[])[0].text);
}

function row(slug: string) {
  return { slug, content: "<p>sample</p>", updated_at: 1710000100, created_at: 1710000000 };
}
const page = (...data: unknown[]) => Response.json({ data });
const historyScope = { scope: "all_synced_notes" };

it("shares overlapping syncs and keeps another session's creation", async () => {
  const app = instance(false);
  const a = await app.connect(),
    b = await app.connect();
  let finish!: (value: Response) => void;
  const upstream = vi
    .fn()
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(Response.json({ data: row("new") }));
  vi.stubGlobal("fetch", upstream);
  const first = call(a, "sync_notes");
  await vi.waitFor(() => expect(upstream).toHaveBeenCalledOnce());
  const second = call(b, "sync_notes");
  expect(await call(a, "get_sync_status")).toMatchObject({ synced: false, syncing: true, totalCached: 0 });
  expect(await call(b, "create_note", { content: "sample" })).toMatchObject({ ok: true });
  finish(page(row("old")));
  expect(await first).toMatchObject({ complete: true, totalCached: 2 });
  expect(await second).toEqual(await first);
  expect((await call(a, "search_notes", { ...historyScope, query: "sample" })).items).toHaveLength(2);
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("blocks stale MCP and library writes before sending any request", async () => {
  expect(loadEnv({ FLOMO_READ_ONLY: "true" }).readOnly).toBe(true);
  expect(loadEnv({ FLOMO_READ_ONLY: "false" }).readOnly).toBe(false);
  expect(loadEnv({}).readOnly).toBeUndefined();
  expect(() => loadEnv({ FLOMO_READ_ONLY: "yes" })).toThrow();
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  const app = instance(true);
  const client = await app.connect();
  expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("create_note");
  expect((await client.callTool({ name: "create_note", arguments: { content: "hello" } })).isError).toBe(true);
  await expect(app.writeClient.create({ content: "hello" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(upstream).not.toHaveBeenCalled();
});

it("never retries an ambiguous create after losing its response", async () => {
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, request: RequestInit) => {
    writes.push(request.method!);
    throw new TypeError("response lost");
  });
  const client = await instance().connect();
  expect((await call(client, "create_note", { content: "memo" })).error).toMatchObject({
    code: "REMOTE_CHANGED",
    outcome: "unknown",
    retryable: false,
  });
  expect((await call(client, "create_note", { content: "  " })).error).toMatchObject({
    code: "BAD_REQUEST",
    outcome: "not_applied",
    retryable: false,
  });
  expect(writes).toEqual(["PUT"]);
});

it("reports local sync status and separates source coverage from query remainder", async () => {
  const client = await instance(true).connect();
  const upstream = vi
    .fn()
    .mockResolvedValueOnce(page(row("one")))
    .mockResolvedValueOnce(page(row("two")));
  vi.stubGlobal("fetch", upstream);
  expect(await call(client, "get_sync_status")).toEqual({
    ok: true,
    synced: false,
    totalCached: 0,
    complete: false,
    syncing: false,
  });
  expect(upstream).not.toHaveBeenCalled();
  await call(client, "sync_notes", { pageSize: 1, maxPages: 1 });
  const args = { ...historyScope, query: "sample", limit: 1 };
  expect(await call(client, "search_notes", args)).toMatchObject({
    scope: { complete: false },
    page: { hasMore: false },
  });
  await call(client, "sync_notes");
  const status = await call(client, "get_sync_status");
  expect(status).toMatchObject({ complete: true, totalCached: 2, syncing: false });
  expect(await call(client, "search_notes", args)).toMatchObject({
    scope: { complete: true, syncedAt: status.syncedAt },
    page: { hasMore: true },
  });
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("keeps recent reads fast and refreshes stale history with an explicit fallback", async () => {
  const client = await instance(true).connect();
  const upstream = vi
    .fn()
    .mockResolvedValueOnce(page(row("today")))
    .mockResolvedValueOnce(page(row("old")))
    .mockResolvedValue(new Response("", { status: 401 }));
  vi.stubGlobal("fetch", upstream);
  await call(client, "list_notes");
  expect(upstream).toHaveBeenCalledOnce();
  expect(String(upstream.mock.calls[0][0])).toContain("latest_updated_desc");
  const args = { ...historyScope, query: "sample" };
  expect(await call(client, "search_notes", args)).toMatchObject({ items: [{ slug: "old" }], refresh: { ok: true } });
  expect(await call(client, "get_note", { ...historyScope, slug: "old" })).toMatchObject({ memo: { slug: "old" } });
  expect(upstream).toHaveBeenCalledTimes(2);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601000);
  try {
    expect(await call(client, "list_tags", historyScope)).toMatchObject({
      memoCount: 1,
      refresh: { ok: false, fallback: "session_sync_cache", error: { code: "AUTH_EXPIRED", retryable: false } },
    });
    upstream.mockResolvedValueOnce(new Response("", { status: 401 }));
    expect(await call(await instance(true).connect(), "search_notes", args)).toMatchObject({
      ok: false,
      error: { code: "AUTH_EXPIRED" },
    });
  } finally {
    now.mockRestore();
  }
});

it("pages one snapshot deterministically and rejects stale cursors before any refresh", async () => {
  const app = instance(false);
  const client = await app.connect();
  const slugs = Array.from({ length: 121 }, (_, i) => String(i + 100));
  const upstream = vi
    .fn()
    .mockResolvedValueOnce(page(...slugs.map(row).reverse()))
    .mockResolvedValueOnce(page())
    .mockResolvedValueOnce(Response.json({ data: row("new") }));
  vi.stubGlobal("fetch", upstream);
  const args = { ...historyScope, limit: 100 };
  const first = await call(client, "list_notes", args);
  expect(first.items).toHaveLength(100);
  const cursor = first.page.nextCursor;
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 700000);
  try {
    const next = await call(await app.connect(), "list_notes", { ...args, cursor });
    expect(next.page).toEqual({ hasMore: false });
    expect([...first.items, ...next.items].map((item) => item.slug)).toEqual(slugs);
  } finally {
    now.mockRestore();
  }
  const expired = { ok: false, error: { code: "CURSOR_EXPIRED" } };
  expect(await call(client, "search_notes", { ...args, query: "sample", cursor })).toMatchObject(expired);
  expect(await call(client, "list_notes", { ...args, limit: 20, cursor })).toMatchObject(expired);
  expect(await call(await instance(true).connect(), "list_notes", { ...args, cursor })).toMatchObject(expired);
  expect(upstream).toHaveBeenCalledOnce();
  await call(client, "sync_notes");
  expect(await call(client, "list_notes", { ...args, cursor })).toMatchObject(expired);
  const search = { ...args, query: "sample" };
  const before = await call(client, "search_notes", search);
  await call(client, "create_note", { content: "sample" });
  expect(await call(client, "search_notes", { ...search, cursor: before.page.nextCursor })).toMatchObject(expired);
  expect(upstream).toHaveBeenCalledTimes(3);
});

it("applies hierarchical any/all and exclusion before paging", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      page(
        ...["#workshop", "#work/a #x #skip/b", "#work/b", "#work/c #x", "#x"].map((tags, i) => ({
          ...row(String(i)),
          content: "sample " + tags,
        })),
      ),
    ),
  );
  const args = { tags: ["work", "#x"], excludeTags: ["skip"], limit: 1 };
  const first = await call(client, "list_notes", args);
  expect(first.items[0].slug).toBe("2");
  expect(
    (await call(client, "list_notes", { ...args, tags: ["x", "work"], cursor: first.page.nextCursor })).items[0].slug,
  ).toBe("3");
  expect(
    (await call(client, "list_notes", { ...args, tagMode: "all", cursor: first.page.nextCursor })).error.code,
  ).toBe("CURSOR_EXPIRED");
  expect(await call(client, "search_notes", { ...args, tagMode: "all", query: "sample" })).toMatchObject({
    items: [{ slug: "3" }],
    page: { hasMore: false },
  });
});

it("uses zoned half-open ranges and counts unparseable matches before paging", async () => {
  const client = await instance(true).connect();
  const upstream = vi.fn().mockResolvedValue(
    page(
      ...[undefined, 1704067200, 1704067201, 1704067202].map((created_at, i) => ({
        ...row(String(i)),
        created_at,
        updated_at: 1710000100 - i,
      })),
    ),
  );
  vi.stubGlobal("fetch", upstream);
  const args = {
    createdFrom: "2024-01-01T08:00:00+08:00",
    createdTo: "2024-01-01T00:00:02Z",
    sortBy: "updatedAt",
    order: "asc",
  };
  expect(await call(client, "list_notes", args)).toMatchObject({
    items: [{ slug: "2" }, { slug: "1" }],
    excludedInvalidTime: 1,
  });
  expect(
    await call(client, "search_notes", { ...args, query: "sample", updatedFrom: "2024-03-09T16:01:39Z" }),
  ).toMatchObject({ items: [{ slug: "1" }] });
  expect((await call(client, "list_notes", { ...args, createdTo: args.createdFrom })).error.code).toBe("BAD_REQUEST");
  expect(
    (await client.callTool({ name: "list_notes", arguments: { createdFrom: "2024-01-01T00:00:00" } })).isError,
  ).toBe(true);
});

it("returns only source metadata until a caller selects a memo", async () => {
  const client = await instance(true).connect();
  const upstream = vi.fn().mockResolvedValue(page(row("source")));
  vi.stubGlobal("fetch", upstream);
  for (const name of ["list_notes", "search_notes"]) {
    const args = name === "list_notes" ? {} : { query: "sample" };
    const { items } = await call(client, name, { ...args, projection: "metadata" });
    expect(items).toEqual([
      {
        slug: "source",
        tags: [],
        url: "https://v.flomoapp.com/mine/?memo_id=source",
        createdAt: "2024-03-09T16:00:00.000Z",
        updatedAt: "2024-03-09T16:01:40.000Z",
      },
    ]);
  }
  expect((await call(client, "get_note", { slug: "source" })).memo.content).toBe("sample");
  expect(upstream).toHaveBeenCalledOnce();
});

it("invalidates a legacy library client's cursor when rows change at the same sync time", async () => {
  const config = loadEnv({ FLOMO_AUTHORIZATION: "Bearer synthetic" });
  const shared = createFlomoClients(config);
  const legacy = Object.create(shared.readClient);
  legacy.currentItems = undefined;
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "legacy", version: "1" });
  clients.push(client);
  await createFlomoMcpServer(config, { ...shared, readClient: legacy }).connect(a);
  await client.connect(b);
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(page(row("a"), row("b")))
      .mockResolvedValueOnce(Response.json({ data: row("new") })),
  );
  const args = { ...historyScope, limit: 1 };
  const first = await call(client, "list_notes", args);
  await call(client, "create_note", { content: "sample" });
  expect(await call(client, "list_notes", { ...args, cursor: first.page.nextCursor })).toMatchObject({
    error: { code: "CURSOR_EXPIRED" },
  });
});

it("retries random selection when a complete snapshot replaces a partial view during a read", async () => {
  const config = loadEnv({});
  const shared = createFlomoClients(config);
  const first = "2026-01-01T00:00:00Z";
  let status = { synced: true, complete: false, syncedAt: first, totalCached: 1 };
  const readClient = Object.assign(shared.readClient, {
    currentItems: () => undefined,
    getSyncStatus: () => status,
    async listSynced() {
      const items = [
        {
          slug: status.complete ? "fresh" : "partial",
          content: "fixture",
          url: "",
          tags: [],
          createdAt: first,
          updatedAt: first,
        },
      ];
      await Promise.resolve();
      status = { ...status, complete: true, syncedAt: "2026-01-02T00:00:00Z" };
      return items;
    },
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "overlap", version: "1" });
  clients.push(client);
  await createFlomoMcpServer(config, { ...shared, readClient }).connect(a);
  await client.connect(b);
  expect(await call(client, "random_note", { refresh: false })).toMatchObject({
    memo: { slug: "fresh" },
    scope: { complete: true, syncedAt: "2026-01-02T00:00:00Z" },
  });
});

it("supports recent pagination when the library host exposes snapshot identity only for history", async () => {
  const config = loadEnv({ FLOMO_AUTHORIZATION: "Bearer synthetic" });
  const shared = createFlomoClients(config);
  const current = shared.readClient.currentItems!.bind(shared.readClient);
  shared.readClient.currentItems = (scope) => (scope === "recent_notes" ? undefined : current(scope));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "partial", version: "1" });
  clients.push(client);
  await createFlomoMcpServer(config, shared).connect(a);
  await client.connect(b);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page(row("a"), row("b"))));
  const first = await call(client, "list_notes", { limit: 1 });
  expect(await call(client, "list_notes", { limit: 1, cursor: first.page.nextCursor })).toMatchObject({
    items: [{ slug: "b" }],
    page: { hasMore: false },
  });
});

it("rejects sub-millisecond range bounds before looking up notes", async () => {
  const client = await instance(true).connect();
  const upstream = vi.fn().mockResolvedValue(page());
  vi.stubGlobal("fetch", upstream);
  const result = await client.callTool({ name: "list_notes", arguments: { createdTo: "2024-01-01T00:00:00.0001Z" } });
  expect(result.isError).toBe(true);
  expect(upstream).not.toHaveBeenCalled();
});

it("reports missing local credentials as not applied without contacting flomo", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "unconfigured", version: "1" });
  clients.push(client);
  await createFlomoMcpServer(loadEnv({})).connect(a);
  await client.connect(b);
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  expect(await call(client, "create_note", { content: "sample" })).toMatchObject({
    error: { code: "AUTH_EXPIRED", outcome: "not_applied", retryable: false },
  });
  expect(upstream).not.toHaveBeenCalled();
});

it("rechecks coverage if a legacy client switches to a partial snapshot during storage I/O", async () => {
  const config = loadEnv({});
  const shared = createFlomoClients(config);
  let complete = true;
  const readClient = Object.assign(shared.readClient, {
    currentItems: () => undefined,
    getSyncStatus: () => ({ synced: true, complete, totalCached: complete ? 2 : 1 }),
    async listSynced() {
      await Promise.resolve();
      complete = false;
      return [{ slug: "partial", content: "fixture", url: "", tags: [], createdAt: "", updatedAt: "" }];
    },
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "io", version: "1" });
  clients.push(client);
  await createFlomoMcpServer(config, { ...shared, readClient }).connect(a);
  await client.connect(b);
  expect(await call(client, "random_note", { refresh: false })).toMatchObject({
    memo: { slug: "partial" },
    scope: { complete: false },
  });
});

it.each(["https://example.org/memo", "https://", "https://user@flomoapp.com/memo", undefined])(
  "reports a locally rejected write URL as not applied",
  async (endpoint) => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "endpoint", version: "1" });
    clients.push(client);
    const config = loadEnv({
      FLOMO_AUTHORIZATION: "Bearer synthetic",
      FLOMO_WRITE_ENDPOINT: endpoint,
      FLOMO_BASE_URL: endpoint ? undefined : "https://user@flomoapp.com",
    });
    await createFlomoMcpServer(config).connect(a);
    await client.connect(b);
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    expect(await call(client, "create_note", { content: "sample" })).toMatchObject({
      error: { code: "BAD_REQUEST", outcome: "not_applied", retryable: false },
    });
    expect(upstream).not.toHaveBeenCalled();
  },
);

it("shares concurrent recent reads so both cursors remain usable", async () => {
  const app = instance(true);
  const a = await app.connect(),
    b = await app.connect();
  let ready!: () => void;
  const gate = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const upstream = vi.fn(async () => {
    await gate;
    return page(row("a"), row("b"));
  });
  vi.stubGlobal("fetch", upstream);
  const list = call(a, "list_notes", { limit: 1 });
  const search = call(b, "search_notes", { query: "sample", limit: 1 });
  await vi.waitFor(() => expect(upstream).toHaveBeenCalled());
  ready();
  const [first, second] = await Promise.all([list, search]);
  expect(upstream).toHaveBeenCalledOnce();
  expect((await call(a, "list_notes", { limit: 1, cursor: first.page.nextCursor })).items[0].slug).toBe("b");
  expect(
    (await call(b, "search_notes", { query: "sample", limit: 1, cursor: second.page.nextCursor })).items[0].slug,
  ).toBe("b");
});

it("reports invalid local headers as not applied without exposing their value", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "invalid-header", version: "1" });
  clients.push(client);
  const config = loadEnv({ FLOMO_AUTHORIZATION: "Bearer invalid\nexample" });
  await createFlomoMcpServer(config).connect(a);
  await client.connect(b);
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  const result = await call(client, "create_note", { content: "sample" });
  expect(result.error).toMatchObject({ code: "REMOTE_CHANGED", outcome: "not_applied", retryable: false });
  expect(JSON.stringify(result)).not.toContain("invalid");
  expect(upstream).not.toHaveBeenCalled();
});

it("filters numeric timestamps in seconds and milliseconds using the same units as sync", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      page({
        ...row("unix"),
        created_at: "1710000000001",
        updated_at: "1710000100",
      }),
    ),
  );
  expect(await call(client, "list_notes", { ...historyScope, updatedFrom: "2024-03-09T16:01:40Z" })).toMatchObject({
    items: [{ slug: "unix", createdAt: "2024-03-09T16:00:00.001Z", updatedAt: "2024-03-09T16:01:40.000Z" }],
  });
});

it("uses the custom history lookup when only recent items have a snapshot", async () => {
  const config = loadEnv({});
  const shared = createFlomoClients(config);
  const readClient = Object.assign(shared.readClient, {
    currentItems: (scope: string) => (scope === "recent_notes" ? [] : undefined),
    getSyncStatus: () => ({ synced: true, complete: true, totalCached: 1, syncedAt: new Date().toISOString() }),
    listSynced: async () => [],
    getSyncedBySlug: async (slug: string) => ({
      slug: slug.toLowerCase(),
      html: "<p>source</p>",
      content: "source",
      tags: [],
      url: "",
      createdAt: "",
      updatedAt: "",
    }),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "detail", version: "1" });
  clients.push(client);
  await createFlomoMcpServer(config, { ...shared, readClient }).connect(a);
  await client.connect(b);
  expect(await call(client, "get_note", { ...historyScope, slug: "DETAIL", includeHtml: true })).toMatchObject({
    memo: { html: "<p>source</p>" },
  });
});

it.each([1, 2])("rejects a full-page cursor cycle with a budget of %i pages", async (maxPages) => {
  const client = await instance(true).connect();
  const upstream = vi
    .fn()
    .mockResolvedValueOnce(page(row("original")))
    .mockResolvedValueOnce(page(row("other")))
    .mockResolvedValueOnce(page(row("original")));
  vi.stubGlobal("fetch", upstream);
  await call(client, "sync_notes");
  if (maxPages === 1) await call(client, "sync_notes", { pageSize: 1, maxPages });
  expect(await call(client, "sync_notes", { pageSize: 1, maxPages })).toMatchObject({
    error: { code: "PARSER_FAILED" },
  });
  expect(await call(client, "get_sync_status")).toMatchObject(
    maxPages === 1 ? { complete: false, totalCached: 2 } : { complete: true, totalCached: 1 },
  );
});

it("does not substitute createdAt when a malformed update time falls in a filter", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(page({ ...row("invalid"), updated_at: "99999999999999999" })));
  expect(
    await call(client, "list_notes", { updatedFrom: "2024-03-09T00:00:00Z", updatedTo: "2024-03-10T00:00:00Z" }),
  ).toMatchObject({ items: [], excludedInvalidTime: 1 });
});

it("excludes impossible calendar dates instead of rolling them into the next month", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        page(
          { ...row("invalid"), updated_at: "2024-02-30 12:00:00" },
          { ...row("loose"), updated_at: "2024-2-30 12:00:00 GMT" },
          { ...row("offset"), updated_at: "2024-02-30T12:00:00Z" },
          { ...row("leap"), updated_at: "2024-02-29T12:00:00Z" },
        ),
      ),
  );
  expect(
    await call(client, "list_notes", { updatedFrom: "2024-02-29T00:00:00Z", updatedTo: "2024-03-02T00:00:00Z" }),
  ).toMatchObject({ items: [{ slug: "leap" }], excludedInvalidTime: 3 });
});

it.each([true, false])("respects host filtering with explicit opt-out %s", async (explicit) => {
  const config = loadEnv({});
  const shared = createFlomoClients(config);
  const raw = vi.fn(async () => [
    { slug: "private", content: "hidden", url: "", tags: [], createdAt: "", updatedAt: "" },
  ]);
  const readClient = Object.assign(shared.readClient, {
    ...(explicit ? { supportsSnapshotQueries: () => false } : {}),
    list: async () => [],
    search: async () => [],
    searchSynced: async () => [],
    getRecentBatch: raw,
    listSynced: raw,
    getSyncStatus: () => ({ synced: true, complete: true, syncedAt: new Date().toISOString(), totalCached: 1 }),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "restricted", version: "1" });
  clients.push(client);
  await createFlomoMcpServer(config, { ...shared, readClient }).connect(a);
  await client.connect(b);
  expect(await call(client, "list_notes")).toMatchObject({ items: [] });
  for (const args of [{ projection: "full" }, historyScope, { tags: ["test"] }]) {
    expect(await call(client, "list_notes", args)).toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
  }
  expect(await call(client, "search_notes", { query: "hidden", projection: "metadata" })).toMatchObject({ ok: false });
  expect(raw).not.toHaveBeenCalled();
});

it("never skips notes silently after a library user mutates the recent batch", async () => {
  const app = instance(true);
  const client = await app.connect();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page(row("a"), row("b"), row("c"))));
  const first = await call(client, "list_notes", { limit: 1 });
  const batch = await app.readClient.getRecentBatch();
  batch.shift();
  const next = await call(client, "list_notes", { limit: 1, cursor: first.page.nextCursor });
  expect(next).toMatchObject({ ok: false, error: { code: "CURSOR_EXPIRED" } });
});

it("checks custom snapshot calendar dates before filtering", async () => {
  const app = instance(true);
  app.readClient.supportsSnapshotQueries = () => true;
  app.readClient.getRecentBatch = async () => [
    { slug: "invalid", content: "fixture", url: "", tags: [], createdAt: "2023-02-29T12:00:00Z", updatedAt: "" },
  ];
  expect(await call(await app.connect(), "list_notes", { createdFrom: "2023-03-01T00:00:00Z" })).toMatchObject({
    items: [],
    excludedInvalidTime: 1,
  });
});

it("checks the cursor after queued mutations and before slicing", async () => {
  const app = instance(true);
  const client = await app.connect();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page(row("a"), row("b"), row("c"))));
  const first = await call(client, "list_notes", { limit: 1 });
  const batch = await app.readClient.getRecentBatch();
  app.readClient.currentItems = () => {
    queueMicrotask(() => batch.shift());
    return batch;
  };
  expect(await call(client, "list_notes", { limit: 1, cursor: first.page.nextCursor })).toMatchObject({
    error: { code: "CURSOR_EXPIRED" },
  });
});

it("rejects replacement between cursor lookup and slicing even with identical contents", async () => {
  const app = instance(true);
  const client = await app.connect();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page(row("a"), row("b"))));
  const first = await call(client, "list_notes", { limit: 1 });
  let batch = await app.readClient.getRecentBatch();
  app.readClient.currentItems = () => {
    queueMicrotask(() => {
      batch = [...batch];
    });
    return batch;
  };
  expect(await call(client, "list_notes", { limit: 1, cursor: first.page.nextCursor })).toMatchObject({
    error: { code: "CURSOR_EXPIRED" },
  });
});

it("accepts midnight at the end of a year but rejects a nonzero fraction at 24:00", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        page(
          { ...row("midnight"), updated_at: "2024-12-31T24:00:00Z" },
          { ...row("bad"), updated_at: "2024-12-31T24:00:00.0001Z" },
        ),
      ),
  );
  expect(await call(client, "list_notes", { updatedFrom: "2025-01-01T00:00:00Z" })).toMatchObject({
    items: [{ slug: "midnight", updatedAt: "2025-01-01T00:00:00.000Z" }],
    excludedInvalidTime: 1,
  });
});

it("keeps offline host lookups available before any successful sync", async () => {
  const app = instance(true);
  const memo = { slug: "local", content: "import", tags: [], url: "", createdAt: "", updatedAt: "" };
  const syncAll = vi.fn().mockRejectedValue(new Error("offline"));
  Object.assign(app.readClient, {
    supportsSnapshotQueries: () => false,
    syncAll,
    searchSynced: async () => [memo],
    listSynced: async () => [memo],
    getSyncedBySlug: async () => memo,
  });
  const client = await app.connect();
  expect(await call(client, "search_notes", { ...historyScope, query: "import" })).toMatchObject({ items: [memo] });
  expect(await call(client, "get_note", { ...historyScope, slug: "local" })).toMatchObject({ memo });
  expect(await call(client, "list_tags", historyScope)).toMatchObject({ memoCount: 1 });
  expect(syncAll).not.toHaveBeenCalled();
});

it.each(["complete", "slug", "time"])(
  "expires history cursors when only %s changes without a sync timestamp",
  async (change) => {
    const app = instance(true);
    const status = {
      synced: true,
      complete: false,
      totalCached: 2,
      nextCursor: { latestSlug: "a", latestUpdatedAt: 1 },
    };
    Object.assign(app.readClient, {
      supportsSnapshotQueries: () => true,
      currentItems: undefined,
      getSyncStatus: () => status,
      syncAll: async () => status,
      listSynced: async () =>
        ["a", "b"].map((slug) => ({ slug, content: "import", tags: [], url: "", createdAt: "", updatedAt: "" })),
    });
    const client = await app.connect();
    const args = { ...historyScope, limit: 1 };
    const first = await call(client, "list_notes", args);
    if (change === "complete") status.complete = true;
    if (change === "slug") status.nextCursor.latestSlug = "b";
    if (change === "time") status.nextCursor.latestUpdatedAt++;
    expect(await call(client, "list_notes", { ...args, cursor: first.page.nextCursor })).toMatchObject({
      error: { code: "CURSOR_EXPIRED" },
    });
  },
);

it("does not infer missing update times from creation dates", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page({ ...row("created"), updated_at: undefined })));
  expect(await call(client, "list_notes", { projection: "metadata" })).toMatchObject({
    items: [{ slug: "created", updatedAt: "" }],
  });
  expect(await call(client, "list_notes", { updatedFrom: "2024-01-01T00:00:00Z" })).toMatchObject({
    items: [],
    excludedInvalidTime: 1,
  });
});

it("rejects an out-of-range full page cursor before requesting another page", async () => {
  const client = await instance(true).connect();
  const upstream = vi
    .fn()
    .mockResolvedValueOnce(page({ ...row("bad"), updated_at: 1e18 }))
    .mockResolvedValueOnce(page());
  vi.stubGlobal("fetch", upstream);
  expect(await call(client, "sync_notes", { pageSize: 1 })).toMatchObject({ error: { code: "PARSER_FAILED" } });
  expect(upstream).toHaveBeenCalledOnce();
});

it("binds recent cursors to the host snapshot even when the batch is a copy", async () => {
  const app = instance(true);
  let batch = ["a", "b"].map((slug) => ({ slug, content: "import", tags: [], url: "", createdAt: "", updatedAt: "" }));
  Object.assign(app.readClient, {
    supportsSnapshotQueries: () => true,
    currentItems: () => batch,
    getRecentBatch: async () => [...batch],
  });
  const client = await app.connect();
  const first = await call(client, "list_notes", { limit: 1 });
  const next = { limit: 1, cursor: first.page.nextCursor };
  expect(await call(client, "list_notes", next)).toMatchObject({ items: [{ slug: "b" }] });
  batch = [...batch];
  expect(await call(client, "list_notes", next)).toMatchObject({ error: { code: "CURSOR_EXPIRED" } });
});

it("keeps a standalone local detail override independent of web sync", async () => {
  const app = instance(true);
  const memo = { slug: "local", content: "fixture", tags: [], url: "", createdAt: "", updatedAt: "" };
  app.readClient.getSyncedBySlug = async () => memo;
  const client = await app.connect();
  const upstream = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", upstream);
  expect(await call(client, "get_note", { ...historyScope, slug: "local" })).toMatchObject({ memo });
  expect(upstream).not.toHaveBeenCalled();
});

it("accepts standard HTTP dates without accepting calendar rollover", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        page(
          { ...row("valid"), updated_at: "Mon, 01 Jan 2024 00:00:00 GMT" },
          { ...row("invalid"), updated_at: "Fri, 30 Feb 2024 00:00:00 GMT" },
        ),
      ),
  );
  expect(await call(client, "list_notes", { updatedFrom: "2024-01-01T00:00:00Z" })).toMatchObject({
    items: [{ slug: "valid", updatedAt: "2024-01-01T00:00:00.000Z" }],
    excludedInvalidTime: 1,
  });
});

it("accepts a space before a numeric offset while validating the local date", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        page(
          { ...row("valid"), updated_at: "2024-01-01 12:00:00 +08:00" },
          { ...row("invalid"), updated_at: "2024-02-30 12:00:00 +08:00" },
        ),
      ),
  );
  expect(await call(client, "list_notes", { updatedFrom: "2024-01-01T00:00:00Z" })).toMatchObject({
    items: [{ slug: "valid", updatedAt: "2024-01-01T04:00:00.000Z" }],
    excludedInvalidTime: 1,
  });
});

it("does not issue cursors to concurrent readers invalidated during creation", async () => {
  const app = instance(false);
  const a = await app.connect(),
    b = await app.connect();
  let finish!: (response: Response) => void;
  const upstream = vi
    .fn()
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(Response.json({ data: row("created") }));
  vi.stubGlobal("fetch", upstream);
  const reads = [call(a, "list_notes", { limit: 1 }), call(b, "list_notes", { limit: 1 })];
  await vi.waitFor(() => expect(upstream).toHaveBeenCalledOnce());
  expect(await call(a, "create_note", { content: "created" })).toMatchObject({ ok: true });
  finish(page(row("old"), row("older")));
  for (const result of await Promise.all(reads)) expect(result).toMatchObject({ error: { code: "REMOTE_CHANGED" } });
});

it("accepts GMT wall times and ISO midnight query bounds", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        page(
          { ...row("valid"), updated_at: "2024-02-29 12:00:00 GMT" },
          { ...row("invalid"), updated_at: "2024-02-30 12:00:00 GMT" },
          { ...row("end"), updated_at: "2025-01-01T00:00:00Z" },
        ),
      ),
  );
  expect(await call(client, "list_notes", { updatedTo: "2024-12-31T24:00:00Z" })).toMatchObject({
    items: [{ slug: "valid" }],
    excludedInvalidTime: 1,
  });
});

it.each([1, 2])("rejects a replaced first history snapshot with limit %i", async (limit) => {
  const app = instance(true);
  const client = await app.connect();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page(row("a"), row("b"))));
  await call(client, "sync_notes");
  let batch = await app.readClient.listSynced();
  app.readClient.currentItems = () => {
    queueMicrotask(() => {
      batch = [...batch];
    });
    return batch;
  };
  expect(await call(client, "list_notes", { ...historyScope, limit })).toMatchObject({
    error: { code: "REMOTE_CHANGED" },
  });
});

it("validates RFC dates before applying numeric offsets", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        page(
          { ...row("valid"), updated_at: "Mon, 01 Jan 2024 08:00:00 +0800" },
          { ...row("invalid"), updated_at: "Fri, 30 Feb 2024 08:00:00 +0800" },
        ),
      ),
  );
  expect(await call(client, "list_notes", { updatedFrom: "2024-01-01T00:00:00Z" })).toMatchObject({
    items: [{ slug: "valid", updatedAt: "2024-01-01T00:00:00.000Z" }],
    excludedInvalidTime: 1,
  });
});

it("rejects a cache hit invalidated before the snapshot lookup", async () => {
  const app = instance(false);
  const client = await app.connect();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page(row("a"), row("b"))));
  const reader = app.readClient;
  const batch = await reader.getRecentBatch();
  const get = reader.getRecentBatch.bind(reader);
  const { BearerFlomoReadClient } = await import("../src/clients/flomoReadClient.js");
  if (!(reader instanceof BearerFlomoReadClient)) throw new Error("Expected built-in client");
  reader.supportsSnapshotQueries = () => true;
  reader.getRecentBatch = async () => {
    const hit = await get();
    reader.recordCreated({ ...batch[0], slug: "created" });
    return hit;
  };
  expect(await call(client, "list_notes", { limit: 1 })).toMatchObject({ error: { code: "REMOTE_CHANGED" } });
});

it("parses UTC suffixes on sync page boundaries", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(page({ ...row("utc"), updated_at: "2024-03-10 00:00:00 UTC" }))
      .mockResolvedValueOnce(page()),
  );
  expect(await call(client, "sync_notes", { pageSize: 1 })).toMatchObject({ complete: true });
});

it("expires recent metadata cursors before detail reads would refresh the cache", async () => {
  const client = await instance(true).connect();
  const upstream = vi.fn().mockResolvedValueOnce(page(row("a"), row("b")));
  vi.stubGlobal("fetch", upstream);
  const args = { projection: "metadata", limit: 1 };
  const first = await call(client, "list_notes", args);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 46000);
  try {
    expect(await call(client, "list_notes", { ...args, cursor: first.page.nextCursor })).toMatchObject({
      error: { code: "CURSOR_EXPIRED" },
    });
    expect(upstream).toHaveBeenCalledOnce();
  } finally {
    now.mockRestore();
  }
});

it("rejects a mutated resume position after page two with stable snapshot identity", async () => {
  const app = instance(true);
  const client = await app.connect();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page(row("a"), row("b"), row("c"))));
  await call(client, "sync_notes");
  const status = {
    ...app.readClient.getSyncStatus(),
    complete: false,
    nextCursor: { latestSlug: "a", latestUpdatedAt: 1 },
  };
  app.readClient.getSyncStatus = () => status;
  const args = { ...historyScope, limit: 1 };
  const first = await call(client, "list_notes", args);
  const second = await call(client, "list_notes", { ...args, cursor: first.page.nextCursor });
  status.nextCursor.latestSlug = "z";
  expect(await call(client, "list_notes", { ...args, cursor: second.page.nextCursor })).toMatchObject({
    error: { code: "CURSOR_EXPIRED" },
  });
});

it("marks rate-limited history refreshes retryable on cache fallback", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(page(row("a")))
      .mockResolvedValueOnce(new Response("", { status: 429 })),
  );
  await call(client, "sync_notes");
  expect(await call(client, "random_note", { refresh: true })).toMatchObject({
    refresh: { error: { code: "RATE_LIMITED", retryable: true } },
  });
});

it("expires a recent cursor before rereading from a host without snapshot identity", async () => {
  const app = instance(true);
  app.readClient.currentItems = undefined;
  const client = await app.connect();
  const upstream = vi.fn().mockImplementation(() => page(row("a"), row("b")));
  vi.stubGlobal("fetch", upstream);
  const first = await call(client, "list_notes", { limit: 1 });
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 46000);
  try {
    expect(await call(client, "list_notes", { limit: 1, cursor: first.page.nextCursor })).toMatchObject({
      error: { code: "CURSOR_EXPIRED" },
    });
    expect(upstream).toHaveBeenCalledOnce();
  } finally {
    now.mockRestore();
  }
});

it("accepts Date.toString output for sync positions", async () => {
  const client = await instance(true).connect();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        page({ ...row("js"), updated_at: "Mon Jan 01 2024 08:00:00 GMT+0800 (China Standard Time)" }),
      )
      .mockResolvedValueOnce(page()),
  );
  expect(await call(client, "sync_notes", { pageSize: 1 })).toMatchObject({ complete: true });
});

it("preserves authentication errors if local storage is also unavailable", async () => {
  const app = instance(true);
  app.readClient.getSyncStatus = () => ({ synced: true, totalCached: 1, complete: true });
  app.readClient.listSynced = async () => {
    throw new Error("storage unavailable");
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("", { status: 401 })));
  expect(await call(await app.connect(), "random_note", { refresh: true })).toMatchObject({
    error: { code: "AUTH_EXPIRED" },
  });
});
