import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";

/** Most sign-ins remembered at once. A personal server needs a handful; the oldest go first. */
export const MAX_GRANTS = 1000;
/**
 * How long the refresh token just replaced keeps working, so a client that lost the response
 * (a dropped connection, a retry) isn't signed out. Any later use of it counts as a replay.
 */
export const REFRESH_GRACE_MS = 30 * 1000;

interface Grant {
  /** Generation of the newest refresh token issued for this sign-in. */
  gen: number;
  /** When the newest refresh token expires (ms). The record is dropped after that. */
  exp: number;
  /** Until when the previous generation is still accepted (ms). */
  graceUntil?: number;
  /** Set once a replay was seen: every token of this sign-in is refused until it expires. */
  revoked?: true;
}

/** Synchronous storage owned by a single connector, e.g. SQLite Durable Object KV. */
export interface GrantStorage {
  get(key: string): Map<string, Grant> | undefined;
  put(key: string, grants: Map<string, Grant>): void;
}

export type RefreshCheck = { ok: true; gen: number } | { ok: false };

/**
 * One record per sign-in (an authorization code exchange), so refresh tokens can be rotated:
 * each refresh token works once, and using one that was already replaced revokes the whole
 * sign-in (OAuth 2.1 section 4.3.1), access tokens included.
 *
 * A token whose sign-in has no record is refused, so a revoked sign-in can't come back. With a
 * state file the records survive restarts; without one they live in memory, and a restart signs
 * every client out (they sign in again).
 */
export class GrantStore {
  private grants = new Map<string, Grant>();

  constructor(
    private readonly now: () => number,
    private readonly storage?: string | GrantStorage,
  ) {
    if (typeof storage === "string") {
      this.load(storage);
    } else if (storage) {
      this.grants = storage.get("grants") ?? new Map();
      this.dropExpired();
    }
  }

  /** Records a new sign-in whose first refresh token (generation 0) expires at `exp` (ms). */
  start(gid: string, exp: number): void {
    this.set(gid, { gen: 0, exp });
  }

  /**
   * Checks a refresh token of generation `gen` and, when it is the newest, moves the sign-in to
   * the next generation. Returns the generation to issue, or ok: false when the token must be
   * refused (a replay revokes the sign-in as a side effect).
   */
  refresh(gid: string, gen: number, exp: number): RefreshCheck {
    this.dropExpired();
    const now = this.now();
    const grant = this.grants.get(gid);
    if (!grant || grant.revoked) {
      return { ok: false };
    }
    if (gen === grant.gen) {
      this.set(gid, { gen: gen + 1, exp, graceUntil: now + REFRESH_GRACE_MS });
      return { ok: true, gen: gen + 1 };
    }
    if (gen === grant.gen - 1 && grant.graceUntil !== undefined && now < grant.graceUntil) {
      // A retry right after a rotation: hand out the current generation again, without moving on.
      this.set(gid, { ...grant, exp: Math.max(grant.exp, exp) });
      return { ok: true, gen: grant.gen };
    }
    // An old refresh token came back: someone else has a copy. Sign everyone out of this sign-in.
    this.set(gid, { gen: grant.gen, exp: grant.exp, revoked: true });
    return { ok: false };
  }

  revoke(gid: string): void {
    const grant = this.grants.get(gid);
    if (grant && !grant.revoked) this.set(gid, { ...grant, revoked: true });
  }

  /** False when the sign-in is unknown, expired or revoked. */
  isActive(gid: string): boolean {
    const grant = this.grants.get(gid);
    return grant !== undefined && !grant.revoked && grant.exp > this.now();
  }

  get size(): number {
    return this.grants.size;
  }

  /**
   * Applies a change to a copy, saves the copy, and only then keeps it: if the state file can't
   * be written the request fails and nothing moves on, so the client's token still works.
   */
  private set(gid: string, grant: Grant): void {
    const next = new Map(this.grants);
    // Re-insert so the map stays ordered by last change, oldest first.
    next.delete(gid);
    next.set(gid, grant);
    dropExpired(next, this.now());
    // Over the cap, the oldest sign-ins are forgotten, which signs those clients out.
    for (const key of next.keys()) {
      if (next.size <= MAX_GRANTS) break;
      next.delete(key);
    }
    this.save(next);
    this.grants = next;
  }

  private dropExpired(): void {
    dropExpired(this.grants, this.now());
  }

  private load(file: string): void {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`STATE_FILE ${file} is not valid JSON. Fix or delete it (deleting it signs every client out).`);
    }
    const grants = (data as { grants?: unknown } | null)?.grants;
    if (!grants || typeof grants !== "object") {
      throw new Error(`STATE_FILE ${file} has no grants. Fix or delete it (deleting it signs every client out).`);
    }
    for (const [gid, value] of Object.entries(grants as Record<string, Partial<Grant>>)) {
      if (typeof value?.gen === "number" && typeof value.exp === "number") {
        this.grants.set(gid, {
          gen: value.gen,
          exp: value.exp,
          ...(typeof value.graceUntil === "number" ? { graceUntil: value.graceUntil } : {}),
          ...(value.revoked ? { revoked: true as const } : {}),
        });
      }
    }
    this.dropExpired();
  }

  private save(grants: Map<string, Grant>): void {
    const file = this.storage;
    if (!file) return;
    if (typeof file !== "string") {
      file.put("grants", grants);
      return;
    }
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    // Flush the file before the rename and the directory after it, so that once a rotation or a
    // revocation has been answered, a power cut can't bring back the state from before it.
    const fd = openSync(temp, "w", 0o600);
    try {
      writeSync(fd, `${JSON.stringify({ version: 1, grants: Object.fromEntries(grants) })}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
    syncDirectory(dirname(file));
  }
}

function dropExpired(grants: Map<string, Grant>, now: number): void {
  for (const [gid, grant] of grants) {
    if (grant.exp <= now) {
      grants.delete(gid);
    }
  }
}

/** Flushes a directory entry to disk. Some platforms (Windows) can't open a directory; skip there. */
function syncDirectory(dir: string): void {
  let fd: number;
  try {
    fd = openSync(dir, "r");
  } catch {
    return;
  }
  try {
    fsyncSync(fd);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "EPERM" && code !== "EISDIR") throw error;
  } finally {
    closeSync(fd);
  }
}
