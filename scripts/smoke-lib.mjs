// Imports the built package by its own name, the way another project would, and checks that the
// library entry point serves the same tools as the stdio command.
import { existsSync, readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const lib = await import(pkg.name);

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
