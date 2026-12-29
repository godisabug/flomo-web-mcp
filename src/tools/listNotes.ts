import { queryFields, queryNotes } from "./query.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { FlomoReadClient } from "../types/flomo.js";
import { readOnlyToolAnnotations, runJsonTool } from "./common.js";

export function registerListNotesTool(server: McpServer, readClient: FlomoReadClient): void {
  server.registerTool(
    "list_notes",
    {
      title: "List flomo notes",
      description: "List notes newest first. For a quick weekly overview use createdFrom/createdTo with local offsets, recent_notes and auto. Recent results may omit notes. For exhaustive requests use all_synced_notes and full. Follow page.nextCursor, check scope.complete, refresh and excludedInvalidTime before claiming coverage.",
      inputSchema: {
        ...queryFields,
      },
      annotations: readOnlyToolAnnotations,
    },
    async (args) => runJsonTool(() => queryNotes(readClient, args)),
  );
}
