import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { FlomoReadClient } from "../types/flomo.js";
import { allSyncedNotesScope, readOnlyToolAnnotations, runJsonTool } from "./common.js";

export function registerSyncNotesTool(server: McpServer, readClient: FlomoReadClient, pageLimit?: number): void {
  server.registerTool(
    "sync_notes",
    {
      title: "Sync all flomo notes",
      description:
        'Sync flomo notes into a local all-notes cache without returning note contents. After the first sync, only changes since the last sync are fetched. Query the cache afterwards with scope "all_synced_notes".',
      inputSchema: {
        pageSize: z.number().int().positive().max(200).optional().describe("Notes per request (1-200, default 200)."),
        maxPages: z
          .number()
          .int()
          .positive()
          .max(100)
          .optional()
          .describe(pageLimit === undefined
            ? "Maximum number of pages to fetch (1-100, default 50). complete is false if the limit is hit."
            : `Fetch up to this many pages, capped at ${pageLimit} per call. Repeat when complete is false.`),
        full: z
          .boolean()
          .optional()
          .describe("Discard the session cache and sync all notes from the beginning (default false)."),
      },
      annotations: readOnlyToolAnnotations,
    },
    async ({ pageSize, maxPages, full }) =>
      runJsonTool(async () => {
        const result = await readClient.syncAll({ pageSize, maxPages, full });
        return {
          ok: true,
          ...result,
          stopReason: result.stopReason ?? (result.complete ? "end" : "max_pages"),
          scope: allSyncedNotesScope(result.complete, result.syncedAt),
        };
      }),
  );
}
