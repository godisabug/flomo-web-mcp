# flomo-web-mcp

`flomo-web-mcp` provides MCP access to a user's flomo memos through their flomo Web session.

## Product direction

This independent project complements flomo’s hosted MCP service. Before adding a tool, check the [official capability comparison](docs/official-mcp-comparison.md). Prioritize controls that people can enforce in their own environment, verifiable query coverage, and traceable source memos. Treat undocumented official capabilities as unknown.

flomo-web-mcp is infrastructure for existing workflows. People should be able to ask for a memo in an AI app, use a development tool, or run an automation without opening a separate product or managing cache state. Remote connectors, local stdio, and the library share the same behavior wherever possible.

Prioritize reading. Help people rediscover their own thinking, trace ideas back to the original memos, and compare perspectives over time. Writing is part of thinking. Keep creation available for people who choose what to save. A request to search, summarize, or reflect carries no permission to create a memo.

Design new setup flows to select read-only access by default. Preserve existing configurations on upgrade. The server enforces access permissions. The calling application conveys user intent and requests confirmation when the content to save is unclear. See the [roadmap](docs/roadmap.md) for planned behavior and acceptance criteria.

Choose features for durable benefits in user-controlled environments. Membership terms can change. Distinguish write protection, caller-selected filters, and server-enforced read permissions. Returning less data for one query does not prevent the caller from requesting more. Per-connection read restrictions are under evaluation.

Optimize for one-time setup and unattended routine use. Keep maintenance controls available to integrators. Surface incomplete results, uncertain writes, permission decisions, and required reauthorization at the point of use. Keep credentials and memo contents out of diagnostics.

## Language

**Shared flomo Core**:
The flomo-facing behavior intended to remain equivalent across `flomo-web-cli` and `flomo-web-mcp`, including request semantics, memo interpretation, selection rules, and safe public errors.
_Avoid_: CLI implementation, MCP adapter

**Distribution Adapter**:
The package-specific interface that presents the Shared flomo Core as either CLI commands or MCP tools.
_Avoid_: Shared core, separate product

**Shared Core Baseline**:
A tagged sibling release whose Shared flomo Core behavior is the reference for a synchronization release.
_Avoid_: Copied package version, source dependency

**Recent Notes Scope**:
A bounded view of the user's recently available memos. It does not claim to represent the user's complete memo history.
_Avoid_: All notes, complete history

**All-Synced Notes Scope**:
A view of memos captured by the latest explicit synchronization during the current server session. Its completeness is reported separately, and it is not an authoritative data source.
_Avoid_: Full archive, source of truth

**Session Sync Cache**:
The session-scoped memo snapshot produced by synchronization and used for All-Synced Notes Scope queries. It is neither persistent storage nor a backup. A synchronization replaces it only when that synchronization succeeds, and synchronizations take effect one after another. Memos created through this server join it right away and survive a synchronization that is running at the time, unless flomo reports its own version of the memo.
_Avoid_: Memo Cache, persistent cache, backup

**Sync Stop Reason**:
Why a synchronization stopped normally: it read to the end of the user's changes, or it reached its page limit. A synchronization that cannot tell where to continue has not stopped; it has failed.
_Avoid_: Completion status, sync result

**Random Memo Selection**:
Selection of one eligible memo from the All-Synced Notes Scope, refreshed first when the Session Sync Cache is missing or stale, with that cache available as a fallback when refresh fails.
_Avoid_: Recent-note sampling, deterministic selection
