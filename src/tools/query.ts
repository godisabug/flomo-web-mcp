import { matchingMemos, sortMemosByCreatedAtDesc } from "../clients/flomoReadClient.js";
import type { FlomoReadClient, NotesScopeSource } from "../types/flomo.js";
import { allSyncedNotesScope, recentNotesScope, toPublicMemos } from "./common.js";

interface Query {
  scope?: NotesScopeSource;
  limit?: number;
  query?: string;
}

export async function queryNotes(client: FlomoReadClient, args: Query) {
  const history = args.scope === "all_synced_notes";
  const { complete, syncedAt } = client.getSyncStatus();
  const items = history ? await client.listSynced() : await client.getRecentBatch();
  const matches = args.query === undefined ? sortMemosByCreatedAtDesc(items) : matchingMemos(items, args.query);
  const limit = args.limit ?? 20;
  return {
    ok: true,
    items: toPublicMemos(matches.slice(0, limit)),
    scope: history ? allSyncedNotesScope(complete, syncedAt) : recentNotesScope(),
    page: { hasMore: matches.length > limit },
  };
}
