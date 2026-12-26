import type { Memo } from "../models/memo.js";

export type NotesScopeSource = "recent_notes" | "all_synced_notes";

export interface MemoPageCursor {
  latestUpdatedAt: number;
  latestSlug: string;
}

export interface SyncNotesOptions {
  pageSize?: number;
  maxPages?: number;
  /** Ignore the existing Session Sync Cache and sync from the beginning. */
  full?: boolean;
}

/** Why a sync stopped normally: it read to the end, or it reached its page limit. */
export type SyncStopReason = "end" | "max_pages";

export interface SyncNotesResult {
  mode: "full" | "incremental";
  /** Memos added or updated by this run. */
  synced: number;
  /** Memos removed from the cache because flomo reported them deleted. */
  removed: number;
  totalCached: number;
  pages: number;
  complete: boolean;
  /** complete is true exactly when this is "end". */
  stopReason?: SyncStopReason;
  syncedAt: string;
  nextCursor?: MemoPageCursor;
}

export interface SyncNotesStatus {
  synced: boolean;
  totalCached: number;
  complete: boolean;
  syncedAt?: string;
  nextCursor?: MemoPageCursor;
}

export interface FlomoReadClient {
  /** Changes when a local write invalidates cached and in-flight recent batches. */
  readonly recentGeneration?: number;
  /** Opt into snapshot queries for a scope even before the first batch has loaded. */
  supportsSnapshotQueries?(scope: NotesScopeSource, operation?: "detail"): boolean;
  /** Same array identity until this snapshot is replaced, including on local creation. */
  currentItems?(scope: NotesScopeSource): readonly Memo[] | undefined;
  list(limit?: number): Promise<Memo[]>;
  search(query: string, limit?: number): Promise<Memo[]>;
  getBySlug(slug: string): Promise<Memo | null>;
  getRecentBatch(cursor?: string): Promise<Memo[]>;
  syncAll(options?: SyncNotesOptions): Promise<SyncNotesResult>;
  searchSynced(query: string, limit?: number): Promise<Memo[]>;
  listSynced(): Promise<Memo[]>;
  getSyncedBySlug(slug: string): Promise<Memo | null>;
  isSyncing?(): boolean;
  getSyncStatus(): SyncNotesStatus;
}

export interface FlomoWriteClient {
  create(input: { content: string; tags?: string[] }): Promise<Memo>;
}

export type RawFlomoMemo = Record<string, unknown>;
