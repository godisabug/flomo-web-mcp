import type { Memo } from "../models/memo.js";
import type { FlomoReadClient, SyncNotesStatus } from "../types/flomo.js";
import { toPublicError } from "../utils/errors.js";

const REFRESH_MAX_AGE_MS = 10 * 60_000;

interface HistoryView {
  items: readonly Memo[];
  refresh:
    | { attempted: false }
    | { attempted: true; ok: true; fallback: null }
    | {
        attempted: true;
        ok: false;
        fallback: "session_sync_cache";
        error: ReturnType<typeof toPublicError>;
      };
  status: SyncNotesStatus;
}

function isCacheStale(status: SyncNotesStatus, now: number): boolean {
  const syncedAt = status.syncedAt ? Date.parse(status.syncedAt) : Number.NaN;
  return !status.synced || !Number.isFinite(syncedAt) || now - syncedAt > REFRESH_MAX_AGE_MS;
}

export async function loadHistory(client: FlomoReadClient, force?: boolean, now = Date.now()): Promise<HistoryView> {
  let refresh: HistoryView["refresh"] = { attempted: false };
  if (force ?? isCacheStale(client.getSyncStatus(), now)) {
    try {
      await client.syncAll();
      refresh = { attempted: true, ok: true, fallback: null };
    } catch (error) {
      if (!client.getSyncStatus().synced) throw error;
      refresh = { attempted: true, ok: false, fallback: "session_sync_cache", error: toPublicError(error) };
    }
  }
  // Capture both from the committed view before yielding to another sync.
  const status = client.getSyncStatus();
  const snapshot = client.currentItems?.("all_synced_notes");
  const items = snapshot ?? (await client.listSynced());
  return { items, status, refresh };
}
