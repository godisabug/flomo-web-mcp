# Shared flomo Core Synchronization

The Shared Core Baseline for `flomo-web-mcp` 0.3.0 is `flomo-web-cli` tag `v0.3.0` at commit `c232d654e6b5d0400178aa4d5af2124f3a6bac49`.

The previous baseline for 0.2.1 was `flomo-web-cli` tag `v0.2.1` at commit `634a12c`.

0.2.1 changes no shared flomo behavior; both packages announce the Node.js 22.12 requirement for 0.3.0.

Previous baseline: 0.2.0 ↔ `v0.2.0` (`9c6400b`).

In 0.2.0 the shared behavior changes (timezone-aware date and sync-cursor parsing, generic messages for unexpected errors) were made in flomo-web-mcp first (#1) and ported to flomo-web-cli (godisabug/flomo-web-cli#5).

## Shared Core release 0.3.0 (#42)

The 0.3.0 release pairs [CLI c232d65](https://github.com/godisabug/flomo-web-cli/commit/c232d654e6b5d0400178aa4d5af2124f3a6bac49) with [MCP 7fa520f](https://github.com/godisabug/flomo-web-mcp/commit/7fa520f777fb6212526565214d93c4fdb13ae737). Both require Node.js 22.12.0 or newer. See the [candidate checks](acceptance-0002.md) and [CLI regression cases](https://github.com/godisabug/flomo-web-cli/blob/c232d654e6b5d0400178aa4d5af2124f3a6bac49/tests/readClient.test.ts).

- A short page ends the walk. A page budget yields `max_pages`. A missing or previously visited cursor on a full page fails with `PARSER_FAILED` without replacing the committed cache. Repeated timestamps with distinct slugs and decreasing timestamps remain valid.
- Epoch strings in seconds or milliseconds become ISO dates. Missing or invalid update times stay empty.
- CLI stores cursor history in partial disk caches and resumes explicitly with `sync --resume`. After upgrading a legacy partial cache or changing accounts, start a fresh sync. MCP resumes automatically in memory. Session scheduling and authorization remain MCP-specific.

两端已对齐日期与分页用例。两仓已共同发布 0.3.0，CLI 基线为 `v0.3.0`（`c232d65`）。

## Parity contract

The two repositories share flomo-facing behavior while retaining different Distribution Adapters. Parity is verified through equivalent behavioral cases rather than source-file equality.

| Shared behavior | MCP implementation | Parity coverage |
| --- | --- | --- |
| Memo parsing, formatting, media metadata, and strict slug contract | `src/parsers/memoParser.ts`, `src/utils/text.ts` | `tests/parsers.test.ts` |
| Recent-list ordering and synchronized memo access | `src/clients/flomoReadClient.ts` | `tests/readClient.test.ts` |
| Sync page walking, incremental merge with deletions, resume cursor, failure retention, and end conditions (a short page ends the sync; a full page without a new cursor fails) | `src/sync/sessionSyncCache.ts` | `tests/sessionSyncCache.test.ts` |
| MCP only: syncs run one at a time, sharing the last scheduled sync with the same options | `src/sync/sessionSyncCache.ts` | `tests/sessionSyncCache.test.ts` |
| MCP only: memos created during a sync survive its commit unless flomo reports the same slug | `src/sync/sessionSyncCache.ts` | `tests/sessionSyncCache.test.ts` |
| Safe HTTP errors and cancellation semantics | `src/clients/http.ts` | `tests/httpClient.test.ts` |
| Created-memo response extraction | `src/clients/flomoWriteClient.ts` | `tests/writeClient.test.ts` |
| Random selection and hierarchical tag filtering | `src/randomMemo.ts` | `tests/randomMemo.test.ts` |
| MCP refresh, Session Sync Cache fallback, and response metadata | `src/tools/randomNote.ts` | `tests/server.test.ts` |

## Adapter boundary

Do not port CLI-only command parsing, human formatters, stdin handling, persisted User Configuration, or the persistent Memo Cache into MCP. MCP credentials remain host-provided and its synchronized snapshot remains scoped to the current server session.

Shared Core releases converge on the same version across the CLI and MCP packages. Adapter-only releases may advance independently until the next shared release reunifies their version numbers.
