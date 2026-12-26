import { loadHistory } from "./history.js";
import { matchingMemos, sortMemosByCreatedAtDesc } from "../clients/flomoReadClient.js";
import type { FlomoReadClient, NotesScopeSource } from "../types/flomo.js";
import { allSyncedNotesScope, recentNotesScope, toPublicMemos } from "./common.js";

interface Query {
  scope?: NotesScopeSource;
  limit?: number;
  query?: string;
}

export async function queryNotes(client: FlomoReadClient, args: Query) {
  const history = args.scope === "all_synced_notes" ? await loadHistory(client) : undefined;
  const items = history?.items ?? await client.getRecentBatch();
  const matches = args.query === undefined ? sortMemosByCreatedAtDesc(items) : matchingMemos(items, args.query);
  const limit = args.limit ?? 20;
  return {
    ok: true,
    items: toPublicMemos(matches.slice(0, limit)),
    refresh: history?.refresh,
    scope: history ? allSyncedNotesScope(history.status.complete, history.status.syncedAt) : recentNotesScope(),
    page: { hasMore: matches.length > limit },
  };
}
