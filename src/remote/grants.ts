import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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

export type RefreshCheck = { ok: true; gen: number } | { ok: false };

/**
 * One record per sign-in (an authorization code exchange), so refresh tokens can be rotated:
 * each refresh token works once, and using one that was already replaced revokes the whole
 * sign-in (OAuth 2.1 section 4.3.1), access tokens included.
 *
 * With a state file the records survive restarts, and a sign-in the file doesn't know is
 * refused. Without one they live in memory: after a restart, a refresh token the server no
 * longer knows is accepted once and starts a new record.
 */
export class GrantStore {
  private grants = new Map<string, Grant>();

  constructor(
    private readonly now: () => number,
    private readonly stateFile?: string,
  ) {
    if (stateFile) {
      this.load(stateFile);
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
    if (!grant) {
      if (this.stateFile) {
        return { ok: false };
      }
      this.set(gid, { gen: gen + 1, exp, graceUntil: now + REFRESH_GRACE_MS });
      return { ok: true, gen: gen + 1 };
    }
    if (grant.revoked) {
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

  /** False when the sign-in was revoked, or, with a state file, is unknown. */
  isActive(gid: string): boolean {
    const grant = this.grants.get(gid);
    if (!grant) {
      return !this.stateFile;
    }
    return !grant.revoked && grant.exp > this.now();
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
    // Over the cap, forget the oldest live sign-ins first. A revoked one is kept until its tokens
    // expire, or forgetting it would make them work again; only when nothing else is left to drop
    // do revoked records go too.
    for (const pass of [false, true]) {
      for (const [key, value] of next) {
        if (next.size <= MAX_GRANTS) break;
        if (pass || !value.revoked) next.delete(key);
      }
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
    if (!this.stateFile) {
      return;
    }
    mkdirSync(dirname(this.stateFile), { recursive: true });
    const temp = `${this.stateFile}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ version: 1, grants: Object.fromEntries(grants) })}\n`, { mode: 0o600 });
    renameSync(temp, this.stateFile);
  }
}

function dropExpired(grants: Map<string, Grant>, now: number): void {
  for (const [gid, grant] of grants) {
    if (grant.exp <= now) {
      grants.delete(gid);
    }
  }
}
