import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import * as lib from "../src/lib.js";
import type { EnvConfig, FlomoClients, FlomoReadClient } from "../src/lib.js";

describe("library entry point", () => {
  it("exports the server factory, the client factory and the config loader", () => {
    expect(typeof lib.createFlomoMcpServer).toBe("function");
    expect(typeof lib.createFlomoClients).toBe("function");
    expect(typeof lib.loadEnv).toBe("function");
    expect(lib.packageInfo.name).toBe("flomo-web-mcp");
  });

  it("lets several servers share one set of flomo clients", async () => {
    const list = vi.fn(async () => []);
    const readClient = {
      list: async () => [],
      search: async () => [],
      getBySlug: async () => null,
      getRecentBatch: list,
      syncAll: async () => {
        throw new Error("not used");
      },
      searchSynced: async () => [],
      listSynced: async () => [],
      getSyncedBySlug: async () => null,
      getSyncStatus: () => ({ synced: false, totalCached: 0, complete: false }),
    } satisfies FlomoReadClient;
    const clients: FlomoClients = {
      readClient,
      writeClient: {
        create: async () => {
          throw new Error("not used");
        },
      },
    };

    for (const name of ["first", "second"]) {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = lib.createFlomoMcpServer(makeConfig(), clients);
      const client = new Client({ name: `flomo-web-mcp-lib-${name}`, version: "0.0.0" });
      try {
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        await client.callTool({ name: "list_notes", arguments: {} });
      } finally {
        await client.close();
        await server.close();
      }
    }

    expect(list).toHaveBeenCalledTimes(2);
  });
});

function makeConfig(): EnvConfig {
  return {
    userAgent: "test-agent",
    baseUrl: "https://flomoapp.com",
    webBaseUrl: "https://v.flomoapp.com",
    timezone: "Asia/Shanghai",
    logLevel: "info",
  };
}
