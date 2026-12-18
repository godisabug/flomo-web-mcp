# Shared flomo Core Synchronization

The Shared Core Baseline for `flomo-web-mcp` 0.2.1 is `flomo-web-cli` tag `v0.2.1` at commit `634a12c`.

0.2.1 changes no shared flomo behavior; both packages announce the Node.js 22.12 requirement for 0.3.0.

Previous baseline: 0.2.0 ↔ `v0.2.0` (`9c6400b`).

In 0.2.0 the shared behavior changes (timezone-aware date and sync-cursor parsing, generic messages for unexpected errors) were made in flomo-web-mcp first (#1) and ported to flomo-web-cli (godisabug/flomo-web-cli#5).

## Pending port to flomo-web-cli

The sync end conditions changed in flomo-web-mcp first and are not yet in a Shared Core Baseline: a full page without a continuation cursor, or with an unchanged one, fails with `PARSER_FAILED` instead of reporting a complete sync, and sync results add `stopReason`. Port the equivalent cases from `tests/sessionSyncCache.test.ts` to flomo-web-cli before the next Shared Core release.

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
