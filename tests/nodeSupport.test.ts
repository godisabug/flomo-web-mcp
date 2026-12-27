import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";
import { isUnsupportedNodeVersion } from "../src/utils/nodeSupport.js";

describe("isUnsupportedNodeVersion", () => {
  it("flags Node.js versions below the minimum of 22.12", () => {
    expect(isUnsupportedNodeVersion("20.19.0")).toBe(true);
    expect(isUnsupportedNodeVersion("22.11.9")).toBe(true);
  });

  it("accepts Node.js 22.12 and newer", () => {
    expect(isUnsupportedNodeVersion("22.12.0")).toBe(false);
    expect(isUnsupportedNodeVersion("24.0.0")).toBe(false);
    expect(isUnsupportedNodeVersion("26.1.0")).toBe(false);
  });

  it("does not reject when the version cannot be parsed", () => {
    expect(isUnsupportedNodeVersion("")).toBe(false);
    expect(isUnsupportedNodeVersion("unknown")).toBe(false);
  });
});

it.each(["index", "remote/index"])("rejects an unsupported Node runtime before %s starts", (entry) => {
  const preload = "Object.defineProperty(process.versions, 'node', { value: '22.11.0' })";
  const result = spawnSync(process.execPath, [
    "--import", import.meta.resolve("tsx"),
    "--import", "data:text/javascript," + encodeURIComponent(preload),
    fileURLToPath(new URL("../src/" + entry + ".ts", import.meta.url)),
  ], { cwd: tmpdir(), encoding: "utf8", env: { LOG_LEVEL: "error" }, timeout: 5000 });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toContain("Node.js 22.12.0 or newer required, found 22.11.0");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
});
