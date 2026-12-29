import { DurableObject } from "cloudflare:workers";
import { handleAsNodeRequest } from "cloudflare:node";
import { createServer } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes } from "node:crypto";
import { createApp } from "./app.js";
import { loadEnv } from "../config/env.js";
import { loadConnectorConfig } from "./config.js";

const current = new AsyncLocalStorage();
createServer((req, res) => {
  // The edge sets CF-Connecting-IP. The Node bridge has no remote socket address.
  Object.defineProperty(req, "ip", { value: req.headers["cf-connecting-ip"] ?? "127.0.0.1" });
  delete req.headers["x-forwarded-for"];
  current.getStore()(req, res);
}).listen(8080);

export default {
  fetch(request, env) {
    if (new URL(request.url).protocol !== "https:") return new Response(null, { status: 403 });
    return env.CONNECTOR.getByName("personal").fetch(request);
  },
};

export class Connector extends DurableObject {
  fetch(request) {
    const origin = new URL(request.url).origin;
    const configured = this.env.PUBLIC_URL?.trim();
    let expectedOrigin;
    if (configured) {
      expectedOrigin = parseConfiguredOrigin(configured);
      if (!expectedOrigin) {
        return new Response("PUBLIC_URL must be an https origin.", { status: 503 });
      }
      if (origin !== expectedOrigin) return new Response(null, { status: 403 });
    }
    if (!this.app) {
      const password = this.env.OAUTH_APPROVAL_PASSWORD?.trim();
      if (!password || password.length < 12 || !this.env.FLOMO_AUTHORIZATION?.trim()) {
        return new Response("Set Web Authorization and a connection password of at least 12 characters.", { status: 503 });
      }
      const kv = this.ctx.storage.kv;
      let secret = kv.get("secret");
      if (!secret) {
        secret = randomBytes(32).toString("hex");
        kv.put("secret", secret);
      }
      // Synchronous SQLite KV operations commit together before the response leaves the object.
      // A password change drops all grants, including when reverting to an older password.
      const tag = createHmac("sha256", secret).update(password).digest("hex");
      if (kv.get("approvalTag") !== tag) {
        kv.delete("grants");
        kv.put("approvalTag", tag);
      }
      const publicOrigin = expectedOrigin ?? origin;
      const connector = loadConnectorConfig({
        PUBLIC_URL: publicOrigin,
        OAUTH_CHATGPT: this.env.OAUTH_CHATGPT,
        OAUTH_CLIENT_ID: "claude",
        OAUTH_CLIENT_SECRET: secret,
        OAUTH_APPROVAL_PASSWORD: password,
      });
      const flomo = loadEnv({ FLOMO_AUTHORIZATION: this.env.FLOMO_AUTHORIZATION, FLOMO_READ_ONLY: "true" });
      flomo.syncPageLimit = 10;
      flomo.rejectRedirects = true;
      this.app = createApp({ connector, flomo, grantStorage: kv });
      this.origin = publicOrigin;
    }
    if (origin !== this.origin) return new Response(null, { status: 403 });
    if (new URL(request.url).pathname === "/") return new Response(this.origin + "/mcp");
    return current.run(this.app, () => handleAsNodeRequest(8080, request));
  }
}

function parseConfiguredOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    return undefined;
  }
  return url.origin;
}
