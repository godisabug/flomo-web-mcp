# Changelog

All notable changes to this project will be documented in this file.

This project follows short Conventional Commit style summaries in Git history.

## [Unreleased]

### Changed

- Default `projection` for `list_notes` and `search_notes` changed from `full` to `auto`.

### Added

- Advertise the remote connector as flomo with PNG and SVG icons.
- Allow a separate ChatGPT login on the same read-only Worker with `OAUTH_CHATGPT=true`. Tested with simulated clients in local workerd.
- Add an experimental read-only [Workers Free connector](docs/workers.md#english) with SQLite-backed OAuth grants and bounded history sync. Verified public SDK reads, token rotation, revocation and refresh after redeployment. Claude Free browser setup remains unverified.
- Adapt list and search pages to a 32 KiB item budget with automatic previews, keyword excerpts, `fileCount` indicators for memos with attachments, and explicit full-text pagination.
- Reuse ranked results per private server snapshot across pages. Keep mutation checks for library clients and reuse the time zone formatter across batch reads.

## 0.3.0

### Breaking changes

- Starting with 0.3.0, both stdio and remote servers require Node.js 22.12.0 or newer. Upgrade the runtime used by your MCP client before updating. Keep existing write settings or explicitly set `FLOMO_READ_ONLY=true` and verify that only eight tools appear before supplying credentials. Published 0.2.3 cannot enforce read-only access.

### Added

- New setup examples and deployment templates explicitly set `FLOMO_READ_ONLY=true`. This hides and rejects `create_note` across stdio and remote MCP. Library hosts can set `readOnly: true`. Existing configurations without the flag retain write access. Published 0.2.3 ignores this setting.
- `get_sync_status` reports cache state locally. Historical queries refresh missing or stale snapshots on demand. Check source coverage separately from result pagination and look for a stale-cache fallback after refresh errors.
- List and search support snapshot cursors, time and tag filters, sorting and metadata projection. Restart the query on `CURSOR_EXPIRED`. See [Reading and saving](docs/read-first.md).
- Create errors include an outcome. Check flomo before retrying an unknown outcome to avoid duplicates.
- The remote connector adds opt-in ChatGPT callbacks, per-grant revocation, Docker setup checks and a Render template. See [Connector operations](docs/operations.md) for deployment and live validation status.
- `sync_notes` results add `stopReason`: `end` when the sync read to the end, `max_pages` when it reached `maxPages`.

### Fixed

- `sync_notes` and the refresh in `random_note` no longer report the cache as complete when flomo returns a full page without a position to continue from. That case, and a page whose position does not move forward, now fail with `PARSER_FAILED` and keep the existing cache. Short and empty pages still end the sync normally. This is a shared flomo core change with equivalent cases in `flomo-web-cli` at `c469b71`.
- A memo created with `create_note` while a sync is running is no longer dropped when that sync finishes. If flomo returns the same memo in that sync, flomo's version is kept. With the remote connector, where sessions share one Session Sync Cache, this could also happen when another session started the sync.

## 0.2.3

### Added

- Remote connector: `node dist/remote/index.js` serves the same tools over Streamable HTTP with OAuth 2.1 (PKCE, signed tokens bound to the server's MCP URL, one-time refresh tokens that revoke the sign-in when an old one is replayed, optional dynamic client registration for Claude behind a connection password, per-IP lockout after wrong passwords; listens on 127.0.0.1 unless `HOST` is set), so they can be added to Claude as a self-hosted custom connector. `deploy/docker/` holds a Dockerfile and a compose file that run it behind an egress gateway allowing only `flomoapp.com:443` (checked against the TLS server name too); see `docs/remote.md`. The stdio command is unchanged.

### Maintenance

- Update `@modelcontextprotocol/sdk` to 1.32.3 (now the minimum), dotenv to 18.0.10, and the locked transitive dependencies (cross-spawn, body-parser, hono, fast-uri, ip-address and others) for security advisories; `npm audit` reports no vulnerabilities. 0.2.2 was tagged but not published to npm because its pre-publish audit failed.

## 0.2.2

### Added

- Library entry point: `import { createFlomoMcpServer, createFlomoClients, loadEnv } from "flomo-web-mcp"` lets another program host the same tools, for example over HTTP. `createFlomoMcpServer(config, clients)` accepts shared clients so several servers can use one Session Sync Cache. Type declarations are included. The `flomo-web-mcp` stdio command is unchanged.
- The package builds itself on install from a Git URL (a new `prepare` script; it skips when `typescript` or `@types/node` isn't installed or there's no `src/`, and `prepack` still builds for `npm pack` and `npm publish`), so a dependent project can pin a commit before a release is published.

### Changed

- Importing the package no longer loads a `.env` file; the `flomo-web-mcp` command still loads it at startup, as before. `loadEnv` takes a plain `Record<string, string | undefined>`, so the public types don't need `@types/node`.

### Fixed

- `sync_notes` calls with different options no longer run at the same time: a later one waits for the one in flight and starts from its cache, so a partial sync can't overwrite a fuller cache.

### Maintenance

- Update zod to 4.6.7 and qs to 6.17.1 for security advisories.

## 0.2.1

### Deprecated

- Node.js 20 reached end-of-life in April 2026. 0.3.0 will require Node.js 22.12 or newer; on older versions the server logs an upgrade warning to stderr at startup. If you cannot upgrade Node.js yet, pin `flomo-web-mcp@0.2` in your MCP client configuration.

### Changed

- Tool input schemas no longer declare `additionalProperties: false` (zod 4). Unknown arguments were and still are ignored.

### Maintenance

- Update `@modelcontextprotocol/sdk` to 1.30, zod to 4, and dotenv to 18. `.env` is loaded with `quiet: true` so nothing can reach stdout (JSON-RPC), and the stdio smoke test now runs next to a `.env` file.
- Run CI on Node.js 20.19, 22, and 24, and update GitHub Actions to `actions/checkout` and `actions/setup-node` v7.
- Dependabot holds updates that require Node.js 22.12 (`vitest` 5) until 0.3.0, and ignores `@types/node` majors.
- Align the shared flomo core with `flomo-web-cli` v0.2.1.

## 0.2.0

### Breaking changes

- `sync_notes`: `synced` now counts memos added or updated by the run instead of the cache size (use `totalCached`), and results add `mode` and `removed`.
- Memos no longer include `html` by default; `get_note` accepts `includeHtml: true` to return it.

### Added

- Sync incrementally: after the first sync, `sync_notes` fetches only memos changed since the last sync, applies deletions, and resumes incomplete syncs; `full: true` rebuilds the cache.
- Add `list_tags` to list tags with memo counts from recent notes or the session sync cache.
- Register tools with `registerTool`, adding titles, parameter descriptions, and read-only/write annotations.
- Return compact JSON to reduce tokens per response.

### Changed

- `random_note` only re-syncs when the session cache is missing or older than 10 minutes; `refresh: true` still forces a sync.
- Share one in-flight sync between concurrent `sync_notes`/`random_note` calls.
- Rework the README with a quick start (`npx` and `claude mcp add`), an English README, the Authorization screenshot, and sections shared verbatim with flomo-web-cli (guarded by a fingerprint test).

### Fixed

- Interpret zoneless flomo date strings (`YYYY-MM-DD HH:mm:ss`) in `FLOMO_TIMEZONE` instead of the host timezone, fixing shifted `createdAt`/`updatedAt` and sync cursors that could skip memos on hosts outside the configured timezone.
- Keep the Session Sync Cache after `create_note`: the created memo is added to it and only the recent batch is invalidated, so `all_synced_notes` queries keep working without a re-sync.
- Return a generic message for unexpected (`UNKNOWN`) errors in every tool instead of the raw error message.

### Maintenance

- Publish to npm from a `v*` tag through GitHub Actions with npm Trusted Publishing, matching flomo-web-cli.
- Check dependency advisories in a separate daily and on-change `Dependency audit` workflow instead of `npm run verify`, add Dependabot security and grouped version updates, and gate `npm publish` on `npm run audit:prod`.
- Refresh the lockfile to clear npm audit findings in `qs`, `fast-uri`, `ip-address`, `vitest`, and `esbuild`.
- Align the shared flomo core with `flomo-web-cli` v0.2.0.

## 0.1.6

- Align the shared flomo core behavior with `flomo-web-cli` v0.1.6.
- Add `random_note` with default refresh, tag filters, refresh metadata, and Session Sync Cache fallback.
- Preserve memo line breaks, rich text layout, list structure, preformatted spacing, and full content over flattened summaries.
- Support image-only and attachment-only memos with normalized file metadata.
- Sort recent memo lists by creation time before applying the limit.
- Sanitize remote error messages and distinguish caller cancellation from request timeout.
- Require real memo slugs and harden created-memo extraction.
- Read the MCP server and ping version from package metadata.
- Refresh the lockfile to clear all moderate-or-higher npm audit findings.

## 0.1.0

- Add the flomo MCP stdio server with list, sync, search, get, create, and ping tools.
- Add scoped all-note synchronization into a session cache.
- Add public release documentation, MIT license, contribution and security guidance, and GitHub CI.
- Add npm package metadata, a publish allowlist, and local verification commands.

### Notes

- `flomo-web-mcp` is not an official flomo project.
- flomo Web endpoints are internal and may change.
