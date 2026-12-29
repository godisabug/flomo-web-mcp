import { BlockList } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import { metadataHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/metadata.js";
import { createOAuthMetadata, getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServerClients } from "../server.js";
import { createFlomoMcpServer, type EnvConfig, type FlomoClients } from "../lib.js";
import { connectorTitle, iconPath, connectorIcon, iconPng } from "./identity.js";
import type { GrantStorage } from "./grants.js";
import type { ConnectorConfig } from "./config.js";
import { FLOMO_SCOPE, SingleClientOAuthProvider } from "./oauth.js";

export interface AppOptions {
  connector: ConnectorConfig;
  grantStorage?: GrantStorage;
  flomo: EnvConfig;
  /** Override the flomo clients, for tests. */
  clients?: FlomoClients;
  /** Override the clock, for tests. */
  now?: () => number;
}

export function createApp({ connector, flomo, clients, now, grantStorage }: AppOptions): express.Express {
  const provider = new SingleClientOAuthProvider({
    clientId: connector.oauthClientId,
    chatGPT: connector.chatGPT,
    clientSecret: connector.oauthClientSecret,
    resource: connector.mcpUrl,
    grantStorage: grantStorage ?? connector.stateFile,
    approvalPassword: connector.oauthApprovalPassword,
    now,
  });
  // One set of flomo clients for the whole process, so the Session Sync Cache built by sync_notes
  // stays available across requests. Every request gets its own MCP server around it.
  const flomoClients = clients ?? createServerClients(flomo);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(connector.mcpUrl);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy(connector.trustProxy));

  const display = {
    title: connectorTitle,
    icons: [
      { src: new URL("/icon.png", connector.publicUrl).href, mimeType: "image/png", sizes: ["128x128"] },
      { src: new URL(iconPath, connector.publicUrl).href, mimeType: "image/svg+xml", sizes: ["any"] },
    ],
  };
  app.get(["/icon.png", "/favicon.ico"], (_req, res) => {
    res.set("Cache-Control", "public, max-age=86400").type("image/png").send(iconPng);
  });
  app.get(iconPath, (_req, res) => {
    res.set("Cache-Control", "public, max-age=86400").type("image/svg+xml").send(connectorIcon);
  });

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  app.use(["/token", "/revoke"], express.urlencoded({ extended: false }), acceptBasicClientAuth);
  const options = {
    provider,
    issuerUrl: connector.publicUrl,
    resourceServerUrl: connector.mcpUrl,
    scopesSupported: [FLOMO_SCOPE],
    resourceName: connectorTitle,
    // The provider assigns signed client IDs itself.
    clientRegistrationOptions: { clientIdGeneration: false },
  };
  if (connector.chatGPT) {
    // ChatGPT requires RFC 9207 for the stable callback. The SDK generates error
    // redirects itself, so attach iss to both kinds of authorization redirect here.
    const metadata = { ...createOAuthMetadata(options), authorization_response_iss_parameter_supported: true };
    app.use("/.well-known/oauth-authorization-server", metadataHandler(metadata));
    app.use("/authorize", (_req, res, next) => {
      const location = res.location.bind(res);
      res.location = (address) => {
        try {
          const target = new URL(address);
          if (target.protocol === "https:" || target.protocol === "http:") {
            target.searchParams.set("iss", metadata.issuer);
            return location(target.href);
          }
        } catch {
          // Leave non-absolute redirects (e.g. "back") unchanged.
        }
        return location(address);
      };
      next();
    });
  }
  app.use(mcpAuthRouter(options));

  const auth = requireBearerAuth({ verifier: provider, requiredScopes: [FLOMO_SCOPE], resourceMetadataUrl });

  app.post("/mcp", auth, express.json({ limit: "1mb" }), async (req: Request, res: Response) => {
    const server = createFlomoMcpServer(flomo, flomoClients, display);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      // The name only: a message can quote the request, and the logs never hold note content.
      log("error", "MCP request failed", error instanceof Error ? error.name : "unknown");
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  // Stateless server: no standalone SSE stream and no sessions to delete.
  app.all("/mcp", auth, (_req, res) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  });

  app.use(handleErrors);

  return app;
}

/**
 * Last-resort error handler, in place of Express's default one, which logs the error's stack.
 * A body that fails to parse would put part of the raw request (for create_note, the note) into
 * that message, so only the kind of error and the status are logged and answered.
 */
function handleErrors(error: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(error);
    return;
  }
  const { status, type } = (error ?? {}) as { status?: unknown; type?: unknown };
  const code = typeof status === "number" && status >= 400 && status < 600 ? status : 500;
  const kind = typeof type === "string" ? type : error instanceof Error ? error.name : "unknown";
  log(code >= 500 ? "error" : "warn", `Request to ${req.path} failed with ${code}`, kind);
  if (req.path === "/mcp") {
    const parseFailed = type === "entity.parse.failed";
    res.status(code).json({
      jsonrpc: "2.0",
      error: parseFailed ? { code: -32700, message: "Parse error" } : { code: -32603, message: "Request failed" },
      id: null,
    });
    return;
  }
  res.status(code).json({ error: code >= 500 ? "server_error" : "invalid_request" });
}

/**
 * The SDK's token endpoint reads client credentials from the form body only
 * (client_secret_post). Also accept HTTP Basic (client_secret_basic, RFC 6749 section 2.3.1), in
 * case Claude sends the secret that way.
 */
function acceptBasicClientAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (header?.startsWith("Basic ") && body.client_id === undefined) {
    const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator > 0) {
      try {
        req.body = {
          ...body,
          client_id: formDecode(decoded.slice(0, separator)),
          client_secret: formDecode(decoded.slice(separator + 1)),
        };
      } catch {
        // Malformed percent-encoding: leave the request alone and let the token endpoint reject it.
      }
    }
  }
  next();
}

/** RFC 6749 appendix B: credentials in Basic are form-encoded, so "+" stands for a space. */
function formDecode(value: string): string {
  return decodeURIComponent(value.replace(/\+/g, " "));
}

const privateAddresses = new BlockList();
privateAddresses.addSubnet("127.0.0.0", 8, "ipv4");
privateAddresses.addSubnet("10.0.0.0", 8, "ipv4");
privateAddresses.addSubnet("172.16.0.0", 12, "ipv4");
privateAddresses.addSubnet("192.168.0.0", 16, "ipv4");
privateAddresses.addAddress("::1", "ipv6");
privateAddresses.addSubnet("fc00::", 7, "ipv6");

/**
 * Express "trust proxy" rule: believe X-Forwarded-For for up to `hops` proxies, and only when the
 * proxy talking to us is on loopback or a private network (nginx on this host, the gateway
 * container). req.ip is then the address nginx appended, which the client can't forge.
 */
export function trustProxy(hops: number): (address: string, hop: number) => boolean {
  return (address, hop) => {
    if (hop >= hops) return false;
    const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
    if (v4) return privateAddresses.check(v4, "ipv4");
    return address.includes(":") ? privateAddresses.check(address, "ipv6") : privateAddresses.check(address, "ipv4");
  };
}

export function log(level: "info" | "warn" | "error", message: string, error?: unknown): void {
  const detail = error instanceof Error ? error.message : error === undefined ? undefined : String(error);
  console.error(JSON.stringify({ level, message, ...(detail ? { detail } : {}) }));
}
