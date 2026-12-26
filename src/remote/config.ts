export interface ConnectorConfig {
  /** Public HTTPS origin the server is reached at, e.g. https://flomo.example.com */
  publicUrl: URL;
  /** The MCP endpoint people enter in Claude: publicUrl + /mcp */
  mcpUrl: URL;
  host: string;
  port: number;
  oauthClientId: string;
  chatGPT?: boolean;
  oauthClientSecret: string;
  /** Turns on dynamic client registration, with this password asked for on every sign-in. */
  oauthApprovalPassword?: string;
  /** Express "trust proxy" setting: how many reverse proxies sit in front of the app. */
  trustProxy: number;
  /** File that keeps sign-in records (refresh token rotation) across restarts. */
  stateFile?: string;
}

const MIN_SECRET_LENGTH = 32;
const MIN_APPROVAL_PASSWORD_LENGTH = 12;

export function loadConnectorConfig(env: NodeJS.ProcessEnv = process.env): ConnectorConfig {
  const publicUrl = parsePublicUrl(env.PUBLIC_URL?.trim() || env.RENDER_EXTERNAL_URL?.trim() || required(env, "PUBLIC_URL"));
  const oauthClientId = required(env, "OAUTH_CLIENT_ID");
  const oauthClientSecret = required(env, "OAUTH_CLIENT_SECRET");
  if (oauthClientSecret.length < MIN_SECRET_LENGTH) {
    throw new Error(`OAUTH_CLIENT_SECRET must be at least ${MIN_SECRET_LENGTH} characters (try: openssl rand -hex 32).`);
  }
  const oauthApprovalPassword = env.OAUTH_APPROVAL_PASSWORD?.trim() || undefined;
  if (oauthApprovalPassword !== undefined && oauthApprovalPassword.length < MIN_APPROVAL_PASSWORD_LENGTH) {
    throw new Error(`OAUTH_APPROVAL_PASSWORD must be at least ${MIN_APPROVAL_PASSWORD_LENGTH} characters.`);
  }

  return {
    publicUrl,
    mcpUrl: new URL("/mcp", publicUrl),
    // Loopback by default: the app expects a reverse proxy on the same host. Docker sets 0.0.0.0.
    host: env.HOST?.trim() || "127.0.0.1",
    port: parseInteger(env.PORT, 8787, "PORT"),
    oauthClientId,
    chatGPT: env.OAUTH_CHATGPT === "true",
    oauthClientSecret,
    oauthApprovalPassword,
    trustProxy: parseInteger(env.TRUST_PROXY, 1, "TRUST_PROXY", 0),
    stateFile: env.STATE_FILE?.trim() || undefined,
  };
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required.`);
  }
  return value;
}

function parsePublicUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`PUBLIC_URL is not a valid URL: ${value}`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !local) {
    throw new Error("PUBLIC_URL must use https.");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("PUBLIC_URL must be an origin only, without a path, query or fragment.");
  }
  return url;
}

function parseInteger(value: string | undefined, fallback: number, name: string, min = 1): number {
  const trimmed = value?.trim();
  if (!trimmed) {
    return fallback;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min) {
    throw new Error(`${name} must be an integer of at least ${min}.`);
  }
  return parsed;
}
