import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import { InvalidClientMetadataError, InvalidGrantError, InvalidScopeError, InvalidTargetError, InvalidTokenError, TemporarilyUnavailableError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { connectorTitle, iconPath } from "./identity.js";
import { GrantStore, type GrantStorage } from "./grants.js";

/** The one redirect URI that claude.ai, Claude Desktop, Claude mobile and Claude Duet use. */
export const CLAUDE_REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

const CHATGPT_CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";

/** The one scope this server has: full use of the flomo tools. */
export const FLOMO_SCOPE = "flomo";

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 180 * 24 * 60 * 60;
const CODE_TTL_MS = 5 * 60 * 1000;
/**
 * Most redeemed authorization codes remembered (to refuse a second use) until they expire. A
 * record is never dropped early: when the list is full, new exchanges are refused for a few
 * minutes instead. Only exchanges count, and those need the client secret or the approval password.
 */
const MAX_USED_CODES = 1000;
const REGISTERED_CLIENT_PREFIX = "dcr.";
/** Wrong approval passwords allowed per client IP and window before the form locks for that IP. */
const MAX_FAILED_APPROVALS = 10;
const FAILED_APPROVAL_WINDOW_MS = 15 * 60 * 1000;
/** Most client IPs whose failures are remembered at once; the oldest are dropped first. */
const MAX_TRACKED_IPS = 1000;

export interface OAuthProviderOptions {
  chatGPT?: boolean;
  clientId: string;
  clientSecret: string;
  /**
   * The MCP endpoint these tokens are for (PUBLIC_URL + /mcp). Tokens carry it and are refused by
   * any other server, even one that shares the client secret.
   */
  resource: URL;
  /** Where to keep sign-in records across restarts (see GrantStore). */
  grantStorage?: string | GrantStorage;
  /**
   * Turns on dynamic client registration, for Claude apps whose "Add custom connector" dialog
   * has no client ID field. Registered clients are public (PKCE only), so every sign-in through
   * one shows a page that asks for this password before a code is issued.
   */
  approvalPassword?: string;
  now?: () => number;
}

/** What an authorization code carries. Codes are signed, so the server keeps none until used. */
interface PendingCode {
  clientId: string;
  codeChallenge: string;
  redirectUri: string;
  scopes: string[];
  expiresAt: number;
  nonce: string;
}

interface TokenPayload {
  typ: "access" | "refresh";
  /** Audience: the MCP endpoint the token is for. */
  aud: string;
  cid: string;
  scp: string[];
  exp: number;
  /** Grant ID: the sign-in this token belongs to. */
  gid: string;
  /** Generation of a refresh token within its sign-in. */
  gen?: number;
}

/**
 * A single-user OAuth server for registered connectors.
 *
 * Two kinds of client:
 * - The pre-registered confidential client (OAUTH_CLIENT_ID + OAUTH_CLIENT_SECRET), for dialogs
 *   that let you enter them. Its authorization step approves at once: a code is useless without
 *   the client secret (checked at the token endpoint) and the PKCE verifier.
 * - Dynamically registered clients (RFC 7591), only when OAUTH_APPROVAL_PASSWORD is set.
 *   They are public clients bound to one enabled callback. Anyone can register one, so the
 *   authorization step asks for the approval password; without it no code is issued.
 *
 * Client IDs of registered clients and all tokens are signed with a key derived from the client
 * secret, so they survive a restart. Changing OAUTH_CLIENT_SECRET revokes them all. Tokens are
 * also bound to this server's MCP URL, and refresh tokens work once each: the GrantStore keeps
 * one small record per sign-in to rotate them and to spot a replayed one.
 */
export class SingleClientOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: OAuthRegisteredClientsStore;
  /** Nonces of redeemed codes and when the code expires, oldest first. */
  private readonly usedCodes = new Map<string, number>();
  private readonly signingKey: Buffer;
  /**
   * Signs authorization codes only. Random per process: a code lives five minutes and is used in
   * seconds, so a restart may cost a sign-in in progress, but no other instance (even one sharing
   * the client secret) and no restarted one (which has forgotten which codes were used) accepts it.
   */
  private readonly codeKey = randomBytes(32);
  private readonly clientId: string;
  private readonly chatGPT: boolean;
  private readonly audience: string;
  private readonly grants: GrantStore;
  private readonly approvalPasswordHash?: Buffer;
  private readonly now: () => number;
  /** Times of recent wrong passwords, per client IP, oldest IP first. */
  private readonly failedApprovals = new Map<string, number[]>();

  constructor({ chatGPT = false, clientId, clientSecret, resource, grantStorage, approvalPassword, now = Date.now }: OAuthProviderOptions) {
    this.chatGPT = chatGPT;
    this.clientId = clientId;
    this.audience = resource.href;
    this.now = now;
    this.grants = new GrantStore(now, grantStorage);
    // The label comes from the project this server started in. Keep it, or every token and
    // registered client issued by an existing deployment stops working.
    this.signingKey = createHash("sha256").update(`flomo-connector token key\0${clientSecret}`).digest();
    this.approvalPasswordHash = approvalPassword ? sha256(approvalPassword) : undefined;
    const client: OAuthClientInformationFull = {
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uris: [CLAUDE_REDIRECT_URI],
      token_endpoint_auth_method: "client_secret_post",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_name: "Claude",
    };
    this.clientsStore = {
      getClient: (id) => (id === clientId ? client : this.registeredClient(id)),
      ...(this.approvalPasswordHash ? { registerClient: (metadata) => this.registerClient(metadata) } : {}),
    };
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    if (client.client_id !== this.clientId && !this.approve(res, params.redirectUri)) {
      return;
    }
    this.checkResource(params.resource);
    const scopes = params.scopes?.length ? params.scopes : [FLOMO_SCOPE];
    if (scopes.some((scope) => scope !== FLOMO_SCOPE)) {
      throw new InvalidScopeError(`The only scope is ${FLOMO_SCOPE}`);
    }
    // Signed and stateless: anyone may ask the pre-registered client for codes without a secret,
    // so a server-side pool of them could be filled to push out the owner's code.
    const code = this.signCode({
      clientId: client.client_id,
      codeChallenge: params.codeChallenge,
      redirectUri: params.redirectUri,
      scopes,
      expiresAt: this.now() + CODE_TTL_MS,
      nonce: randomBytes(12).toString("base64url"),
    });

    const target = new URL(params.redirectUri);
    target.searchParams.set("code", code);
    if (params.state !== undefined) {
      target.searchParams.set("state", params.state);
    }
    res.redirect(302, target.href);
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return this.getCode(client, authorizationCode).codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    // The SDK calls this only after the client and the PKCE verifier have checked out.
    const pending = this.getCode(client, authorizationCode);
    // Make sure the redemption can be remembered before anything else happens.
    this.ensureRoomForUsedCode();
    if (redirectUri !== undefined && redirectUri !== pending.redirectUri) {
      this.markCodeUsed(pending);
      throw new InvalidGrantError("redirect_uri does not match the authorization request");
    }
    this.checkResource(resource);
    const gid = randomBytes(12).toString("base64url");
    // Record the sign-in first: if that fails, the code can still be used on a retry.
    this.grants.start(gid, this.refreshExpiresAt());
    this.markCodeUsed(pending);
    return this.issueTokens(client.client_id, pending.scopes, gid, 0);
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    this.checkResource(resource);
    const payload = this.readToken(refreshToken, "refresh");
    if (!payload || payload.cid !== client.client_id || payload.gen === undefined) {
      throw new InvalidGrantError("Invalid refresh token");
    }
    // A refresh may narrow the scope but never widen it (RFC 6749 section 6).
    if (scopes?.some((scope) => !payload.scp.includes(scope))) {
      throw new InvalidScopeError("Requested scope exceeds the original grant");
    }
    const check = this.grants.refresh(payload.gid, payload.gen, this.refreshExpiresAt());
    if (!check.ok) {
      throw new InvalidGrantError("Refresh token was already used or revoked; sign in again");
    }
    return this.issueTokens(client.client_id, scopes ?? payload.scp, payload.gid, check.gen);
  }

  async revokeToken(client: OAuthClientInformationFull, { token }: { token: string }): Promise<void> {
    const payload = this.readToken(token, "refresh") ?? this.readToken(token, "access");
    if (payload?.cid === client.client_id) this.grants.revoke(payload.gid);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const payload = this.readToken(token, "access");
    if (
      !payload ||
      !(payload.cid === this.clientId || this.registeredClient(payload.cid)) ||
      !this.grants.isActive(payload.gid)
    ) {
      throw new InvalidTokenError("Invalid or expired access token");
    }
    return { token, clientId: payload.cid, scopes: payload.scp, expiresAt: payload.exp, resource: new URL(payload.aud) };
  }

  /** Refuses a resource indicator (RFC 8707) that names another server. */
  private checkResource(resource: URL | undefined): void {
    if (resource !== undefined && !sameResource(resource, this.audience)) {
      throw new InvalidTargetError(`This server only issues tokens for ${this.audience}`);
    }
  }

  private enabledCallback(callback: unknown): callback is string {
    return callback === CLAUDE_REDIRECT_URI || (this.chatGPT && callback === CHATGPT_CALLBACK);
  }

  private registerClient(metadata: Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">): OAuthClientInformationFull {
    const [callback] = metadata.redirect_uris.map(String);
    if (metadata.redirect_uris.length !== 1 ||
        !this.enabledCallback(callback)) {
      throw new InvalidClientMetadataError("Expected exactly one enabled callback.");
    }
    const issuedAt = Math.floor(this.now() / 1000);
    const body = Buffer.from(JSON.stringify({ iat: issuedAt, callback, n: randomBytes(8).toString("base64url") })).toString("base64url");
    return this.describeRegisteredClient(`${REGISTERED_CLIENT_PREFIX}${body}.${this.sign(`client\0${body}`)}`, issuedAt, callback, metadata.client_name);
  }

  private registeredClient(id: string): OAuthClientInformationFull | undefined {
    if (!this.approvalPasswordHash || !id.startsWith(REGISTERED_CLIENT_PREFIX)) {
      return undefined;
    }
    const [body, signature, extra] = id.slice(REGISTERED_CLIENT_PREFIX.length).split(".");
    if (!body || !signature || extra !== undefined || !safeEqual(signature, this.sign(`client\0${body}`))) {
      return undefined;
    }
    try {
      // Existing registrations predate the callback field and belong to Claude.
      const { iat, callback = CLAUDE_REDIRECT_URI } = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
      if (typeof iat !== "number" || !this.enabledCallback(callback)) {
        return undefined;
      }
      return this.describeRegisteredClient(id, iat, callback);
    } catch {
      return undefined;
    }
  }

  private describeRegisteredClient(id: string, issuedAt: number, callback: string, name?: string): OAuthClientInformationFull {
    return {
      client_id: id,
      client_id_issued_at: issuedAt,
      redirect_uris: [callback],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...(name ? { client_name: name } : {}),
    };
  }

  /**
   * The approval step for registered clients. A GET shows a password form that posts the same
   * authorization request back; a POST with the right password lets the code be issued.
   * Returns true only when the request is approved; otherwise it has already answered.
   */
  private approve(res: Response, redirectUri: string): boolean {
    const req = res.req as Request;
    const fields: Record<string, unknown> = { ...(req.method === "POST" ? req.body : req.query), redirect_uri: redirectUri };
    res.set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://chatgpt.com; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    });
    if (req.method !== "POST" || fields.password === undefined) {
      res.status(200).type("html").send(approvalPage(fields));
      return false;
    }

    // Counted per client IP, so someone else's wrong guesses can't lock the owner out.
    const ip = req.ip ?? "unknown";
    const failures = this.recentFailures(ip);
    if (failures.length >= MAX_FAILED_APPROVALS) {
      res.status(429).type("html").send(approvalPage(fields, "密码错误次数太多，请 15 分钟后再试。"));
      return false;
    }
    const given = typeof fields.password === "string" ? fields.password : "";
    if (!this.approvalPasswordHash || !timingSafeEqual(sha256(given), this.approvalPasswordHash)) {
      this.recordFailure(ip, failures);
      res.status(401).type("html").send(approvalPage(fields, "密码不对，请重试。"));
      return false;
    }
    return true;
  }

  /** Wrong passwords from this IP inside the window. Also drops IPs with none left. */
  private recentFailures(ip: string): number[] {
    const since = this.now() - FAILED_APPROVAL_WINDOW_MS;
    for (const [key, times] of this.failedApprovals) {
      const recent = times.filter((at) => at > since);
      if (recent.length === 0) {
        this.failedApprovals.delete(key);
      } else if (recent.length !== times.length) {
        this.failedApprovals.set(key, recent);
      }
    }
    return this.failedApprovals.get(ip) ?? [];
  }

  private recordFailure(ip: string, failures: number[]): void {
    // Re-insert so the map stays ordered by last failure, oldest first.
    this.failedApprovals.delete(ip);
    this.failedApprovals.set(ip, [...failures, this.now()]);
    for (const key of this.failedApprovals.keys()) {
      if (this.failedApprovals.size <= MAX_TRACKED_IPS) break;
      this.failedApprovals.delete(key);
    }
  }

  private signCode(pending: PendingCode): string {
    const body = Buffer.from(JSON.stringify(pending)).toString("base64url");
    return `${body}.${this.signCodeBody(body)}`;
  }

  private getCode(client: OAuthClientInformationFull, code: string): PendingCode {
    const invalid = new InvalidGrantError("Invalid or expired authorization code");
    const [body, signature, extra] = code.split(".");
    if (!body || !signature || extra !== undefined || !safeEqual(signature, this.signCodeBody(body))) {
      throw invalid;
    }
    let pending: Partial<PendingCode>;
    try {
      pending = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<PendingCode>;
    } catch {
      throw invalid;
    }
    if (
      pending.clientId !== client.client_id ||
      typeof pending.codeChallenge !== "string" ||
      typeof pending.redirectUri !== "string" ||
      !Array.isArray(pending.scopes) ||
      typeof pending.expiresAt !== "number" ||
      pending.expiresAt <= this.now() ||
      typeof pending.nonce !== "string" ||
      this.usedCodes.has(pending.nonce)
    ) {
      throw invalid;
    }
    return { ...(pending as PendingCode), scopes: pending.scopes.map(String) };
  }

  private signCodeBody(body: string): string {
    return createHmac("sha256", this.codeKey).update(body).digest("base64url");
  }

  /**
   * Forgets records whose code has expired (an expired code is refused anyway), then refuses the
   * exchange if the list is still full. Dropping a live record would let its code be used twice.
   */
  private ensureRoomForUsedCode(): void {
    const now = this.now();
    for (const [nonce, expiresAt] of this.usedCodes) {
      if (expiresAt <= now) this.usedCodes.delete(nonce);
    }
    if (this.usedCodes.size >= MAX_USED_CODES) {
      throw new TemporarilyUnavailableError("Too many sign-ins in the last few minutes; try again shortly");
    }
  }

  private markCodeUsed(pending: PendingCode): void {
    this.usedCodes.set(pending.nonce, pending.expiresAt);
  }

  private refreshExpiresAt(): number {
    return (Math.floor(this.now() / 1000) + REFRESH_TOKEN_TTL_SECONDS) * 1000;
  }

  private issueTokens(clientId: string, scopes: string[], gid: string, gen: number): OAuthTokens {
    const nowSeconds = Math.floor(this.now() / 1000);
    const common = { aud: this.audience, cid: clientId, scp: scopes, gid };
    return {
      access_token: this.signToken({ typ: "access", ...common, exp: nowSeconds + ACCESS_TOKEN_TTL_SECONDS }),
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: this.signToken({ typ: "refresh", ...common, gen, exp: nowSeconds + REFRESH_TOKEN_TTL_SECONDS }),
      ...(scopes.length > 0 ? { scope: scopes.join(" ") } : {}),
    };
  }

  private signToken(payload: TokenPayload): string {
    // A random nonce keeps every issued token distinct.
    const body = Buffer.from(JSON.stringify({ ...payload, n: randomBytes(8).toString("base64url") })).toString("base64url");
    return `${body}.${this.sign(body)}`;
  }

  private readToken(token: string, typ: TokenPayload["typ"]): TokenPayload | undefined {
    const [body, signature, extra] = token.split(".");
    if (!body || !signature || extra !== undefined) {
      return undefined;
    }
    if (!safeEqual(signature, this.sign(body))) {
      return undefined;
    }
    let payload: Partial<TokenPayload>;
    try {
      payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<TokenPayload>;
    } catch {
      return undefined;
    }
    if (
      payload.typ !== typ ||
      payload.aud !== this.audience ||
      typeof payload.gid !== "string" ||
      (typ === "refresh" && (typeof payload.gen !== "number" || !Number.isInteger(payload.gen) || payload.gen < 0)) ||
      typeof payload.cid !== "string" ||
      !Array.isArray(payload.scp) ||
      typeof payload.exp !== "number" ||
      payload.exp <= Math.floor(this.now() / 1000)
    ) {
      return undefined;
    }
    return {
      typ: payload.typ,
      aud: payload.aud,
      cid: payload.cid,
      scp: payload.scp.map(String),
      exp: payload.exp,
      gid: payload.gid,
      ...(typ === "refresh" ? { gen: payload.gen } : {}),
    };
  }

  private sign(body: string): string {
    return createHmac("sha256", this.signingKey).update(body).digest("base64url");
  }
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Compares a resource indicator with the MCP URL, ignoring a trailing slash. */
function sameResource(resource: URL, audience: string): boolean {
  if (resource.search || resource.hash) return false;
  const trim = (url: URL) => `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  return trim(resource) === trim(new URL(audience));
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The authorization request fields that the approval form posts back unchanged. */
const AUTHORIZATION_FIELDS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "scope", "state", "resource"];

function approvalPage(fields: Record<string, unknown>, error?: string): string {
  const clientName = fields.redirect_uri === CHATGPT_CALLBACK ? "ChatGPT" : "Claude";
  const hidden = AUTHORIZATION_FIELDS.filter((name) => typeof fields[name] === "string")
    .map((name) => `<input type="hidden" name="${name}" value="${escapeHtml(fields[name] as string)}">`)
    .join("\n      ");
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="${iconPath}">
  <title>${connectorTitle} · 授权 ${clientName} 访问 flomo</title>
  <style>
    body { font: 16px/1.5 -apple-system, system-ui, sans-serif; margin: 0; padding: 24px; color: #222; }
    main { max-width: 360px; margin: 10vh auto; }
    input[type=password], button { box-sizing: border-box; width: 100%; font: inherit; padding: 10px 12px; margin-top: 8px; }
    button { background: #222; color: #fff; border: 0; border-radius: 6px; }
    .error { color: #b00020; }
    .hint { color: #666; font-size: 14px; overflow-wrap: anywhere; }
  </style>
</head>
<body>
  <main>
    <strong><img width="32" height="32" style="vertical-align:middle" src="${iconPath}" alt=""> ${connectorTitle}</strong>
    <h1>授权 ${clientName} 访问 flomo</h1>
    <p class="hint">请确认这是你发起的连接。只有知道连接密码的人才能完成授权。</p>
    <p class="hint">授权后将返回<br><code>${escapeHtml(String(fields.redirect_uri))}</code></p>
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
    <form method="post" action="/authorize">
      ${hidden}
      <label for="password">连接密码</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <button type="submit">授权</button>
    </form>
  </main>
</body>
</html>
`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
