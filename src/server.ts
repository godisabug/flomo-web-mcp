import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Implementation } from "@modelcontextprotocol/sdk/types.js";
import type { EnvConfig } from "./config/env.js";
import { FlomoHttpClient } from "./clients/http.js";
import { BearerFlomoReadClient } from "./clients/flomoReadClient.js";
import { BearerFlomoWriteClient } from "./clients/flomoWriteClient.js";
import { registerCreateNoteTool } from "./tools/createNote.js";
import { registerGetNoteTool } from "./tools/getNote.js";
import { jsonToolResponse } from "./tools/common.js";
import { enableSelectionCache } from "./tools/query.js";
import { registerListNotesTool } from "./tools/listNotes.js";
import { registerListTagsTool } from "./tools/listTags.js";
import { registerRandomNoteTool } from "./tools/randomNote.js";
import { registerSearchNotesTool } from "./tools/searchNotes.js";
import { registerSyncNotesTool } from "./tools/syncNotes.js";
import { packageInfo } from "./packageInfo.js";
import type { FlomoReadClient, FlomoWriteClient } from "./types/flomo.js";

/** The flomo clients behind the tools. The read client holds the Session Sync Cache. */
export interface FlomoClients {
  readClient: FlomoReadClient;
  writeClient: FlomoWriteClient;
}

export function createFlomoClients(config: EnvConfig): FlomoClients {
  const httpClient = new FlomoHttpClient(config);
  const readClient = new BearerFlomoReadClient(config, httpClient);
  const writeClient = new BearerFlomoWriteClient(config, httpClient, (memo) => readClient.recordCreated(memo));
  return { readClient, writeClient };
}

// Internal factory for adapters that never expose mutable batches to library callers.
export function createServerClients(config: EnvConfig): FlomoClients {
  const clients = createFlomoClients(config);
  enableSelectionCache(clients.readClient);
  return clients;
}

/**
 * Creates an MCP server with all flomo tools. Pass the same `clients` to several servers to let
 * them share one Session Sync Cache, for example one server per HTTP session.
 */
export function createFlomoMcpServer(
  config: EnvConfig,
  clients: FlomoClients = createServerClients(config),
  display?: Pick<Implementation, "title" | "icons">,
): McpServer {
  const server = new McpServer({
    ...display,
    name: packageInfo.name,
    version: packageInfo.version,
  });

  const { readClient, writeClient } = clients;

  server.registerTool(
    "ping",
    {
      title: "Ping flomo MCP server",
      description: "Check whether the flomo MCP server is reachable.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () =>
      jsonToolResponse({
        ok: true,
        name: packageInfo.name,
        version: packageInfo.version,
      }),
  );

  if (!config.readOnly) registerCreateNoteTool(server, writeClient);
  registerListNotesTool(server, readClient);
  server.registerTool(
    "get_sync_status",
    {
      title: "Local sync status",
      description: "Inspect the last committed snapshot and running sync without contacting flomo or exposing notes.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const { synced, totalCached, complete, syncedAt } = readClient.getSyncStatus();
      return jsonToolResponse({
        ok: true,
        synced,
        totalCached,
        complete,
        syncedAt,
        syncing: readClient.isSyncing?.() ?? false,
      });
    },
  );
  registerSyncNotesTool(server, readClient, config.syncPageLimit);
  registerRandomNoteTool(server, readClient);
  registerSearchNotesTool(server, readClient);
  registerListTagsTool(server, readClient);
  registerGetNoteTool(server, readClient);

  return server;
}
