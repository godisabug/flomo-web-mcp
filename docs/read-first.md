# 读取与保存 / Reading and saving

调用方应先向用户确认是否保存和具体内容。回顾、搜索和摘要没有授权保存。服务端无法判断草稿是否已审阅。创建错误保留原消息，优先看结构化字段。outcome 为 not_applied 表示确定未执行，unknown 表示可能已保存，请先回查，禁止自动重试。读取遇到限流或超时可按 retryable 退避重试。

Ask the user which exact text to save. A review, search or summary never authorizes a write. The server cannot infer approval. On create errors, follow the structured fields even if a legacy message suggests retrying. An outcome of not_applied confirms no write. For unknown, check flomo first and never automatically retry. Back off on retryable read errors.

get_sync_status 只读本地，syncing 表示有同步任务，其他字段描述最近提交。scope.complete 表示数据源覆盖，scope.syncedAt 为快照时间。page.hasMore 只表示当前条件还有匹配项。近期范围始终有限。

get_sync_status is local. syncing reports work in progress while the other fields describe the last commit. scope.complete indicates source coverage and scope.syncedAt dates the snapshot. page.hasMore applies only to matching results. Recent coverage is always limited.

历史查询指定 scope 为 all_synced_notes。首次或超过十分钟时有界同步，部分结果用 sync_notes 继续。refresh.fallback 表示正在使用旧快照，无快照则报错。AUTH_EXPIRED 时更新 Web 凭据。

Set scope to all_synced_notes for history. Missing or older-than-ten-minute snapshots trigger a bounded sync. Resume partial coverage with sync_notes. A refresh.fallback marks stale results. Without a snapshot the call fails. Update Web credentials on AUTH_EXPIRED.
