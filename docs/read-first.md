# 读取与保存 / Reading and saving

调用方应先向用户确认是否保存和具体内容。回顾、搜索和摘要没有授权保存。服务端无法判断草稿是否已审阅。创建错误保留原消息，优先看结构化字段。outcome 为 not_applied 表示确定未执行，unknown 表示可能已保存，请先回查，禁止自动重试。读取遇到限流或超时可按 retryable 退避重试。

Ask the user which exact text to save. A review, search or summary never authorizes a write. The server cannot infer approval. On create errors, follow the structured fields even if a legacy message suggests retrying. An outcome of not_applied confirms no write. For unknown, check flomo first and never automatically retry. Back off on retryable read errors.
