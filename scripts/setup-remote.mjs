import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { parseEnv } from "node:util";

const checking = process.argv[2] === "--check";
const env = checking ? parseEnv(readFileSync(".env", "utf8")) : process.env;
const origin = checking ? env.PUBLIC_URL : process.argv[2];
if (
  !origin ||
  !URL.canParse(origin) ||
  new URL(origin).protocol !== "https:" ||
  ![new URL(origin).origin, new URL(origin).origin + "/"].includes(origin)
) {
  throw new Error("Expected an HTTPS origin without a path or credentials");
}
const base = new URL(origin).origin;
if (!env.FLOMO_AUTHORIZATION?.trim() || /['\r\n]/.test(env.FLOMO_AUTHORIZATION)) {
  throw new Error("Set FLOMO_AUTHORIZATION to a single-line Web credential");
}
if (checking) {
  execFileSync("docker", [
    "compose",
    "exec",
    "-T",
    "server",
    "sh",
    "-ec",
    'test "$(id -u)" != 0 && test -w /data && wget -qO /dev/null http://127.0.0.1:8787/healthz',
  ]);
  const get = (path) => fetch(base + path, { redirect: "error", signal: AbortSignal.timeout(8000) });
  const health = await get("/healthz");
  const challenge = await get("/mcp");
  const resourcePath = "/.well-known/oauth-protected-resource/mcp";
  if (
    !health.ok ||
    !(await health.json()).ok ||
    challenge.status !== 401 ||
    !challenge.headers.get("www-authenticate")?.includes('resource_metadata="' + base + resourcePath + '"')
  ) {
    throw new Error("Check HTTPS proxy, public origin and OAuth discovery");
  }
  const metadata = async (path) => {
    const response = await get(path);
    if (!response.ok) throw new Error("OAuth discovery failed at " + path);
    return response.json();
  };
  const resource = await metadata(resourcePath);
  if (
    resource.resource !== base + "/mcp" ||
    !Array.isArray(resource.authorization_servers) ||
    !resource.authorization_servers.includes(base + "/")
  ) {
    throw new Error("Check OAuth resource and authorization server URLs");
  }
  const server = await metadata("/.well-known/oauth-authorization-server");
  if (
    server.issuer !== base + "/" ||
    server.authorization_endpoint !== base + "/authorize" ||
    server.token_endpoint !== base + "/token" ||
    !Array.isArray(server.code_challenge_methods_supported) ||
    !server.code_challenge_methods_supported.includes("S256")
  ) {
    throw new Error("Check OAuth issuer, authorization, token and PKCE settings");
  }
} else {
  writeFileSync(
    ".env",
    [
      "PUBLIC_URL=" + base,
      "FLOMO_READ_ONLY=true",
      "OAUTH_CLIENT_ID=claude",
      "OAUTH_CLIENT_SECRET=" + randomBytes(32).toString("hex"),
      "OAUTH_APPROVAL_PASSWORD=" + randomBytes(24).toString("base64url"),
      "FLOMO_AUTHORIZATION='" + env.FLOMO_AUTHORIZATION.trim() + "'",
      "",
    ].join("\n"),
    { flag: "wx", mode: 0o600 },
  );
}
console.log(base + "/mcp");
