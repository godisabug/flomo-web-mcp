import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFileSync } from "node:fs";

export function startWorker(dir, stats, password = "correct horse battery", chatGPT = false, publicUrl) {
  const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
  const [binding] = config.durable_objects.bindings;
  return new Miniflare(convertV4MiniflareOptions({
    cf: false,
    modules: true,
    scriptPath: "tests/worker/dist/worker.js",
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    durableObjects: {
      [binding.name]: {
        className: binding.class_name,
        useSQLite: config.migrations[0].new_sqlite_classes.includes(binding.class_name),
      },
    },
    resourcePersistencePath: dir,
    bindings: password === null ? {} : {
      FLOMO_AUTHORIZATION: "Bearer synthetic",
      OAUTH_APPROVAL_PASSWORD: password,
      ...(chatGPT ? { OAUTH_CHATGPT: "true" } : {}),
      ...(publicUrl !== undefined ? { PUBLIC_URL: publicUrl } : {}),
    },
    outboundService(request) {
      const url = new URL(request.url);
      if (url.origin !== "https://flomoapp.com" || request.method !== "GET") {
        stats.unexpected++;
        return new Response(null, { status: 403 });
      }
      if (url.pathname.endsWith("/latest_updated_desc")) {
        stats.recent++;
        if (stats.redirect) return Response.redirect("https://redirect.invalid/", 302);
        return Response.json({ data: [{ slug: "shared-fixture", content: "sample", updated_at: 1710000000 }] });
      }
      stats.pages++;
      const offset = Number(url.searchParams.get("latest_slug") || 0);
      const length = Math.min(10000 - offset, Number(url.searchParams.get("limit")));
      return Response.json({ data: Array.from({ length }, (_, i) => ({
        slug: String(offset + i + 1),
        updated_at: 1700000000 + offset + i,
        content: "x".repeat(1024),
      })) });
    },
  }));
}
