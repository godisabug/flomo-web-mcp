# Cloudflare Workers Free · 个人只读连接器 / Personal read-only connector

2026-12-27 · 实验性，已在本机 workerd 验证。公网首次读取及十分钟目标待验。 [English](#english)

## 选择路径

| 条件 | 建议 | 成本和限制 |
| --- | --- | --- |
| 客户端能启动本地命令 | [本地 stdio](../README.md#快速开始) | 无托管费用，凭据留在电脑上。无需公网或远程授权 |
| 需要公网地址，没有服务器 | Workers Free + SQLite Durable Object | 免费额度内运行。无需自购域名、持久盘或外部数据库，受平台配额和网络限制 |
| 已有服务器、HTTPS 和运维能力 | [Docker](operations.md#docker) | 可零增量成本，保留出站网关与状态卷。自行维护证书、升级和备份 |

按不新增付费服务筛选。旧 Render 模板需要付费实例和盘。Render Free 的临时文件不能保证休眠后刷新授权，另接外部数据库需要再管理数据库凭据和跨服务请求。Workers 将授权和读取放在同一账号的一个对象中，适合优先验证免费远程接入。经常全库查询或希望限制出站网络时优先考虑本地或已有的 Docker 主机。

## 部署前

- 准备 Cloudflare Workers Free 账号、可创建仓库的 GitHub 或 GitLab 账号、仅含已知合成笔记的 flomo Web 账号。先确认可以访问 workers.dev 和添加自定义连接器。[Claude 官方说明](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp)目前允许免费用户添加一个，已有连接器会占用名额。地区、管理员权限及实际回调仍需核对。此模板仅启用 Claude。
- Cloudflare 托管 Web 凭据与连接密码，处理发往 flomo 的请求和返回的笔记。读取结果会进入 AI 客户端。只读仍能读取整个账号。每个 Worker 只服务一个账号。SQLite 保存随机服务密钥、用于识别密码变更的校验值和授权状态。笔记缓存只在内存中。此处没有 Docker 网关，应用固定请求 flomo 源并拒绝重定向。
- 确认使用 Free。遇到付费或升级提示就停止。[Workers 限额](https://developers.cloudflare.com/workers/platform/limits/)包括每天 10 万次请求、每次 50 个子请求、每个隔离环境 128 MB 内存。[SQLite Durable Objects 免费额度](https://developers.cloudflare.com/durable-objects/platform/pricing/)另计每天 10 万次请求、13,000 GB-s 及存储读写限制。超限可能请求失败，日额度重置后重试。并发、长正文和频繁同步都会影响实际容量。

## 从浏览器接入

1. 单独计时[获取 Authorization](../README.md#获取-authorization)。准备密码管理器生成的独立随机连接密码，至少 12 字符。不要把这些值发到聊天、仓库、构建日志或截图中。
2. 凭据就绪后开始计时。[打开 Cloudflare 部署向导](https://deploy.workers.cloudflare.com/?url=https://github.com/godisabug/flomo-web-mcp)，检查源分支包含 [wrangler.jsonc](https://github.com/godisabug/flomo-web-mcp/blob/main/wrangler.jsonc) 和 SQLite 类 Connector。用自己的仓库副本部署，保留 CONNECTOR 绑定和默认迁移。只给必要的仓库授权。检查自动部署设置，只有受信任的代码才能接触凭据。
3. 在 Worker **Secrets** 填入 `FLOMO_AUTHORIZATION`（含 Bearer 前缀的完整值）和 `OAUTH_APPROVAL_PASSWORD`（连接密码）。若向导未提示，在 Settings → Variables and Secrets 中按 Secret 类型添加并部署。缺少配置时服务返回 503。无需手填服务密钥。
4. 打开部署后的 HTTPS 根地址，复制页面显示的完整 `/mcp` 地址。在 Claude 设置中添加自定义连接器，粘贴地址，OAuth 客户端 ID 和密钥留空。在自己的 Worker 域名下输入连接密码，核对回调为 `https://claude.ai/api/mcp/auth_callback`。
5. 确认工具中没有 `create_note`。新对话要求“用 list_notes 读取最近一条笔记”。仅当显示预先选定的合成笔记时停止计时。ping、空列表和授权成功均不算完成。历史读取每次最多同步 10 页，每页最多 200 条。若 `scope.complete=false` 且查询历史，重复 `sync_notes` 直至完整。休眠后缓存清空，游标失效，需从头查询。

## 运维

- 登录仍在有效期内时，对象重建后可继续刷新。授权途中发生重建需重新连接。出现 `AUTH_EXPIRED` 时更新同一账号的 Web Secret 并重新部署。OAuth 刷新无法修复 Web 登录。
- 客户端可向 `/revoke` 撤销单次登录。要全部撤销，更换连接密码并部署，访问根地址让新版本生效，再核对旧登录失效。移除客户端配置本身不能保证撤销。切换 flomo 账号请建独立实例。
- 升级前审阅变更，在自己的仓库合入指定版本后重新部署，保留原地址、Secrets、对象绑定、类与迁移历史。卸载时先撤销、断开连接，删除 Worker 并核对对象命名空间及 Secrets 已清除，取消不再使用的仓库授权。

## English

**Experimental, tested locally only.** Choose [stdio](../README.en.md#quick-start) for desktop clients that can start commands. It needs no hosting. Choose [Docker](operations.md#docker) for an existing HTTPS host with spare capacity and an outbound gateway. Workers Free provides remote access within quotas without a separate database or paid disk. The legacy Render template requires payment. Its free compute alone loses local state on sleep.

1. Check access to workers.dev, a Workers Free account, GitHub or GitLab repository creation, and a synthetic-only flomo Web account. [Claude Free](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp) currently allows one custom connector. Check availability and admin permissions. Only Claude is enabled. Cloudflare holds your secrets and processes requests to flomo and the replies. Results reach your AI client. Read-only covers the whole account. Use one account per Worker. The app fixes the upstream origin and refuses redirects. Docker's network gateway is absent.
2. Check [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Object quotas](https://developers.cloudflare.com/durable-objects/platform/pricing/). Each has a separate 100,000 daily request allowance. Memory, CPU, duration and storage limits also apply. Requests can fail at quota. Stay on Free and stop if asked to upgrade.
3. Time [Web credential collection](../README.en.md#getting-authorization) separately. Start the deployment timer when ready. [Open the deployment wizard](https://deploy.workers.cloudflare.com/?url=https://github.com/godisabug/flomo-web-mcp). Verify the source includes [wrangler.jsonc](https://github.com/godisabug/flomo-web-mcp/blob/main/wrangler.jsonc). Keep the SQLite migration and CONNECTOR binding. Restrict repository permissions and review automatic builds. Only deploy trusted code.
4. Set Worker **Secrets** `FLOMO_AUTHORIZATION` (full Bearer value) and `OAUTH_APPROVAL_PASSWORD` (a unique random password of at least 12 characters). If omitted by the wizard, use Settings → Variables and Secrets and deploy again. Missing settings return 503. Keep secrets out of chat, source, screenshots and logs.
5. Visit the HTTPS root and copy the displayed `/mcp` URL into Claude's custom connector settings. Leave client credentials blank. Enter the password only on your Worker domain. Verify the callback above. Check that `create_note` is absent. Ask for the latest note with `list_notes` in a new chat. Stop timing only when the expected fixture appears. History sync is capped at ten pages per call. Repeat `sync_notes` while history coverage is incomplete.
6. SQLite retains a generated signing key, password change marker and grants. Eviction clears notes, cursors and pending approvals. Valid logins can refresh. Replace the same account's Web secret and redeploy on `AUTH_EXPIRED`. Use client revocation at `/revoke` for one login. To revoke all, replace the approval password, deploy, visit the root and check old access fails. Use a separate Worker for another account. Preserve origin, secrets, binding, class and migrations when deploying reviewed updates. To uninstall, revoke access, disconnect, delete the Worker, check namespace and secrets removal and remove unused Git permissions.

## 验收记录 / Evidence

2026-12-27 · Ubuntu 24.04 x86-64, Node 24.22.1, Wrangler 4.177.0, Miniflare 5.20261217.1. 用 Node 24 在仓库根目录执行 / Run from the checkout with Node 24 after installing project dependencies.

```sh
npm ci --prefix tests/worker --ignore-scripts
npm run smoke:worker
```

- 本机 workerd 与 SDK 使用模拟上游。近期读取 1 次，历史 0 次，直接创建被拒绝。随后按 200、2,000 至 10,000 条核对进度，51 次请求含最后空页。重建后刷新、冷缓存重读、单次撤销及修改密码使旧授权失效均通过。无跨域请求或写入。
- Local workerd and the SDK verified one recent read without history sync, direct write denial, 10,000 synthetic 1 KiB notes in bounded calls (51 upstream pages including the final empty page), refresh across restarts, cold cache, revocation and password replacement. No writes or redirected requests reached the fixture.
- 未实测 / Pending — Workers Free + Claude Free, public connectivity to flomo, device, actual setup steps, credential time, deployment to first read within ten minutes, cold CPU, peak memory and concurrent cloud load. Local timings do not predict hosted performance. Record date, plan, device, both durations, commands, retries and outcome without credentials, memo text or raw responses.

### 早期基准 / Earlier Node baseline

2026-12-26 · `node scripts/measure-sync.mjs` after building on Linux Node 24.22.1 measured 303 ms to import and construct clients, then 613 ms CPU and 172,432 KiB peak process RSS for 50 mocked pages of 200 notes with 1 KiB bodies. The measurement includes Node overhead and excludes network latency. It cannot establish Worker isolate memory or CPU. The entry Worker forwards requests to a single SQLite object. See the separate [Durable Object CPU limits](https://developers.cloudflare.com/durable-objects/platform/limits/).
