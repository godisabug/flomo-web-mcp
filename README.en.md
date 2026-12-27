# flomo-web-mcp

[中文](README.md) | English

Let Claude and other [Model Context Protocol](https://modelcontextprotocol.io) clients read and write your flomo memos: list, search, get, count tags, randomly roam, and create memos. It is a local stdio MCP server that uses your own flomo Web session.

<!-- shared: kept identical in flomo-web-cli and flomo-web-mcp; update both -->

> This is not an official flomo project. It relies on flomo Web internal endpoints and your own session credentials, which may change at any time. Run it only in local environments you trust.

<!-- /shared -->

Set `FLOMO_READ_ONLY=true` to hide and deny creation on this instance. Set `false` to enable it. Existing setups without the flag retain writes. Library hosts can set the boolean `readOnly`.

If you have flomo PRO or MAX and want a hosted connection, try the [official MCP service](https://help.flomoapp.com/advance/mcp/index.html). This independent project supports local stdio, library integration, and self-hosting. See the [comparison](https://github.com/godisabug/flomo-web-mcp/blob/main/docs/official-mcp-comparison.md) (in Chinese).

### Connecting without a new subscription

| Situation | Option | Requirements |
| --- | --- | --- |
| Desktop client can launch commands | [Local stdio](#quick-start) | No hosting. Web credentials stay on your computer |
| Remote access without a server | [Cloudflare Workers Free](docs/workers.md#english) | Within free quotas. Experimental read-only connector with locally tested refresh after eviction |
| Existing HTTPS server | [Self-hosted Docker](docs/operations.md#docker) | No extra cost with spare capacity. Maintain the gateway and state volume |

## Quick Start

**The npm release 0.2.3 ignores the read-only flag and can write notes.** For read-only access use `flomo-web-mcp@0.3.0` with `FLOMO_READ_ONLY=true`. The steps below build and verify the corresponding release commit. Verify tool discovery before providing credentials. Read-only access still covers the entire account. If verification fails, stop before supplying real credentials.

1. Run these commands in a fresh directory.

   ```bash
   git clone https://github.com/godisabug/flomo-web-mcp.git
   cd flomo-web-mcp
   git switch --detach 7fa520f777fb6212526565214d93c4fdb13ae737
   npm ci
   npm run build
   npm run smoke:stdio -- --read-only
   ```

2. Check that the command succeeds and lists `get_sync_status` without `create_note`. Follow [Getting Authorization](#getting-authorization) and replace the path below with the absolute path of your build.

   ```json
   {
     "mcpServers": {
       "flomo": {
         "command": "node",
         "args": ["/absolute/path/flomo-web-mcp/dist/index.js"],
         "env": {
           "FLOMO_READ_ONLY": "true",
           "FLOMO_AUTHORIZATION": "Bearer your-token-here"
         }
       }
     }
   }
   ```

3. Restart the client and just ask, e.g. "Show me my recent flomo notes" or "Pick a random memo tagged #reading".

## Features

- List recent memos, get a memo by `slug`, search by keyword, count tags, randomly roam, and create memos.
- `sync_notes` loads memos into the session cache in batches. If it reaches the page limit, the next sync resumes where it stopped.
- Keeps memo line breaks and list structure, and supports image-only and attachment-only memos.
- Read-only tools carry the `readOnlyHint` annotation and `create_note` is marked as a write, so clients can decide when to ask for confirmation.

## MCP Tools

| Tool | Description |
| --- | --- |
| `get_sync_status` | Inspect sync progress, last commit time and coverage locally without reading bodies. |
| `list_notes` | List recent or historical memos, newest first by default. |
| `search_notes` | Search recent memos by keyword; pass `scope: "all_synced_notes"` to search the sync cache. |
| `get_note` | Get one memo by `slug`; supports `scope`, and `includeHtml: true` also returns the raw rich-text HTML. |
| `list_tags` | List tags with memo counts, most used first; supports `scope`. |
| `sync_notes` | Sync memos into the in-memory cache and return only sync statistics; with an existing cache it fetches only changes since the last sync, and `full: true` forces a full rebuild. |
| `random_note` | Return one random memo from the sync cache, syncing first if the cache is missing or older than 10 minutes. Supports `tags`, `excludeTags`, and `refresh`, and falls back to the session cache if a refresh fails. |
| `create_note` | Available with writes enabled. Create a memo, optionally with `tags`. |
| `ping` | Check that the server is reachable. |

Tools return compact JSON. To save context, memos include only `content`, which keeps line breaks and list structure, and omit the raw `html` by default.

### Recent memos and full sync

List, search, lookup and tag counts default to recent memos. For history, pass the following option. Missing or stale snapshots refresh automatically.

```json
{
  "scope": "all_synced_notes"
}
```

Check `scope.complete` and use `sync_notes` for partial coverage. List and search support `projection: "metadata"` before a selective `get_note`. Pass `page.nextCursor` as `cursor` with unchanged arguments. See [filters and write outcomes](docs/read-first.md) and [deployment and verification](docs/operations.md).

The first sync starts at the beginning of the memo history. After full coverage is reached, subsequent `sync_notes` calls, including `random_note`'s automatic refresh, fetch only memos created, edited, or deleted since the last sync and merge them into the cache. The result's `mode` is `full` or `incremental`; `synced` counts memos added or updated by this run, `removed` counts deleted memos removed from the cache, and `totalCached` is the cache size.

`sync_notes` accepts `pageSize` (max 200) and `maxPages` (max 100). If the page limit is reached, `complete` is `false` and the next call resumes where it stopped. The result's `stopReason` says why the sync stopped: `end` when it read to the end, `max_pages` when it reached the page limit. If flomo returns a page the sync cannot continue from (a full page without a position to continue from, or one that does not move forward), the sync fails with `PARSER_FAILED` and the existing cache is kept. If the cache looks wrong, pass `full: true` to discard it and sync again.

**Privacy** — `tags` and `excludeTags` filter a single request. Clients can change these filters or read memos through other tools. The current release cannot restrict tag access per connection.

`random_note` accepts `tags` as an allowlist and `excludeTags` as a blocklist; a parent tag matches its hierarchical child tags, and the blocklist wins. `refresh: true` forces a sync and `refresh: false` always uses the existing cache:

```json
{
  "tags": ["work", "idea"],
  "excludeTags": ["private"],
  "refresh": false
}
```

The Session Sync Cache lives only in the memory of the current server process, so it must be synced again after the client restarts. It is not persistent storage, a backup, or an authoritative data source.

## Requirements

<!-- shared: kept identical in flomo-web-cli and flomo-web-mcp; update both -->

- Version 0.3.0 and later require Node.js 22.12.0 or newer (includes npm / npx). Check the Node.js runtime used by your launcher before upgrading.
- Your own flomo Web session `Authorization` value; see [Getting Authorization](#getting-authorization). flomo Pro is not required.

<!-- /shared -->

## Install

Build and verify using [Quick Start](#quick-start). Repeat the read-only check after upgrading. Existing configurations keep their previous access.

## Configure

Pass credentials and other settings through the `env` block of your MCP client configuration. The server also reads a `.env` file from its working directory (see [.env.example](.env.example)).

<!-- shared: kept identical in flomo-web-cli and flomo-web-mcp; update both -->

| Variable | Default | Description |
| --- | --- | --- |
| `FLOMO_AUTHORIZATION` | none | **Required.** The `Authorization` value from flomo Web requests, e.g. `Bearer ...`. |
| `FLOMO_COOKIE` | none | flomo Web cookie; only needed if the endpoints require it. |
| `FLOMO_TIMEZONE` | `Asia/Shanghai` | IANA timezone used to interpret flomo timestamps and to date new memos. |
| `FLOMO_REQUEST_TIMEOUT_MS` | `30000` | Per-request timeout in milliseconds. |
| `FLOMO_USER_AGENT` | `Mozilla/5.0` | User-Agent sent with requests. |
| `FLOMO_BASE_URL` | `https://flomoapp.com` | flomo API base URL. |
| `FLOMO_WEB_BASE_URL` | `https://v.flomoapp.com` | flomo Web base URL, used for request headers and memo links. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error`. |
| `FLOMO_DEVICE_ID` | random per start | Advanced: device ID request header. |
| `FLOMO_DEVICE_MODEL` | `Other` | Advanced: device model request header. |
| `FLOMO_WEB_PLATFORM` | `Web` | Advanced: platform request header. |
| `FLOMO_READ_ENDPOINT` | built-in path | Advanced: override if flomo's internal read endpoint changes. |
| `FLOMO_SYNC_ENDPOINT` | built-in path | Advanced: override if flomo's internal sync endpoint changes. |
| `FLOMO_WRITE_ENDPOINT` | built-in path | Advanced: override if flomo's internal write endpoint changes. |

<!-- /shared -->

## Remote Connector (Self-Hosted)

To use the same tools where a local command can't run, such as claude.ai or the Claude mobile app, deploy them to your own server as a Claude custom connector (Streamable HTTP with OAuth). No flomo membership is needed, and your flomo session stays on your server. The deployment files are in [`deploy/docker/`](deploy/docker/); the guide, in Chinese, is [docs/remote.md](docs/remote.md).

## How It Works

```mermaid
flowchart LR
  Host["MCP client"] -->|starts stdio server| Server["flomo-web-mcp"]
  Server -->|reads env| Config["Local config<br/>FLOMO_AUTHORIZATION etc."]
  Host -->|calls tools| Tools["MCP tools"]
  Tools -->|signed requests| Flomo["flomo Web internal endpoints"]
  Flomo -->|memo data| Parser["Parsing and error mapping"]
  Parser -->|JSON results| Host
  Tools <-->|sync_notes / scope: all_synced_notes| Cache["Session memory cache"]
```

## Getting Authorization

<!-- shared: kept identical in flomo-web-cli and flomo-web-mcp; update both -->

Using Microsoft Edge or Chrome:

1. Log in to [flomo Web](https://v.flomoapp.com), press `F12` (`Cmd` + `Option` + `I` on macOS) to open DevTools, and switch to the `Network` panel.
2. Refresh the page, filter requests by `api/v1/memo/updated`, and open any matching request.
3. Under `Headers` → `Request Headers`, copy the full `Authorization` value starting with `Bearer `.

![Inspecting the flomo Authorization request header in Edge DevTools](docs/images/get-authorization-edge-headers.png)

> Copy only the `Bearer ...` value, without the `Authorization:` field name. It is equivalent to your login session: never commit it, paste it into issues, or share screenshots of it. An `AUTH_EXPIRED` error means the session has expired; repeat the steps above to get a new value.

<!-- /shared -->

Then put it in `env.FLOMO_AUTHORIZATION` of your MCP client configuration.

## Security Notes

<!-- shared: kept identical in flomo-web-cli and flomo-web-mcp; update both -->

- Never commit or share `.env`, `FLOMO_AUTHORIZATION`, `FLOMO_COOKIE`, or any file, log, or raw flomo response containing memo content.
- Do not paste credentials into public issues, online debugging tools, or untrusted third-party services.
- flomo Web internal endpoints can change at any time. If reads or writes suddenly fail, you can temporarily override the paths with `FLOMO_READ_ENDPOINT`, `FLOMO_SYNC_ENDPOINT`, or `FLOMO_WRITE_ENDPOINT`, and please open an issue.

<!-- /shared -->

- The server redacts common `authorization`, `cookie`, and `token` fields in log metadata, but that does not replace protecting your credentials and logs yourself.

## Risk Notice

<!-- shared: kept identical in flomo-web-cli and flomo-web-mcp; update both -->

By using this project, you understand and accept the following risks:

- This project is maintained by community developers. It does not represent flomo and has no endorsement or service commitment from flomo.
- It is provided "as is", with no guarantee of availability, endpoint stability, data integrity, or fitness for every use case.
- You are responsible for ensuring your usage complies with flomo's terms of service, applicable laws, and your organization's security requirements.
- You bear the risks of account issues, credential leaks, data loss, failed requests, service interruptions, or third-party restrictions arising from its use.
- To the maximum extent permitted by applicable law, the developers and contributors are not liable for any direct or indirect loss arising from these risks.

<!-- /shared -->

## Related Projects

<!-- shared: kept identical in flomo-web-cli and flomo-web-mcp; update both -->

| Project | Form | Best for |
| --- | --- | --- |
| [flomo-web-cli](https://github.com/godisabug/flomo-web-cli) | Command-line tool `flomo-web` | Working with memos from a terminal or scripts |
| [flomo-web-mcp](https://github.com/godisabug/flomo-web-mcp) | MCP stdio server | Letting Claude and other MCP clients read and write memos |

Both share the same flomo access logic (request signing, memo parsing, time handling, and error handling), and behave the same way; when that shared logic changes, both are released together under the same version number.

<!-- /shared -->

## Development

Development prioritizes finding, revisiting, and verifying your own memos. You decide what to save and when. New deployment templates on main explicitly enable read-only mode. Next we will verify the packaged build and test it in AI apps.

The current remote guide covers Claude. See the [roadmap](https://github.com/godisabug/flomo-web-mcp/blob/main/docs/roadmap.md) (in Chinese) for ChatGPT and Gemini compatibility plans and simpler deployment options with or without your own server.

## License

<!-- shared: kept identical in flomo-web-cli and flomo-web-mcp; update both -->

MIT, see [LICENSE](LICENSE).

<!-- /shared -->
