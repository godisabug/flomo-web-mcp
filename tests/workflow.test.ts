import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it, vi } from "vitest";
import { createFlomoClients, createFlomoMcpServer, loadEnv } from "../src/lib.js";

const clients: Client[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(clients.splice(0).map(client => client.close()));
});

function instance(readOnly?: boolean) {
  const config = { ...loadEnv({ FLOMO_AUTHORIZATION: "Bearer synthetic" }), readOnly };
  const shared = createFlomoClients(config);
  return {
    ...shared,
    async connect() {
      const [a,b] = InMemoryTransport.createLinkedPair();
      const client = new Client({name:"test", version:"1"});
      clients.push(client);
      await createFlomoMcpServer(config, shared).connect(a);
      await client.connect(b);
      return client;
    }
  };
}

async function call(client: Client, name: string, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  return JSON.parse((result.content as {text:string}[])[0].text);
}

function row(slug: string) {
  return { slug, content: "<p>sample</p>", updated_at: 1710000100, created_at: 1710000000 };
}
const page = (...data: unknown[]) => Response.json({data});
const historyScope = {scope:"all_synced_notes"};

it("shares overlapping syncs and keeps another session's creation", async () => {
  const app = instance(false);
  const a = await app.connect(), b = await app.connect();
  let finish!: (value: Response) => void;
  const upstream = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({data:row("new")}));
  vi.stubGlobal("fetch", upstream);
  const first = call(a,"sync_notes");
  await vi.waitFor(() => expect(upstream).toHaveBeenCalledOnce());
  const second = call(b,"sync_notes");
  expect(await call(b,"create_note",{content:"sample"})).toMatchObject({ok:true});
  finish(page(row("old")));
  expect(await first).toMatchObject({complete:true,totalCached:2});
  expect(await second).toEqual(await first);
  expect((await call(a,"search_notes",{...historyScope,query:"sample"})).items).toHaveLength(2);
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("blocks stale MCP and library writes before sending any request", async () => {
  expect(loadEnv({FLOMO_READ_ONLY:"true"}).readOnly).toBe(true);
  expect(loadEnv({FLOMO_READ_ONLY:"false"}).readOnly).toBe(false);
  expect(loadEnv({}).readOnly).toBeUndefined();
  expect(() => loadEnv({FLOMO_READ_ONLY:"yes"})).toThrow();
  const upstream = vi.fn();
  vi.stubGlobal("fetch",upstream);
  const app = instance(true);
  const client = await app.connect();
  expect((await client.listTools()).tools.map(t=>t.name)).not.toContain("create_note");
  expect((await client.callTool({name:"create_note",arguments:{content:"hello"}})).isError).toBe(true);
  await expect(app.writeClient.create({content:"hello"})).rejects.toMatchObject({code:"BAD_REQUEST"});
  expect(upstream).not.toHaveBeenCalled();
});

it("never retries an ambiguous create after losing its response", async () => {
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (_url:string, request:RequestInit) => {
    writes.push(request.method!);
    throw new TypeError("response lost");
  });
  const client = await instance().connect();
  expect((await call(client,"create_note",{content:"memo"})).error)
    .toMatchObject({code:"REMOTE_CHANGED",outcome:"unknown",retryable:false});
  expect((await call(client,"create_note",{content:"  "})).error)
    .toMatchObject({code:"BAD_REQUEST",outcome:"not_applied",retryable:false});
  expect(writes).toEqual(["PUT"]);
});
