import { queryFields, queryNotes } from "./query.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { FlomoReadClient } from "../types/flomo.js";
import { readOnlyToolAnnotations, runJsonTool } from "./common.js";

export function registerListNotesTool(server: McpServer, readClient: FlomoReadClient): void {
  server.registerTool(
    "list_notes",
    {
      title: "List flomo notes",
      description: "List recent notes or synced history, newest first.",
      inputSchema: {
        ...queryFields,
      },
      annotations: readOnlyToolAnnotations,
    },
    async (args) => runJsonTool(() => queryNotes(readClient, args)),
  );
}
