# Shared flomo Core Synchronization

The Shared Core Baseline for `flomo-web-mcp` 0.2.1 is `flomo-web-cli` tag `v0.2.1` at commit `634a12c`.

0.2.1 changes no shared flomo behavior; both packages announce the Node.js 22.12 requirement for 0.3.0.

Previous baseline: 0.2.0 ↔ `v0.2.0` (`9c6400b`).

In 0.2.0 the shared behavior changes (timezone-aware date and sync-cursor parsing, generic messages for unexpected errors) were made in flomo-web-mcp first (#1) and ported to flomo-web-cli (godisabug/flomo-web-cli#5).

## Shared Core release candidate (#42)

CLI c469b71 (including aa99981) and MCP 9decccd agree on short pages (end), page budgets (max_pages), and full pages with a missing or unchanged cursor (PARSER_FAILED). CLI verification passed locally (139 tests). The CLI resumes a partial disk cache only with explicit `sync --resume` for the same account. MCP resumes its in-memory session automatically. Keep v0.2.1 as the published baseline until both distributions release the same version. Record the new CLI tag and SHA here at that point. Session scheduling and authorization remain MCP-specific.

两端已对齐分页用例。共同发版后用实际 CLI 标签和提交更新基线，会话调度和授权留在 MCP。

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

### Follow-up before a shared release

MCP now normalizes numeric strings for epoch seconds and milliseconds in memo dates. A missing update time stays empty so update filters cannot match a creation date by mistake. Full sync pages must not revisit an earlier (updated time, slug) pair, including when a partial walk resumes. A short page ends the walk. The existing overlap fixtures traverse 300, 200, 100, so the adapter does not infer a cursor cycle from a decreasing timestamp alone. Confirm ordering against upstream before imposing a direction. Port the date and cycle cases to CLI before advancing the tagged baseline.
