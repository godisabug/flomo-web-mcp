import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GrantStore, MAX_GRANTS, REFRESH_GRACE_MS } from "../../src/remote/grants.js";

const DAY = 24 * 60 * 60 * 1000;

describe("GrantStore", () => {
  it("keeps a revoked sign-in when the cap pushes out old records", () => {
    let clock = Date.now();
    const store = new GrantStore(() => clock);
    store.start("stolen", clock + DAY);
    expect(store.refresh("stolen", 0, clock + DAY)).toEqual({ ok: true, gen: 1 });
    clock += REFRESH_GRACE_MS + 1;
    expect(store.refresh("stolen", 0, clock + DAY)).toEqual({ ok: false });
    expect(store.isActive("stolen")).toBe(false);

    for (let i = 0; i <= MAX_GRANTS; i++) {
      store.start(`g${i}`, clock + DAY);
    }
    expect(store.size).toBe(MAX_GRANTS);
    // Without the record, an unknown sign-in would be accepted again in memory-only mode.
    expect(store.isActive("stolen")).toBe(false);
    expect(store.refresh("stolen", 1, clock + DAY)).toEqual({ ok: false });
    expect(store.isActive("g0")).toBe(true); // forgotten, so accepted again: memory-only mode
  });

  it("changes nothing when the state file can't be written", () => {
    const dir = mkdtempSync(join(tmpdir(), "flomo-grants-"));
    const stateFile = join(dir, "state.json");
    try {
      const clock = Date.now();
      const store = new GrantStore(() => clock, stateFile);
      store.start("g", clock + DAY);
      // A directory where the temporary file goes makes every write fail.
      mkdirSync(`${stateFile}.tmp`);
      expect(() => store.refresh("g", 0, clock + DAY)).toThrow();
      rmSync(`${stateFile}.tmp`, { recursive: true });
      // The client retries later with the same token, which is still the newest one.
      expect(store.refresh("g", 0, clock + DAY)).toEqual({ ok: true, gen: 1 });
      expect(new GrantStore(() => clock, stateFile).refresh("g", 1, clock + DAY)).toEqual({ ok: true, gen: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
