// Imports the built package by its own name, the way another project would, and checks that the
// library entry point serves the same tools as the stdio command.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// Importing the library must not load a .env file from the host's working directory.
const workDir = mkdtempSync(join(tmpdir(), "flomo-web-mcp-lib-smoke-"));
writeFileSync(join(workDir, ".env"), "FLOMO_LIB_SMOKE_SENTINEL=loaded\n");
const originalDir = process.cwd();
process.chdir(workDir);
let lib;
try {
  lib = await import(pkg.name);
} finally {
  // Leave the directory before deleting it: Windows can't delete a process's working directory.
  process.chdir(originalDir);
  rmSync(workDir, { recursive: true, force: true });
}
if (process.env.FLOMO_LIB_SMOKE_SENTINEL !== undefined) {
  throw new Error("Importing the library loaded a .env file.");
}

for (const name of ["createFlomoMcpServer", "createFlomoClients", "loadEnv"]) {
  if (typeof lib[name] !== "function") {
    throw new Error(`${pkg.name} does not export ${name}`);
  }
}
if (!existsSync(new URL(`../${pkg.types}`, import.meta.url))) {
  throw new Error(`Type declarations are missing: ${pkg.types}`);
}

const config = lib.loadEnv({ FLOMO_TIMEZONE: "Asia/Shanghai", LOG_LEVEL: "error" });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const server = lib.createFlomoMcpServer(config, lib.createFlomoClients(config));
const client = new Client({ name: "flomo-web-mcp-lib-smoke", version: "0.0.0" });

try {
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const tools = (await client.listTools()).tools.map((tool) => tool.name);
  if (!tools.includes("ping") || !tools.includes("create_note")) {
    throw new Error(`Unexpected tools: ${tools.join(", ")}`);
  }
  console.log(`library smoke ok: ${tools.length} tools`);
} finally {
  await client.close();
  await server.close();
}
