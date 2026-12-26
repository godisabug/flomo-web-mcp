import type { Memo } from "../models/memo.js";
import type { FlomoReadClient, SyncNotesStatus } from "../types/flomo.js";
import { FlomoRequestError, toReadError } from "../utils/errors.js";

const REFRESH_MAX_AGE_MS = 10 * 60_000;

interface HistoryView {
  items: readonly Memo[];
  identity?: WeakRef<readonly Memo[]>;
  refresh:
    | { attempted: false }
    | { attempted: true; ok: true; fallback: null }
    | {
        attempted: true;
        ok: false;
        fallback: "session_sync_cache";
        error: ReturnType<typeof toReadError>;
      };
  status: SyncNotesStatus;
}

function isCacheStale(status: SyncNotesStatus, now: number): boolean {
  const syncedAt = status.syncedAt ? Date.parse(status.syncedAt) : Number.NaN;
  return !status.synced || !Number.isFinite(syncedAt) || now - syncedAt > REFRESH_MAX_AGE_MS;
}

export function sameHistory(a: SyncNotesStatus, b: SyncNotesStatus): boolean {
  return (
    a.synced === b.synced &&
    a.syncedAt === b.syncedAt &&
    a.totalCached === b.totalCached &&
    a.complete === b.complete &&
    a.nextCursor?.latestSlug === b.nextCursor?.latestSlug &&
    a.nextCursor?.latestUpdatedAt === b.nextCursor?.latestUpdatedAt
  );
}

interface HistoryOptions {
  force?: boolean;
  now?: number;
  read?: () => Promise<Memo[]>;
}

export async function loadHistory(
  client: FlomoReadClient,
  { force, now = Date.now(), read }: HistoryOptions = {},
): Promise<HistoryView> {
  let refreshError: unknown;
  let refresh: HistoryView["refresh"] = { attempted: false };
  // Legacy hosts own refresh policy for their search and single-note methods.
  const hostLookup = read && client.supportsSnapshotQueries?.("all_synced_notes") !== true;
  if (force ?? (!hostLookup && isCacheStale(client.getSyncStatus(), now))) {
    try {
      await client.syncAll();
      refresh = { attempted: true, ok: true, fallback: null };
    } catch (error) {
      if (!client.getSyncStatus().synced) throw error;
      refreshError = error;
      refresh = { attempted: true, ok: false, fallback: "session_sync_cache", error: toReadError(error) };
    }
  }
  try {
    return await readHistory(client, read, refresh);
  } catch (error) {
    throw refreshError ?? error;
  }
}

async function readHistory(
  client: FlomoReadClient,
  read: HistoryOptions["read"],
  refresh: HistoryView["refresh"],
): Promise<HistoryView> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const status = { ...client.getSyncStatus() };
    if (status.nextCursor) status.nextCursor = { ...status.nextCursor };
    const snapshot =
      !read && client.supportsSnapshotQueries?.("all_synced_notes") === true
        ? client.currentItems?.("all_synced_notes")
        : undefined;
    if (snapshot) return { items: snapshot, identity: new WeakRef(snapshot), status, refresh };
    const items = await (read ? read() : client.listSynced());
    const after = client.getSyncStatus();
    if (sameHistory(status, after)) {
      return { items, status, refresh };
    }
  }
  throw new FlomoRequestError("REMOTE_CHANGED", "读取期间同步快照连续变化，请重新查询。");
}
