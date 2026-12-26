import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { parse } from "dotenv";
import { loadConnectorConfig } from "../src/remote/config.js";

it("creates private read-only connector settings once without logging credentials", ({onTestFinished}) => {
  const cwd = mkdtempSync(join(tmpdir(), "connector-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (origin: string) =>
    spawnSync(process.execPath, [resolve("scripts/setup-remote.mjs"), origin], {
      cwd,
      encoding: "utf8",
      env: { FLOMO_AUTHORIZATION: "Bearer private-test" },
    });
  expect(run("http://example.org").status).not.toBe(0);
  const res = run("https://example.org");
  expect(res.status).toBe(0);
  expect(res.stdout).toContain("https://example.org/mcp");
  const file = join(cwd, ".env");
  const settings = parse(readFileSync(file));
  expect(settings.FLOMO_READ_ONLY).toBe("true");
  expect(loadConnectorConfig(settings).oauthApprovalPassword!.length).toBeGreaterThanOrEqual(12);
  expect(statSync(file).mode & 0o077).toBe(0);
  for (const name of ["FLOMO_AUTHORIZATION", "OAUTH_CLIENT_SECRET", "OAUTH_APPROVAL_PASSWORD"])
    expect(res.stdout + res.stderr).not.toContain(settings[name]);
  expect(run("https://example.org").status).not.toBe(0);
});

it("derives the Render endpoint without overriding an explicit public URL", () => {
  const env = {
    RENDER_EXTERNAL_URL: "https://demo.onrender.com",
    OAUTH_CLIENT_ID: "app",
    OAUTH_CLIENT_SECRET: "x".repeat(40),
  };
  expect(loadConnectorConfig(env).mcpUrl.href).toBe("https://demo.onrender.com/mcp");
  expect(loadConnectorConfig({ ...env, PUBLIC_URL: "https://custom.example" }).mcpUrl.href).toBe(
    "https://custom.example/mcp",
  );
});
