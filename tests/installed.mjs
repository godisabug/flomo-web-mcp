import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createFlomoClients, loadEnv } from "flomo-web-mcp";

const tools = ["get_note", "get_sync_status", "list_notes", "list_tags", "ping", "random_note", "search_notes", "sync_notes"];
let reads = 0, writes = 0;
const upstream = createServer((req, res) => {
  if (req.method === "GET") reads++;
  else writes++;
  res.end(JSON.stringify({ data: [{ slug: "installed", content: "fixture #sample", updated_at: 1710000000 }] }));
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");

try {
  for (const mode of ["true", "false", undefined]) {
    const env = {
      FLOMO_BASE_URL: "http://127.0.0.1:" + upstream.address().port,
      FLOMO_AUTHORIZATION: "Bearer synthetic",
      ...(mode ? { FLOMO_READ_ONLY: mode } : {}),
      LOG_LEVEL: "error",
    };
    const client = new Client({ name: "installed", version: "1" });
    try {
      await client.connect(new StdioClientTransport({
        command: resolve("node_modules/.bin/flomo-web-mcp"), env,
      }));
      const names = (await client.listTools()).tools.map(t => t.name).sort();
      assert.deepEqual(names, mode === "true" ? tools : ["create_note", ...tools]);
      if (mode !== "true") continue;
      const call = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        assert.ok(!result.isError, name);
        return JSON.parse(result.content[0].text);
      };
      const denied = await client.callTool({ name: "create_note", arguments: { content: "fixture" } });
      assert.equal(denied.isError, true);
      await assert.rejects(createFlomoClients(loadEnv(env)).writeClient.create({ content: "fixture" }), { code: "BAD_REQUEST" });
      assert.equal((await call("get_sync_status")).synced, false);
      assert.equal(reads + writes, 0);
      const scope = "all_synced_notes";
      assert.equal((await call("search_notes", { scope, query: "fixture" })).items[0].slug, "installed");
      assert.equal(reads, 1);
      await call("ping");
      await call("list_notes", { scope });
      await call("list_tags", { scope });
      await call("get_note", { scope, slug: "installed" });
      await call("random_note", { refresh: false });
      await call("sync_notes");
    } finally {
      await client.close();
    }
  }
  assert.equal(writes, 0);
  console.log("Installed package passed (8/9/9 tools, zero writes)");
} finally {
  upstream.close();
}
