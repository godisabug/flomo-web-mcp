import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GrantStore, MAX_GRANTS, REFRESH_GRACE_MS } from "../../src/remote/grants.js";

const DAY = 24 * 60 * 60 * 1000;

describe("GrantStore", () => {
  it("refuses sign-ins it has no record of, so a revoked one can't come back", () => {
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
    // The cap pushed out the revoked record and the oldest live one: both stay refused.
    expect(store.isActive("stolen")).toBe(false);
    expect(store.refresh("stolen", 1, clock + DAY)).toEqual({ ok: false });
    expect(store.isActive("g0")).toBe(false);
    expect(store.isActive(`g${MAX_GRANTS}`)).toBe(true);

    // Without a state file a restart forgets everything, and every sign-in is refused.
    const restarted = new GrantStore(() => clock);
    expect(restarted.isActive(`g${MAX_GRANTS}`)).toBe(false);
    expect(restarted.refresh(`g${MAX_GRANTS}`, 0, clock + DAY)).toEqual({ ok: false });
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
