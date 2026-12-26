import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { selectRandomMemo, type RandomSource } from "../randomMemo.js";
import type { FlomoReadClient } from "../types/flomo.js";
import { loadHistory } from "./history.js";
import { allSyncedNotesScope, readOnlyToolAnnotations, runJsonTool, toPublicMemo } from "./common.js";

export function registerRandomNoteTool(
  server: McpServer,
  readClient: FlomoReadClient,
  rng: RandomSource = Math.random,
  now: () => number = Date.now,
): void {
  server.registerTool(
    "random_note",
    {
      title: "Random flomo note",
      description:
        "Select one random flomo memo from the all-notes session cache, syncing first when the cache is missing or older than 10 minutes. Supports tag filters and falls back to the cache if a sync fails.",
      inputSchema: {
        tags: z
          .array(z.string())
          .optional()
          .describe("Only pick memos with any of these tags. A parent tag also matches its child tags."),
        excludeTags: z
          .array(z.string())
          .optional()
          .describe("Never pick memos with any of these tags. Takes precedence over tags."),
        refresh: z
          .boolean()
          .optional()
          .describe(
            "true forces a re-sync before picking; false always reuses the session cache. Default: sync only when the cache is missing or older than 10 minutes.",
          ),
      },
      annotations: readOnlyToolAnnotations,
    },
    async ({ tags, excludeTags, refresh }) =>
      runJsonTool(async () => {
        const source = await loadHistory(readClient, { force: refresh, now: now() });
        const selection = selectRandomMemo(source.items, { tags, excludeTags }, rng);
        return {
          ok: true,
          ...selection,
          memo: selection.memo && toPublicMemo(selection.memo),
          refresh: source.refresh,
          scope: allSyncedNotesScope(source.status.complete, source.status.syncedAt),
        };
      }),
  );
}
