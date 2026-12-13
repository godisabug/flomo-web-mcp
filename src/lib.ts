// Library entry point: lets another program (for example an HTTP host) reuse the flomo MCP
// server. The stdio command stays in index.ts.
export { createFlomoClients, createFlomoMcpServer } from "./server.js";
export type { FlomoClients } from "./server.js";
export { loadEnv } from "./config/env.js";
export type { EnvConfig, LogLevel } from "./config/env.js";
export type { FlomoReadClient, FlomoWriteClient } from "./types/flomo.js";
export { packageInfo } from "./packageInfo.js";
