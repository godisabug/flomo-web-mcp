# 读取与保存 / Reading and saving

调用方应先向用户确认是否保存和具体内容。回顾、搜索和摘要没有授权保存。服务端无法判断草稿是否已审阅。创建错误保留原消息，优先看结构化字段。outcome 为 not_applied 表示确定未执行，unknown 表示可能已保存，请先回查，禁止自动重试。读取遇到限流或超时可按 retryable 退避重试。

Ask the user which exact text to save. A review, search or summary never authorizes a write. The server cannot infer approval. On create errors, follow the structured fields even if a legacy message suggests retrying. An outcome of not_applied confirms no write. For unknown, check flomo first and never automatically retry. Back off on retryable read errors.

get_sync_status 只读本地，syncing 表示有同步任务，其他字段描述最近提交。scope.complete 表示数据源覆盖，scope.syncedAt 为快照时间。page.hasMore 只表示当前条件还有匹配项。近期范围始终有限。

get_sync_status is local. syncing reports work in progress while the other fields describe the last commit. scope.complete indicates source coverage and scope.syncedAt dates the snapshot. page.hasMore applies only to matching results. Recent coverage is always limited.

历史查询指定 scope 为 all_synced_notes。首次或超过十分钟时有界同步，部分结果用 sync_notes 继续。refresh.fallback 表示正在使用旧快照，无快照则报错。AUTH_EXPIRED 时更新 Web 凭据。

Set scope to all_synced_notes for history. Missing or older-than-ten-minute snapshots trigger a bounded sync. Resume partial coverage with sync_notes. A refresh.fallback marks stale results. Without a snapshot the call fails. Update Web credentials on AUTH_EXPIRED.

列表和搜索默认 20 条，最多 100。原样保留工具、范围和参数，将 page.nextCursor 放进 cursor。它与同步位置不同。快照更新、创建回填、重启、条件变化或游标被淘汰时，CURSOR_EXPIRED 要求从头重查。近期续页沿用原批次，批次加载 45 秒后游标过期。

List and search default to 20 results, maximum 100. Pass page.nextCursor as cursor with the same tool and parameters. This never advances sync. Restart the query on CURSOR_EXPIRED after snapshot replacement, local creation, restart, parameter changes or eviction (256 outstanding cursors per read client). Recent cursors expire 45 seconds after the batch loads. Custom library clients should expose currentItems with stable array identity until replacement for reliable invalidation.

tags 支持父标签，tagMode 默认 any，all 要求全部匹配。excludeTags 始终优先，先筛选再分页。

Use tags with tagMode any (default) or all. Parent tags include descendants. excludeTags wins before pagination.

createdFrom / createdTo 与 updatedFrom / updatedTo 使用带时区的 ISO 8601 时间，含下界、不含上界，秒的小数部分最多三位。excludedInvalidTime 为因筛选时间缺失或不可解析而排除的匹配数。缺失的更新时间返回空字符串。sortBy 选 createdAt（默认）或 updatedAt，order 选 asc 或 desc（默认），同时间按 slug 升序。

Supply ISO 8601 timestamps with Z or an offset and at most three fractional second digits. From is inclusive and To exclusive for creation and update ranges. excludedInvalidTime counts matches skipped for missing or invalid range timestamps. Missing update times are returned as empty strings. Sort by createdAt (default) or updatedAt in desc (default) or asc order, then slug ascending.

列表和搜索传 projection 为 metadata 时只返回 slug、标签、链接和创建及更新时间。用同一 scope 和 slug 调用 get_note 核对原文。full 为默认值。投影不会限制其他调用的权限。

Use projection metadata on list and search for slug, tags, URL and dates only. Pass the same scope and selected slug to get_note for the source. full remains the default. Projection does not restrict other requests.

## 跨年回顾 / Three-year review

在 stdio 和远程 OAuth 两端，以同一组合成笔记验收。先有界同步 60 条，显式续读到末尾。按东八区 2022 至 2024 三个自然年查询 work 子标签，排除 private。按创建时间升序每页 37 条，分别用列表和关键词搜索收集 126 个有序标识，再按需核对原文。

The SDK integration test runs stdio and authenticated loopback HTTP against one synthetic upstream. Both list and keyword search must return the same 126 ordered IDs across four metadata pages with exact URLs, one selected source check and zero upstream writes. This does not certify a hosted App.

自定义库宿主默认沿用自己的列表、搜索和原文查询方法，不提供分页信息。只有 supportsSnapshotQueries(scope) 对相应范围明确返回 true 时，才启用基于快照的列表和搜索。启用前确保批次只包含允许读取的笔记。未启用时，高级筛选、历史列表和字段投影将被拒绝。

Library hosts keep their existing list, search and lookup methods by default, without pagination metadata. Return true from supportsSnapshotQueries(scope) only for scopes whose entire batch is safe to expose. Other scopes reject advanced filters, history listing and field projection. Use currentItems to expose a stable array per snapshot. Replace it on every sync or creation. Time filters exclude impossible calendar dates.
