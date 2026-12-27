#!/usr/bin/env node

import "../utils/requireNode.js";

// Remote entry point: serves the same flomo tools over Streamable HTTP with OAuth, so Claude can
// use them as a custom connector. The stdio command stays in ../index.ts.
import { config as loadDotenv } from "dotenv";
import { loadEnv } from "../config/env.js";
import { createApp, log } from "./app.js";
import { loadConnectorConfig } from "./config.js";

loadDotenv({ quiet: true });
const connector = loadConnectorConfig();
const flomo = loadEnv();
if (!flomo.authorization) {
  log("warn", "FLOMO_AUTHORIZATION is not set: flomo tools will fail until it is.");
}

const app = createApp({ connector, flomo });
const server = app.listen(connector.port, connector.host, () => {
  log("info", `flomo remote MCP server listening on ${connector.host}:${connector.port}, MCP endpoint ${connector.mcpUrl.href}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
