import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { EnvConfig } from "../../src/lib.js";
import { createApp, trustProxy } from "../../src/remote/app.js";
import { loadConnectorConfig } from "../../src/remote/config.js";
import { REFRESH_GRACE_MS } from "../../src/remote/grants.js";
import { ACCESS_TOKEN_TTL_SECONDS, CLAUDE_REDIRECT_URI, SingleClientOAuthProvider } from "../../src/remote/oauth.js";
import type { Response as ExpressResponse } from "express";

const CLIENT_ID = "test-client";
const CLIENT_SECRET = "s".repeat(40);
const CHATGPT_CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const APPROVAL_PASSWORD = "correct horse battery";

const flomo: EnvConfig = {
  userAgent: "test-agent",
  baseUrl: "https://flomoapp.com",
  webBaseUrl: "https://v.flomoapp.com",
  timezone: "Asia/Shanghai",
  logLevel: "error",
};

let server: Server;
let base: string;
let clock: number;

async function start(env: Record<string, string> = {}, config = flomo): Promise<void> {
  const connector = loadConnectorConfig({
    PUBLIC_URL: "http://localhost",
    OAUTH_CLIENT_ID: CLIENT_ID,
    OAUTH_CLIENT_SECRET: CLIENT_SECRET,
    ...env,
  });
  const app = createApp({ connector, flomo: config, now: () => clock });
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  clock = Date.now();
  await start();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise((resolve) => server.close(resolve));
});

describe("discovery", () => {
  it("answers an unauthenticated MCP call with 401 and a resource_metadata pointer", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("serves protected resource and authorization server metadata without registration", async () => {
    const resource = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(resource).toMatchObject({ resource: "http://localhost/mcp", authorization_servers: ["http://localhost/"] });

    const as = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: "http://localhost/",
      authorization_endpoint: "http://localhost/authorize",
      token_endpoint: "http://localhost/token",
      code_challenge_methods_supported: ["S256"],
    });
    expect(as.registration_endpoint).toBeUndefined();
  });

  it("serves the public connector icon and identifies the OAuth resource", async () => {
    const resource = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(resource).toMatchObject({ resource_name: "flomo" });
    for (const path of ["/icon.png", "/favicon.ico"]) {
      const response = await fetch(base + path);
      expect(response.headers.get("content-type")).toContain("image/png");
      const png = Buffer.from(await response.arrayBuffer());
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([128, 128]);
    }
    const icon = await fetch(`${base}/icon.svg`);
    expect(icon.headers.get("content-type")).toContain("image/svg+xml");
    expect(await icon.text()).toMatch(/^<svg /);
  });

  it("answers the health check without a token", async () => {
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });
});

describe("OAuth flow", () => {
  it("issues tokens for the configured client and serves the flomo tools with them", async () => {
    const tokens = await signIn();
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.expires_in).toBe(ACCESS_TOKEN_TTL_SECONDS);

    const client = new Client({ name: "connector-test", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
    });
    try {
      await client.connect(transport);
      expect(client.getServerVersion()).toMatchObject({
        name: "flomo-web-mcp",
        title: "flomo",
        icons: [
          { src: "http://localhost/icon.png", mimeType: "image/png", sizes: ["128x128"] },
          { src: "http://localhost/icon.svg", mimeType: "image/svg+xml" },
        ],
      });
      const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
      expect(names).toEqual(["create_note", "get_note", "get_sync_status", "list_notes", "list_tags", "ping", "random_note", "search_notes", "sync_notes"]);
      const ping = await client.callTool({ name: "ping", arguments: {} });
      expect(JSON.stringify(ping.content)).toContain('\\"ok\\":true');
    } finally {
      await client.close();
    }
  });

  it("accepts the client secret through HTTP Basic too", async () => {
    const tokens = await signIn({ basic: true });
    expect(tokens.access_token).toBeTruthy();
  });

  it("rejects a wrong client secret", async () => {
    const { code, verifier } = await authorize();
    const res = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CLAUDE_REDIRECT_URI }, "wrong-secret");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_client" });
  });

  it("rejects a wrong PKCE verifier and a reused code", async () => {
    const { code, verifier } = await authorize();
    const bad = await token({ grant_type: "authorization_code", code, code_verifier: "x".repeat(43), redirect_uri: CLAUDE_REDIRECT_URI });
    expect(bad.status).toBe(400);

    const ok = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CLAUDE_REDIRECT_URI });
    expect(ok.status).toBe(200);
    const reused = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CLAUDE_REDIRECT_URI });
    expect(reused.status).toBe(400);
  });

  it("refuses an unknown client and an unregistered redirect URI", async () => {
    const { challenge } = pkce();
    const unknown = await fetch(authorizeUrl({ client_id: "someone-else", code_challenge: challenge }), { redirect: "manual" });
    expect(unknown.status).toBe(400);
    const elsewhere = await fetch(authorizeUrl({ redirect_uri: "https://evil.example/cb", code_challenge: challenge }), { redirect: "manual" });
    expect(elsewhere.status).toBe(400);
  });

  it("refreshes tokens and rejects expired or tampered access tokens", async () => {
    const tokens = await signIn();
    const refreshed = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string };

    expect((await callMcp(next.access_token)).status).toBe(200);
    expect((await callMcp(`${next.access_token}x`)).status).toBe(401);
    expect((await callMcp(tokens.refresh_token)).status).toBe(401);

    clock += (ACCESS_TOKEN_TTL_SECONDS + 1) * 1000;
    expect((await callMcp(next.access_token)).status).toBe(401);
  });
});

describe("refresh token rotation", () => {
  it("lets each refresh token work once and revokes the sign-in when an old one comes back", async () => {
    const first = await signIn();
    const second = await refresh(first.refresh_token);
    const third = await refresh(second.refresh_token);
    expect((await callMcp(third.access_token)).status).toBe(200);

    // The first refresh token was replaced twice: whoever presents it has a stolen copy.
    const replay = await token({ grant_type: "refresh_token", refresh_token: first.refresh_token });
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });

    // Everything issued for that sign-in stops working, the newest tokens included.
    expect((await callMcp(third.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: third.refresh_token })).status).toBe(400);

    // Other sign-ins are not affected.
    const other = await signIn();
    expect((await callMcp(other.access_token)).status).toBe(200);
  });

  it("refuses a refresh that asks for more scope than the sign-in had", async () => {
    const first = await signIn();
    const wider = await token({ grant_type: "refresh_token", refresh_token: first.refresh_token, scope: "flomo admin" });
    expect(wider.status).toBe(400);
    expect(await wider.json()).toMatchObject({ error: "invalid_scope" });
    // The refused request didn't use up the refresh token.
    const same = await token({ grant_type: "refresh_token", refresh_token: first.refresh_token, scope: "flomo" });
    expect(same.status).toBe(200);
  });

  it("accepts a retry of the refresh token it just replaced, for a short while", async () => {
    const first = await signIn();
    await refresh(first.refresh_token);
    const retried = await refresh(first.refresh_token);
    expect((await callMcp(retried.access_token)).status).toBe(200);
    // The retry's refresh token carries on the sign-in as usual.
    const next = await refresh(retried.refresh_token);
    expect((await callMcp(next.access_token)).status).toBe(200);
  });

  it("treats the replaced refresh token as a replay once the grace period is over", async () => {
    const first = await signIn();
    const second = await refresh(first.refresh_token);
    clock += REFRESH_GRACE_MS + 1;
    expect((await token({ grant_type: "refresh_token", refresh_token: first.refresh_token })).status).toBe(400);
    expect((await callMcp(second.access_token)).status).toBe(401);
  });

  it("keeps sign-ins across restarts with STATE_FILE, and refuses ones it doesn't know", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flomo-remote-"));
    const stateFile = join(dir, "state", "grants.json");
    try {
      await new Promise((resolve) => server.close(resolve));
      await start({ STATE_FILE: stateFile });
      const first = await signIn();
      const second = await refresh(first.refresh_token);
      expect(JSON.parse(readFileSync(stateFile, "utf8"))).toMatchObject({ version: 1 });

      await new Promise((resolve) => server.close(resolve));
      await start({ STATE_FILE: stateFile });
      clock += REFRESH_GRACE_MS + 1;
      // The replay is still recognised after the restart...
      expect((await token({ grant_type: "refresh_token", refresh_token: first.refresh_token })).status).toBe(400);
      expect((await callMcp(second.access_token)).status).toBe(401);

      // ...and a sign-in the file has never seen is refused.
      await new Promise((resolve) => server.close(resolve));
      await start();
      const elsewhere = await signIn();
      await new Promise((resolve) => server.close(resolve));
      await start({ STATE_FILE: stateFile });
      expect((await callMcp(elsewhere.access_token)).status).toBe(401);
      expect((await token({ grant_type: "refresh_token", refresh_token: elsewhere.refresh_token })).status).toBe(400);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("token audience", () => {
  it("refuses tokens issued by another server that shares the client secret", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flomo-remote-"));
    const shared = { STATE_FILE: join(dir, "state.json") };
    try {
      await new Promise((resolve) => server.close(resolve));
      await start(shared);
      const tokens = await signIn();

      // Same URL, same sign-in records: the tokens still work after a restart...
      await new Promise((resolve) => server.close(resolve));
      await start(shared);
      expect((await callMcp(tokens.access_token)).status).toBe(200);

      // ...so only the audience can be what refuses them at another URL.
      await new Promise((resolve) => server.close(resolve));
      await start({ ...shared, PUBLIC_URL: "http://127.0.0.1" });
      expect((await callMcp(tokens.access_token)).status).toBe(401);
      const res = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, resource: "http://127.0.0.1/mcp" });
      expect(res.status).toBe(400);
      const plain = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });
      expect(plain.status).toBe(400);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("issues the flomo scope when none is asked for, and refuses any other", async () => {
    const { verifier, challenge } = pkce();
    const params = new URL(authorizeUrl({ code_challenge: challenge }));
    params.searchParams.delete("scope");
    const res = await fetch(params, { redirect: "manual" });
    const code = new URL(res.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const exchanged = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CLAUDE_REDIRECT_URI });
    const tokens = (await exchanged.json()) as { access_token: string; scope?: string };
    expect(tokens.scope).toBe("flomo");
    expect((await callMcp(tokens.access_token)).status).toBe(200);

    const other = await fetch(authorizeUrl({ code_challenge: pkce().challenge, scope: "read" }), { redirect: "manual" });
    const location = other.headers.get("location");
    expect(location === null ? null : new URL(location).searchParams.get("code")).toBeNull();
  });

  it("refuses a resource indicator that names another server", async () => {
    const { challenge } = pkce();
    const res = await fetch(authorizeUrl({ code_challenge: challenge, resource: "https://other.example/mcp" }), { redirect: "manual" });
    const location = res.headers.get("location");
    expect(location === null ? null : new URL(location).searchParams.get("code")).toBeNull();
    if (location !== null) {
      expect(new URL(location).searchParams.get("error")).toBe("invalid_target");
    }

    const { code, verifier } = await authorize();
    const exchange = await token({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: CLAUDE_REDIRECT_URI,
      resource: "https://other.example/mcp",
    });
    expect(exchange.status).toBe(400);
    expect(await exchange.json()).toMatchObject({ error: "invalid_target" });

    const tokens = await signIn();
    const refreshed = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, resource: "https://other.example/mcp" });
    expect(refreshed.status).toBe(400);
    // A trailing slash on the right URL is fine.
    const ok = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, resource: "http://localhost/mcp/" });
    expect(ok.status).toBe(200);
  });
});

describe("authorization codes", () => {
  // The SDK rate-limits /authorize per IP, so this talks to the provider directly.
  it("keeps no pool that unauthenticated requests could fill", async () => {
    const provider = new SingleClientOAuthProvider({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      resource: new URL("http://localhost/mcp"),
      now: () => clock,
    });
    const client = (await provider.clientsStore.getClient(CLIENT_ID))!;
    const issue = async (challenge: string): Promise<string> => {
      let location = "";
      const res = { redirect: (_status: number, url: string) => void (location = url) } as unknown as ExpressResponse;
      await provider.authorize(client, { codeChallenge: challenge, redirectUri: CLAUDE_REDIRECT_URI, scopes: [] }, res);
      return new URL(location).searchParams.get("code") ?? "";
    };

    const owners = await issue("o".repeat(43));
    for (let i = 0; i < 1000; i++) {
      await issue("x".repeat(43));
    }
    await expect(provider.challengeForAuthorizationCode(client, owners)).resolves.toBe("o".repeat(43));
    await expect(provider.exchangeAuthorizationCode(client, owners, undefined, CLAUDE_REDIRECT_URI)).resolves.toHaveProperty("access_token");
    // Used once, then refused; a tampered code is refused too.
    await expect(provider.challengeForAuthorizationCode(client, owners)).rejects.toThrow(/authorization code/);
    const another = await issue("o".repeat(43));
    await expect(provider.challengeForAuthorizationCode(client, `${another}x`)).rejects.toThrow(/authorization code/);
    clock += 5 * 60 * 1000 + 1;
    await expect(provider.challengeForAuthorizationCode(client, another)).rejects.toThrow(/authorization code/);
  });

  it("never forgets a redeemed code before it expires, and waits instead when the list is full", async () => {
    const provider = new SingleClientOAuthProvider({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      resource: new URL("http://localhost/mcp"),
      now: () => clock,
    });
    const client = (await provider.clientsStore.getClient(CLIENT_ID))!;
    const issue = async (): Promise<string> => {
      let location = "";
      const res = { redirect: (_status: number, url: string) => void (location = url) } as unknown as ExpressResponse;
      await provider.authorize(client, { codeChallenge: "c".repeat(43), redirectUri: CLAUDE_REDIRECT_URI, scopes: [] }, res);
      return new URL(location).searchParams.get("code") ?? "";
    };
    const redeem = async (code: string) => provider.exchangeAuthorizationCode(client, code, undefined, CLAUDE_REDIRECT_URI);

    const first = await issue();
    await redeem(first);
    for (let i = 0; i < 999; i++) {
      await redeem(await issue());
    }
    // 1000 redeemed codes are remembered: the first is still refused, and new ones must wait.
    await expect(redeem(first)).rejects.toThrow(/authorization code/);
    const waiting = await issue();
    await expect(redeem(waiting)).rejects.toThrow(/try again shortly/);
    // Once the remembered codes expire there is room again; the expired codes stay refused.
    clock += 5 * 60 * 1000 + 1;
    await expect(redeem(first)).rejects.toThrow(/authorization code/);
    await expect(redeem(await issue())).resolves.toHaveProperty("access_token");
  });
});

describe("authorization codes across servers", () => {
  it("refuses a code from another instance or from before a restart", async () => {
    const { code, verifier } = await authorize();
    await new Promise((resolve) => server.close(resolve));
    await start();
    const res = await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CLAUDE_REDIRECT_URI });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_grant" });
  });
});

describe("HTTP Basic client authentication", () => {
  it("reads a form-encoded space in the client ID", async () => {
    await new Promise((resolve) => server.close(resolve));
    await start({ OAUTH_CLIENT_ID: "my claude" });
    const { verifier, challenge } = pkce();
    const auth = await fetch(authorizeUrl({ client_id: "my claude", code_challenge: challenge }), { redirect: "manual" });
    const code = new URL(auth.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const res = await fetch(`${base}/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(`my+claude:${CLIENT_SECRET}`).toString("base64")}`,
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CLAUDE_REDIRECT_URI }),
    });
    expect(res.status).toBe(200);
  });
});

describe("error handling", () => {
  it("answers a malformed MCP body with a parse error and keeps its text out of the logs", async () => {
    const tokens = await signIn();
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_note","arguments":{"content":"my secret diary entry"',
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ jsonrpc: "2.0", error: { code: -32700 } });
    } finally {
      console.error = original;
    }
    expect(lines.join("\n")).not.toContain("secret diary");
    expect(lines.join("\n")).toContain("entity.parse.failed");
  });
});

describe("dynamic client registration", () => {
  beforeEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    await start({ OAUTH_APPROVAL_PASSWORD: APPROVAL_PASSWORD });
  });

  it("advertises the registration endpoint", async () => {
    const as = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(as.registration_endpoint).toBe("http://localhost/register");
    expect(as.token_endpoint_auth_methods_supported).toContain("none");
  });

  it("registers a public client for Claude's callback only", async () => {
    const client = await register();
    expect(client.client_id).toMatch(/^dcr\./);
    expect(client.token_endpoint_auth_method).toBe("none");
    expect(client.client_secret).toBeUndefined();
    expect(client.redirect_uris).toEqual([CLAUDE_REDIRECT_URI]);

    const elsewhere = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"], client_name: "x" }),
    });
    expect(elsewhere.status).toBe(400);
    expect(await elsewhere.json()).toMatchObject({ error: "invalid_client_metadata" });
  });

  it("asks for the approval password before issuing a code, then serves the tools", async () => {
    const { client_id } = await register();
    const { verifier, challenge } = pkce();

    const page = await fetch(authorizeUrl({ client_id, code_challenge: challenge }), { redirect: "manual" });
    expect(page.status).toBe(200);
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    const html = await page.text();
    expect(html).toContain(`<code>${CLAUDE_REDIRECT_URI}</code>`);
    expect(html).toContain('name="password"');
    expect(html).toContain(`value="${challenge}"`);

    const wrong = await approve(client_id, challenge, "wrong password!");
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("location")).toBeNull();

    const ok = await approve(client_id, challenge, APPROVAL_PASSWORD);
    expect(ok.status).toBe(302);
    const location = new URL(ok.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(CLAUDE_REDIRECT_URI);
    expect(location.searchParams.get("state")).toBe("state-123");

    const res = await fetch(`${base}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id,
        code: location.searchParams.get("code") ?? "",
        code_verifier: verifier,
        redirect_uri: CLAUDE_REDIRECT_URI,
      }),
    });
    expect(res.status).toBe(200);
    const tokens = (await res.json()) as { access_token: string; refresh_token: string };
    expect((await callMcp(tokens.access_token)).status).toBe(200);

    const refreshed = await fetch(`${base}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id, refresh_token: tokens.refresh_token }),
    });
    expect(refreshed.status).toBe(200);
  });

  it("locks the form after repeated wrong passwords", async () => {
    const { client_id } = await register();
    const { challenge } = pkce();
    for (let i = 0; i < 10; i++) {
      expect((await approve(client_id, challenge, `wrong-${i}-password`)).status).toBe(401);
    }
    expect((await approve(client_id, challenge, APPROVAL_PASSWORD)).status).toBe(429);
    clock += 15 * 60 * 1000 + 1;
    expect((await approve(client_id, challenge, APPROVAL_PASSWORD)).status).toBe(302);
  });

  it("counts wrong passwords per client IP, as nginx reports it", async () => {
    const { client_id } = await register();
    const { challenge } = pkce();
    // nginx appends the real client address; anything the client sent stays in front of it.
    const attacker = { "X-Forwarded-For": "198.51.100.7, 203.0.113.5" };
    for (let i = 0; i < 10; i++) {
      expect((await approve(client_id, challenge, `wrong-${i}-password`, attacker)).status).toBe(401);
    }
    expect((await approve(client_id, challenge, APPROVAL_PASSWORD, attacker)).status).toBe(429);
    // Claiming to be someone else in the forwarded header doesn't escape the lock...
    expect((await approve(client_id, challenge, APPROVAL_PASSWORD, { "X-Forwarded-For": "198.51.100.8, 203.0.113.5" })).status).toBe(429);
    // ...and the owner, at another address, isn't locked out.
    expect((await approve(client_id, challenge, APPROVAL_PASSWORD, { "X-Forwarded-For": "198.51.100.7" })).status).toBe(302);
  });

  it("rejects forged client IDs", async () => {
    const { client_id } = await register();
    const { challenge } = pkce();
    const forged = `${client_id.slice(0, -2)}xx`;
    const res = await fetch(authorizeUrl({ client_id: forged, code_challenge: challenge }), { redirect: "manual" });
    expect(res.status).toBe(400);
  });

  it("is off without an approval password", async () => {
    await new Promise((resolve) => server.close(resolve));
    await start();
    const res = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: [CLAUDE_REDIRECT_URI] }),
    });
    expect(res.status).toBe(404);
  });
});

describe("trustProxy", () => {
  it("trusts forwarded addresses only from local or private proxies, up to the hop count", () => {
    const trust = trustProxy(1);
    expect(trust("127.0.0.1", 0)).toBe(true);
    expect(trust("172.19.0.3", 0)).toBe(true);
    expect(trust("::ffff:10.1.2.3", 0)).toBe(true);
    expect(trust("::1", 0)).toBe(true);
    expect(trust("203.0.113.5", 0)).toBe(false);
    expect(trust("2001:db8::1", 0)).toBe(false);
    expect(trust("172.19.0.3", 1)).toBe(false);
    expect(trustProxy(0)("127.0.0.1", 0)).toBe(false);
  });
});

describe("config", () => {
  it("requires https, an origin-only URL and a long secret", () => {
    const valid = { PUBLIC_URL: "https://flomo.example.com", OAUTH_CLIENT_ID: "id", OAUTH_CLIENT_SECRET: CLIENT_SECRET };
    expect(loadConnectorConfig(valid).mcpUrl.href).toBe("https://flomo.example.com/mcp");
    expect(() => loadConnectorConfig({ ...valid, PUBLIC_URL: "http://flomo.example.com" })).toThrow(/https/);
    expect(() => loadConnectorConfig({ ...valid, PUBLIC_URL: "https://flomo.example.com/x" })).toThrow(/origin/);
    expect(() => loadConnectorConfig({ ...valid, OAUTH_CLIENT_SECRET: "short" })).toThrow(/32/);
    expect(() => loadConnectorConfig({ ...valid, OAUTH_APPROVAL_PASSWORD: "short" })).toThrow(/12/);
    expect(loadConnectorConfig(valid).oauthApprovalPassword).toBeUndefined();
  });

  it("listens on loopback unless HOST says otherwise", () => {
    const valid = { PUBLIC_URL: "https://flomo.example.com", OAUTH_CLIENT_ID: "id", OAUTH_CLIENT_SECRET: CLIENT_SECRET };
    expect(loadConnectorConfig(valid).host).toBe("127.0.0.1");
    expect(loadConnectorConfig({ ...valid, HOST: "0.0.0.0" }).host).toBe("0.0.0.0");
  });
});

async function register(callback = CLAUDE_REDIRECT_URI): Promise<{ client_id: string; client_secret?: string; token_endpoint_auth_method: string; redirect_uris: string[] }> {
  const res = await requestRegistration([callback]);
  expect(res.status).toBe(201);
  return (await res.json()) as Awaited<ReturnType<typeof register>>;
}

function requestRegistration(redirect_uris: string[]) {
  return fetch(`${base}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude",
      redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "client_secret_post",
    }),
  });
}

function approve(clientId: string, challenge: string, password: string, headers: Record<string, string> = {}, callback = CLAUDE_REDIRECT_URI, resource = "http://localhost/mcp"): Promise<Response> {
  return fetch(`${base}/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: callback,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "state-123",
      scope: "flomo",
      resource,
      password,
    }),
  });
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function authorizeUrl(overrides: Record<string, string>): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: CLAUDE_REDIRECT_URI,
    code_challenge_method: "S256",
    state: "state-123",
    scope: "flomo",
    resource: "http://localhost/mcp",
    ...overrides,
  });
  return `${base}/authorize?${params}`;
}

async function authorize(): Promise<{ code: string; verifier: string }> {
  const { verifier, challenge } = pkce();
  const res = await fetch(authorizeUrl({ code_challenge: challenge }), { redirect: "manual" });
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location") ?? "");
  expect(`${location.origin}${location.pathname}`).toBe(CLAUDE_REDIRECT_URI);
  expect(location.searchParams.get("state")).toBe("state-123");
  return { code: location.searchParams.get("code") ?? "", verifier };
}

function token(params: Record<string, string>, secret = CLIENT_SECRET, basic = false): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  const body = new URLSearchParams(params);
  if (basic) {
    headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(secret)}`).toString("base64")}`;
  } else {
    body.set("client_id", CLIENT_ID);
    body.set("client_secret", secret);
  }
  return fetch(`${base}/token`, { method: "POST", headers, body });
}

async function signIn(options: { basic?: boolean; secret?: string } = {}) {
  const { code, verifier } = await authorize();
  const res = await token(
    { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CLAUDE_REDIRECT_URI, resource: "http://localhost/mcp" },
    options.secret ?? CLIENT_SECRET,
    options.basic,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as { access_token: string; refresh_token: string; token_type: string; expires_in: number };
}

async function refresh(refreshToken: string): Promise<{ access_token: string; refresh_token: string }> {
  const res = await token({ grant_type: "refresh_token", refresh_token: refreshToken });
  expect(res.status).toBe(200);
  return (await res.json()) as { access_token: string; refresh_token: string };
}

function callMcp(accessToken: string): Promise<Response> {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
}

async function remoteClient(access: string) {
  const client = new Client({ name: "fixture", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + access } },
    }),
  );
  return client;
}

async function restartReadOnly(env: Record<string, string> = {}) {
  await new Promise((resolve) => server.close(resolve));
  await start(env, { ...flomo, readOnly: true, authorization: "Bearer synthetic" });
}

it("reads a fixture, refreshes after restart and revokes a single Claude grant", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oauth-"));
  const env = { STATE_FILE: join(dir, "state.json") };
  const original = fetch;
  vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) =>
    String(url).startsWith("https://flomoapp.com/")
      ? Response.json({ data: [{ slug: "demo", content: "sample", updated_at: 1710000100 }] })
      : original(url, init),
  );
  try {
    await restartReadOnly(env);
    const first = await signIn();
    const client = await remoteClient(first.access_token);
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("create_note");
      const result = await client.callTool({ name: "list_notes", arguments: {} });
      expect(JSON.stringify(result.content)).toContain("demo");
      expect((await client.callTool({ name: "sync_notes", arguments: {} })).isError).toBeFalsy();
    } finally {
      await client.close();
    }
    await restartReadOnly(env);
    const next = await refresh(first.refresh_token);
    const rebuilt = await remoteClient(next.access_token);
    try {
      const result = await rebuilt.callTool({ name: "get_sync_status", arguments: {} });
      expect(JSON.parse((result.content as { text: string }[])[0].text)).toMatchObject({
        synced: false,
        totalCached: 0,
      });
    } finally {
      await rebuilt.close();
    }
    expect((await callMcp(next.access_token)).status).toBe(200);
    const otherLogin = await signIn();
    expect((await callMcp(otherLogin.access_token)).status).toBe(200);
    const response = await fetch(base + "/revoke", {
      method: "POST",
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        token: next.refresh_token,
      }),
    });
    expect(response.status).toBe(200);
    expect((await callMcp(next.access_token)).status).toBe(401);
    expect((await callMcp(otherLogin.access_token)).status).toBe(200);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("isolates ChatGPT registration, code exchange, refresh and revocation from Claude", async ({ onTestFinished }) => {
  const callback = CHATGPT_CALLBACK;
  const dir = mkdtempSync(join(tmpdir(), "chat-test-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    STATE_FILE: join(dir, "state.json"),
    OAUTH_APPROVAL_PASSWORD: APPROVAL_PASSWORD,
    OAUTH_CHATGPT: "true",
  };
  const original = fetch;
  vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) =>
    String(url).startsWith("https://flomoapp.com/")
      ? Response.json({ data: [{ slug: "chat-fixture", content: "sample" }] })
      : original(url, init),
  );
  await restartReadOnly(env);
  const claude = await register();
  for (const callbacks of [[callback, CLAUDE_REDIRECT_URI], [callback + "/"], [callback + "?extra=1"]]) {
    expect((await requestRegistration(callbacks)).status).toBe(400);
  }
  const metadata = await (await fetch(base + "/.well-known/oauth-authorization-server")).json();
  expect(metadata).toMatchObject({ issuer: "http://localhost/", authorization_response_iss_parameter_supported: true });
  const resource = await (await fetch(base + "/.well-known/oauth-protected-resource/mcp")).json();
  expect(resource).toMatchObject({ authorization_servers: ["http://localhost/"] });
  const chat = await register(callback);
  const { challenge, verifier } = pkce();
  const implicit = new URL(authorizeUrl({ client_id: chat.client_id, code_challenge: challenge }));
  implicit.searchParams.delete("redirect_uri");
  const page = await (await fetch(implicit)).text();
  expect(page).toContain("授权 ChatGPT");
  expect(page).toContain(`<code>${callback}</code>`);
  expect((await approve(chat.client_id, challenge, APPROVAL_PASSWORD)).status).toBe(400);
  const invalid = await approve(chat.client_id, challenge, APPROVAL_PASSWORD, {}, callback, "https://other.example/mcp");
  const error = new URL(invalid.headers.get("location")!).searchParams;
  expect(error.get("error")).toBe("invalid_target");
  expect(error.get("iss")).toBe("http://localhost/");
  const response = await approve(chat.client_id, challenge, APPROVAL_PASSWORD, {}, callback);
  expect(new URL(response.headers.get("location")!).searchParams.get("iss")).toBe("http://localhost/");
  expect(response.status).toBe(302);
  const code = new URL(response.headers.get("location")!).searchParams.get("code")!;
  const post = (path: string, client_id: string, args: Record<string, string>) =>
    fetch(base + path, { method: "POST", body: new URLSearchParams({ client_id, ...args }) });
  const exchange = { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: callback };
  expect((await post("/token", claude.client_id, exchange)).status).toBe(400);
  const result = await post("/token", chat.client_id, exchange);
  expect(result.status).toBe(200);
  const { access_token, refresh_token } = (await result.json()) as { access_token: string; refresh_token: string };
  await restartReadOnly(env);
  const connected = await remoteClient(access_token);
  try {
    const read = await connected.callTool({ name: "list_notes", arguments: {} });
    expect(JSON.stringify(read.content)).toContain("chat-fixture");
  } finally {
    await connected.close();
  }
  const renew = { grant_type: "refresh_token", refresh_token };
  expect((await post("/token", claude.client_id, renew)).status).toBe(400);
  expect((await post("/token", chat.client_id, renew)).status).toBe(200);
  await post("/revoke", claude.client_id, { token: access_token });
  expect((await callMcp(access_token)).status).toBe(200);
  const other = await signIn();
  await post("/revoke", chat.client_id, { token: access_token });
  expect((await callMcp(access_token)).status).toBe(401);
  expect((await callMcp(other.access_token)).status).toBe(200);
  const retry = pkce();
  const reconnect = await approve(chat.client_id, retry.challenge, APPROVAL_PASSWORD, {}, callback);
  const nextCode = new URL(reconnect.headers.get("location")!).searchParams.get("code")!;
  expect(
    (await post("/token", chat.client_id, { ...exchange, code: nextCode, code_verifier: retry.verifier })).status,
  ).toBe(200);
});

it.each(["automatic", "explicit"])("reviews three years over stdio and OAuth with %s sync and zero writes", async (mode) => {
  const slugs = ["2022", "2023", "2024"].flatMap((year) =>
    Array.from({ length: 42 }, (_, i) => year + "-" + String(i + 10)),
  );
  const rows = slugs.map((slug, i) => ({
    slug,
    content: "<p>decision #work/team</p>",
    created_at: slug.slice(0, 4) + "-01-01T00:00:00+08:00",
    updated_at: 1710000000 + i,
  }));
  rows[100].content += " unique-match";
  rows.push(
    { ...rows[0], slug: "skip", content: "decision #work/team #private/a" },
    { ...rows[0], slug: "outside", created_at: "2025-01-01T00:00:00+08:00" },
  );
  let writes = 0;
  const positions: Array<[string | null, string | null]> = [];
  const upstream = createServer((req, res) => {
    if (req.method !== "GET") writes++;
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname.endsWith("/latest_updated_desc")) {
      res.end(JSON.stringify({ data: rows.slice(-1) }));
      return;
    }
    const params = url.searchParams;
    positions.push([params.get("latest_slug"), params.get("latest_updated_at")]);
    const offset = rows.findIndex((r) => r.slug === params.get("latest_slug")) + 1;
    res.end(JSON.stringify({ data: rows.slice(offset, offset + Number(params.get("limit") ?? 200)) }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + (upstream.address() as AddressInfo).port;
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  const local = new Client({ name: "local", version: "1" });
  try {
    await local.connect(
      new StdioClientTransport({
        command: process.execPath,
        cwd: dir,
        args: ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../../src/index.ts", import.meta.url))],
        env: {
          FLOMO_BASE_URL: origin,
          FLOMO_READ_ONLY: "true",
          FLOMO_AUTHORIZATION: "Bearer synthetic",
          LOG_LEVEL: "error",
        },
      }),
    );
    await new Promise((resolve) => server.close(resolve));
    await start({}, { ...flomo, baseUrl: origin, authorization: "Bearer synthetic", readOnly: true });
    const remote = await remoteClient((await signIn()).access_token);
    try {
      for (const client of [local, remote]) {
        const call = (name: string, args: Record<string, unknown>) => tool(client, name, args);
        expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("create_note");
        const scope = "all_synced_notes";
        positions.length = 0;
        const unique = { scope, query: "unique-match", projection: "metadata" };
        if (mode === "automatic") {
          expect((await call("list_notes", {})).items[0].slug).toBe("outside");
          expect(await call("get_sync_status", {})).toMatchObject({ synced: false });
          expect(positions).toHaveLength(0);
          expect(await call("search_notes", unique)).toMatchObject({
            refresh: { ok: true }, scope: { complete: true }, items: [{ slug: "2024-26" }],
          });
          expect(positions).toHaveLength(1);
        } else {
          expect(await call("sync_notes", { pageSize: 60, maxPages: 1 })).toMatchObject({
            complete: false, stopReason: "max_pages",
          });
          expect(await call("search_notes", unique)).toMatchObject({
            scope: { complete: false }, page: { hasMore: false }, items: [],
          });
          expect(await call("sync_notes", {})).toMatchObject({ complete: true, stopReason: "end" });
          expect(positions).toHaveLength(2);
          expect(positions[1]).toEqual([rows[59].slug, String(rows[59].updated_at)]);
          expect(await call("search_notes", unique)).toMatchObject({
            scope: { complete: true }, items: [{ slug: "2024-26" }],
          });
        }
        expect((await call("search_notes", { scope, query: "absent-keyword" })).items).toEqual([]);
        for (const name of ["list_notes", "search_notes"]) {
          const seen: string[] = [];
          let pages = 0;
          let cursor: string | undefined;
          do {
            const result = await call(name, {
              scope,
              projection: "metadata",
              tags: ["work"],
              excludeTags: ["private"],
              createdFrom: "2021-12-31T16:00:00Z",
              createdTo: "2024-12-31T16:00:00Z",
              order: "asc",
              limit: 37,
              ...(name === "search_notes" ? { query: "decision" } : {}),
              cursor,
            });
            expect(result.scope.complete).toBe(true);
            for (const item of result.items) {
              expect(Object.keys(item).sort()).toEqual(["createdAt", "slug", "tags", "updatedAt", "url"]);
              expect(item.url).toBe("https://v.flomoapp.com/mine/?memo_id=" + item.slug);
              seen.push(item.slug);
            }
            expect(seen.length).toBeLessThanOrEqual(slugs.length);
            pages++;
            cursor = result.page.nextCursor;
            expect(result.page.hasMore).toBe(Boolean(cursor));
          } while (cursor);
          expect(pages).toBe(4);
          expect(seen).toEqual(slugs);
        }
        expect((await call("get_note", { scope, slug: "2022-10" })).memo).toMatchObject({
          content: "decision #work/team",
          createdAt: "2021-12-31T16:00:00.000Z",
        });
      }
      expect(writes).toBe(0);
    } finally {
      await remote.close();
    }
  } finally {
    await local.close();
    upstream.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

it("documents the current isolation gap between two grants on the same account", async () => {
  const original = fetch;
  vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) =>
    String(url).startsWith("https://flomoapp.com/")
      ? Response.json({
          data: [
            { slug: "open", content: "demo #public", created_at: 1710000100 },
            { slug: "hidden", content: "demo #restricted", created_at: 1710000000 },
          ],
        })
      : original(url, init),
  );
  await restartReadOnly();
  const owner = await remoteClient((await signIn()).access_token);
  const limited = await remoteClient((await signIn()).access_token);
  const scope = "all_synced_notes";
  try {
    const first = await tool(owner, "list_notes", { scope, limit: 1 });
    expect((await tool(limited, "search_notes", { scope, query: "demo", tags: ["public"] })).items).toHaveLength(1);
    expect((await tool(limited, "get_sync_status")).totalCached).toBe(2);
    expect((await tool(limited, "list_tags", { scope })).tags).toContainEqual({ tag: "#restricted", count: 1 });
    expect((await tool(limited, "random_note", { refresh: false, tags: ["restricted"] })).memo.slug).toBe("hidden");
    expect((await tool(limited, "get_note", { scope, slug: "hidden" })).memo.content).toContain("#restricted");
    const resume = { scope, limit: 1, cursor: first.page.nextCursor };
    expect((await tool(limited, "list_notes", resume)).items[0].slug).toBe("hidden");
    expect((await callMcp("unknown")).status).toBe(401);
    await tool(owner, "sync_notes");
    expect((await tool(limited, "list_notes", resume, true)).error.code).toBe("CURSOR_EXPIRED");
    vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) =>
      String(url).startsWith("https://flomoapp.com/") ? new Response("", { status: 401 }) : original(url, init),
    );
    const fallback = await tool(limited, "random_note", { refresh: true, tags: ["restricted"] });
    expect(fallback.refresh.fallback).toBe("session_sync_cache");
    expect(fallback.memo.slug).toBe("hidden");
  } finally {
    await owner.close();
    await limited.close();
  }
});

// This runs only against the disposable Compose project created by CI.
it.runIf(process.env.FLOMO_COMPOSE_SMOKE === "1")(
  "reads a fixture through the Compose gateway and refreshes after recreation",
  async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const exec = promisify(execFile);
    const compose = (...args: string[]) =>
      exec("docker", ["compose", ...args], {
        cwd: "deploy/docker",
        timeout: 120000,
      });
    if (!process.env.COMPOSE_PROJECT_NAME?.startsWith("flomo-ci-")) throw new Error("Expected disposable CI project");
    const localBase = base;
    base = "http://127.0.0.1:8787";
    try {
      const verifyIsolation = async () => {
        await compose("exec", "-T", "server", "sh", "-ec", 'test "$(id -u)" != 0 && test -w /data');
        await compose(
          "exec",
          "-T",
          "server",
          "node",
          "-e",
          `
        const req = require("node:http").request({host:"gateway",port:3128,method:"CONNECT",path:"denied.invalid:443"});
        req.on("connect",(res,socket)=>{ socket.destroy(); process.exitCode = res.statusCode === 403 ? 0 : 1; });
        req.end();
      `,
        );
        const logs = await compose("logs", "--no-color", "--no-log-prefix", "gateway");
        expect((logs.stdout + logs.stderr).split("\n")).toContainEqual(
          expect.stringMatching(/"target":"denied\.invalid:443","reason":"host not allowed"/),
        );
      };
      await verifyIsolation();
      const secret = process.env.FLOMO_TEST_SECRET;
      if (!secret) throw new Error("Missing synthetic credential");
      const first = await signIn({ secret });
      // Only this CI override changes the synthetic Web credential. Keep the OAuth secret and volume.
      const recreate = async (credential: "expired" | "renewed" | "rollback") => {
        await exec("docker", ["compose", "up", "-d", "--wait", "--force-recreate", "--no-build", "--pull", "never"], {
          cwd: "deploy/docker",
          timeout: 120000,
          env: {
            ...process.env,
            CI_WEB_CREDENTIAL: credential === "rollback" ? "synthetic" : credential,
            ...(credential === "rollback" ? { CI_CONNECTOR_IMAGE: "flomo-ci-previous:local" } : {}),
          },
        });
      };
      const rotate = async (refreshToken: string) => {
        const response = await token({ grant_type: "refresh_token", refresh_token: refreshToken }, secret);
        expect(response.status).toBe(200);
        return await response.json() as { access_token: string; refresh_token: string };
      };
      // The loopback upstream disappears on recreation. Never print request headers or payloads.
      const verifyColdRead = async (access: string, stage: "previous" | "expired" | "renewed") => {
        const image = await compose("exec", "-T", "server", "node", "-p", "require('./package.json').version");
        expect(image.stdout.trim()).toBe(stage === "previous" ? "0.2.3" : JSON.parse(readFileSync("package.json", "utf8")).version);
        await compose("exec", "-d", "server", "node", "-e", `
          let writes = 0;
          const expected = process.argv[1] === "previous" ? "synthetic" : "renewed";
          require("node:http").createServer((req,res) => {
            if (req.method !== "GET") { writes++; return res.writeHead(405).end(); }
            if (req.url === "/checks") return res.end(JSON.stringify({writes}));
            if (req.headers.authorization !== "Bearer " + expected) return res.writeHead(401).end();
            res.end(JSON.stringify({data:[{slug:"compose-fixture",content:"sample",updated_at:1710000000}]}));
          }).listen(8999,"127.0.0.1");
        `, stage);
        const checks = () => compose("exec", "-T", "server", "node", "-e",
          'fetch("http://127.0.0.1:8999/checks").then(r => r.json()).then(({writes}) => process.exitCode = writes ? 1 : 0)');
        await vi.waitFor(checks, { timeout: 10000, interval: 250 });
        const client = await remoteClient(access);
        try {
          expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("create_note");
          expect(await tool(client, "get_sync_status")).toMatchObject({ synced: false, totalCached: 0 });
          const args = { scope: "all_synced_notes", query: "sample" };
          if (stage === "expired") {
            expect((await tool(client, "search_notes", args, true)).error.code).toBe("AUTH_EXPIRED");
            expect(await tool(client, "get_sync_status")).toMatchObject({ synced: false, totalCached: 0 });
          } else {
            const result = await tool(client, "search_notes", args);
            expect(result.items?.map((item: { slug: string }) => item.slug)).toEqual(["compose-fixture"]);
            expect(await tool(client, "get_sync_status")).toMatchObject({ synced: true, totalCached: 1 });
          }
          expect((await client.callTool({ name: "create_note", arguments: { content: "fixture" } })).isError).toBe(true);
          await checks();
        } finally {
          await client.close();
        }
      };
      await verifyColdRead(first.access_token, "previous");
      await recreate("expired");
      await verifyIsolation();
      const second = await rotate(first.refresh_token);
      await verifyColdRead(second.access_token, "expired");
      await recreate("renewed");
      const third = await rotate(second.refresh_token);
      await verifyColdRead(third.access_token, "renewed");
      const revoked = await fetch(base + "/revoke", {
        method: "POST",
        body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: secret, token: third.refresh_token }),
      });
      expect(revoked.status).toBe(200);
      expect((await callMcp(third.access_token)).status).toBe(401);
      expect((await token({ grant_type: "refresh_token", refresh_token: third.refresh_token }, secret)).status).toBe(400);
      await recreate("rollback");
      expect((await callMcp(third.access_token)).status).toBe(401);
      const rollback = await signIn({ secret });
      await verifyColdRead(rollback.access_token, "previous");
    } finally {
      base = localBase;
    }
  },
  180000,
);

async function tool(client: Client, name: string, args = {}, expectError = false) {
  const result = await client.callTool({ name, arguments: args });
  expect(Boolean(result.isError), name).toBe(expectError);
  return JSON.parse((result.content as { text: string }[])[0].text);
}

it("shares overlapping syncs across OAuth grants and recovers the queue after failure", async () => {
  await new Promise((resolve) => server.close(resolve));
  await start({}, { ...flomo, authorization: "Bearer synthetic", readOnly: false });
  const original = fetch;
  const row = (slug: string) => ({ slug, content: "fixture", updated_at: 1710000000 });
  const pending: Array<(response: Response) => void> = [];
  let writes = 0;
  vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) => {
    if (!String(url).startsWith("https://flomoapp.com/")) return original(url, init);
    if (init.method === "PUT") {
      writes++;
      return Response.json({ data: row("new") });
    }
    return new Promise<Response>((resolve) => pending.push(resolve));
  });
  const a = await remoteClient((await signIn()).access_token);
  const b = await remoteClient((await signIn()).access_token);
  const query = { scope: "all_synced_notes", query: "fixture" };
  try {
    const first = tool(a, "sync_notes");
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    const same = tool(b, "sync_notes");
    expect(await tool(b, "create_note", { content: "fixture" })).toMatchObject({ ok: true });
    expect(writes).toBe(1);
    expect(await tool(a, "get_sync_status")).toMatchObject({ syncing: true, synced: false });
    expect(pending).toHaveLength(1);
    pending[0](Response.json({ data: [row("old")] }));
    expect(await first).toMatchObject({ totalCached: 2 });
    expect(await same).toEqual(await first);

    const failed = tool(b, "sync_notes", {}, true);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    const queued = tool(a, "sync_notes", { full: true });
    const slugs = async () => (await tool(a, "search_notes", query)).items.map((m: { slug: string }) => m.slug).sort();
    expect(await slugs()).toEqual(["new", "old"]);
    expect(pending).toHaveLength(2);
    pending[1](new Response("", { status: 401 }));
    expect(await failed).toMatchObject({ error: { code: "AUTH_EXPIRED" } });
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    expect(await slugs()).toEqual(["new", "old"]);
    pending[2](Response.json({ data: [row("replacement")] }));
    expect(await queued).toMatchObject({ totalCached: 1 });
    expect(await slugs()).toEqual(["replacement"]);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

it("restores both registered apps and keeps the other app reading after either revocation", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "two-apps-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    STATE_FILE: join(dir, "state.json"),
    OAUTH_APPROVAL_PASSWORD: APPROVAL_PASSWORD,
    OAUTH_CHATGPT: "true",
  };
  const original = fetch;
  let writes = 0;
  vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) => {
    if (!String(url).startsWith("https://flomoapp.com/")) return original(url, init);
    if ((init.method ?? "GET") !== "GET") writes++;
    return Response.json({ data: [{ slug: "shared-fixture", content: "sample", updated_at: 1710000000 }] });
  });
  await restartReadOnly(env);

  const claude = await connectApp(CLAUDE_REDIRECT_URI);
  await claude.read();
  const chat = await connectApp(CHATGPT_CALLBACK);
  await chat.read();
  await restartReadOnly(env);
  for (const app of [claude, chat]) {
    await app.renew();
    await app.read();
  }
  for (const [removed, retained] of [[claude, chat], [chat, claude]]) {
    await removed.revoke();
    await removed.verifyDenied();
    await retained.read();
    await restartReadOnly(env);
    await removed.verifyDenied();
    await retained.read();
    await retained.renew();
    await retained.read();
    await removed.reconnect();
    await removed.read();
  }
  expect(writes).toBe(0);
});

async function connectApp(redirect_uri: string, resource = "http://localhost/mcp") {
  const { client_id } = await register(redirect_uri);
  const post = (path: string, params: Record<string, string>) =>
    fetch(base + path, { method: "POST", body: new URLSearchParams({ client_id, ...params }) });
  const exchange = async (params: Record<string, string>) => {
    const response = await post("/token", params);
    expect(response.status).toBe(200);
    return await response.json() as { access_token: string; refresh_token: string };
  };
  const login = async () => {
    const { challenge, verifier } = pkce();
    const response = await approve(client_id, challenge, APPROVAL_PASSWORD, {}, redirect_uri, resource);
    expect(response.status).toBe(302);
    const code = new URL(response.headers.get("location")!).searchParams.get("code")!;
    return exchange({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri });
  };
  let tokens = await login();
  return {
    open: () => remoteClient(tokens.access_token),
    async read(args: Record<string, unknown> = { scope: "all_synced_notes", projection: "metadata" }) {
      const client = await remoteClient(tokens.access_token);
      try {
        const names = (await client.listTools()).tools.map(t => t.name);
        expect(names).toHaveLength(8);
        expect(names).not.toContain("create_note");
        const result = await tool(client, "list_notes", args);
        expect(result.items.map((m: { slug: string }) => m.slug)).toEqual(["shared-fixture"]);
      } finally {
        await client.close();
      }
    },
    async renew() {
      tokens = await exchange({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });
    },
    async revoke() {
      expect((await post("/revoke", { token: tokens.refresh_token })).status).toBe(200);
    },
    async verifyDenied() {
      expect((await callMcp(tokens.access_token)).status).toBe(401);
      expect((await post("/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token })).status).toBe(400);
    },
    async reconnect() {
      tokens = await login();
    },
  };
}

it.runIf(process.env.FLOMO_WORKER_SMOKE === "1")("reads via workerd and restores rotated and revoked grants after eviction", async ({ onTestFinished }) => {
  const path = "../worker/runtime.mjs";
  const { startWorker } = await import(path);
  const dir = mkdtempSync(join(tmpdir(), "worker-"));
  const stats = { unexpected: 0, recent: 0, pages: 0, redirect: false };
  let worker = startWorker(dir, stats, null);
  onTestFinished(async () => {
    await worker.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  async function restart(chatGPT = false) {
    await worker.dispose();
    worker = startWorker(dir, stats, APPROVAL_PASSWORD, chatGPT);
  }
  base = "https://fixture.example.workers.dev";
  vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) => worker.dispatchFetch(String(url), init));
  expect((await fetch(base + "/mcp", { method: "POST" })).status).toBe(503);
  await restart();
  const endpoint = await (await fetch(base + "/")).text();
  expect(endpoint).toBe(base + "/mcp");
  const app = await connectApp(CLAUDE_REDIRECT_URI, endpoint);
  const client = await app.open();
  try {
    expect((await client.listTools()).tools.map(t => t.name)).not.toContain("create_note");
    expect((await client.callTool({ name: "create_note", arguments: { content: "fixture" } })).isError).toBe(true);
    const recent = await tool(client, "list_notes", { limit: 1 });
    expect(recent.items[0].slug).toBe("shared-fixture");
    expect(stats).toMatchObject({ recent: 1, pages: 0, unexpected: 0 });
    // Small manual steps, an oversized request, then the Worker default.
    for (const [total, maxPages] of [[200, 1], [2000, 9], [4000, 100], [6000], [8000], [10000]]) {
      const sync = await tool(client, "sync_notes", { maxPages });
      expect(sync.totalCached).toBe(total);
      expect(sync.complete).toBe(false);
    }
    expect((await tool(client, "sync_notes")).complete).toBe(true);
    expect(stats.pages).toBe(51);
  } finally {
    await client.close();
  }
  await restart();
  await app.renew();
  await restart();
  await app.renew();
  const restored = await app.open();
  try {
    expect(await tool(restored, "get_sync_status")).toMatchObject({ synced: false, totalCached: 0 });
    expect((await tool(restored, "list_notes", { limit: 1 })).items[0].slug).toBe("shared-fixture");
  } finally {
    await restored.close();
  }
  stats.redirect = true;
  await restart();
  const redirect = await app.open();
  try {
    expect((await redirect.callTool({ name: "list_notes", arguments: {} })).isError).toBe(true);
  } finally {
    await redirect.close();
  }
  await app.revoke();
  await restart();
  await app.verifyDenied();
  expect(stats.unexpected).toBe(0);
  await app.reconnect();
  stats.redirect = false;
  expect((await requestRegistration([CHATGPT_CALLBACK])).status).toBe(400);
  await restart(true);
  const chat = await connectApp(CHATGPT_CALLBACK, endpoint);
  await chat.read({ limit: 1 });
  await restart(true);
  for (const client of [app, chat]) {
    await client.renew();
    await client.read({ limit: 1 });
  }
  for (const [removed, retained] of [[chat, app], [app, chat]]) {
    await removed.revoke();
    await restart(true);
    await removed.verifyDenied();
    await retained.renew();
    await retained.read({ limit: 1 });
    await removed.reconnect();
    await removed.read({ limit: 1 });
  }
  await restart();
  await chat.verifyDenied();
  await app.renew();
  await app.read({ limit: 1 });
  await restart(true);
  await chat.renew();
  await chat.read({ limit: 1 });
  await worker.dispose();
  worker = startWorker(dir, stats, "replacement synthetic password", true);
  await app.verifyDenied();
  await chat.verifyDenied();
  expect(stats.unexpected).toBe(0);
}, 30000);

it.runIf(process.env.FLOMO_WORKER_SMOKE === "1")("pins PUBLIC_URL before initializing a fresh workerd Durable Object", async ({ onTestFinished }) => {
  const path = "../worker/runtime.mjs";
  const { startWorker } = await import(path);
  const dir = mkdtempSync(join(tmpdir(), "worker-origin-"));
  const stats = { unexpected: 0, recent: 0, pages: 0, redirect: false };
  const canonical = "https://flomo.example.com";
  const secondary = "https://fixture.example.workers.dev";
  let worker: ReturnType<typeof startWorker> | undefined;
  onTestFinished(async () => {
    await worker?.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  async function restart(publicUrl?: string) {
    await worker?.dispose();
    worker = startWorker(dir, stats, APPROVAL_PASSWORD, false, publicUrl);
  }
  base = canonical;
  vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) => worker!.dispatchFetch(String(url), init));

  for (const invalid of [
    "http://flomo.example.com",
    "https://user:pass@flomo.example.com",
    "https://flomo.example.com/mcp",
    "https://flomo.example.com/?a=1",
    "https://flomo.example.com/#frag",
    "not-a-url",
  ]) {
    await restart(invalid);
    const res = await fetch(canonical + "/");
    expect(res.status, invalid).toBe(503);
  }

  await restart(canonical);
  expect((await fetch(secondary + "/")).status).toBe(403);
  expect((await fetch(secondary + "/mcp", { method: "POST" })).status).toBe(403);
  expect(await (await fetch(canonical + "/")).text()).toBe(canonical + "/mcp");
  const app = await connectApp(CLAUDE_REDIRECT_URI, canonical + "/mcp");
  await app.read({ limit: 1 });

  await restart(canonical);
  expect((await fetch(secondary + "/mcp", { method: "POST" })).status).toBe(403);
  await app.renew();
  await app.read({ limit: 1 });
  expect(stats.unexpected).toBe(0);
}, 30000);
