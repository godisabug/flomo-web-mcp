import { queryFields, queryNotes } from "./query.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { FlomoReadClient } from "../types/flomo.js";
import { readOnlyToolAnnotations, runJsonTool } from "./common.js";

export function registerSearchNotesTool(server: McpServer, readClient: FlomoReadClient): void {
  server.registerTool(
    "search_notes",
    {
      title: "Search flomo notes",
      description: "Search full text and tags in recent notes by default. For large results auto shows matching excerpts. Follow page.nextCursor and check scope.complete. For exhaustive summaries use all_synced_notes and full.",
      inputSchema: {
        query: z.string().min(1).describe("Case-insensitive keyword matched against memo content and tags."),
        ...queryFields,
      },
      annotations: readOnlyToolAnnotations,
    },
    async (args) => runJsonTool(() => queryNotes(readClient, args)),
  );
}
