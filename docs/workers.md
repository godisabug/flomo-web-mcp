# Cloudflare Workers Free · 个人只读连接器 / Personal read-only connector

2026-12-27 · 实验性。已通过 Workers Free 公网 SDK 首读，Claude Free 浏览器接入及十分钟目标待验。 [English](#english)

## 选择路径

| 条件 | 建议 | 成本和限制 |
| --- | --- | --- |
| 客户端能启动本地命令 | [本地 stdio](../README.md#快速开始) | 无托管费用，凭据留在电脑上。无需公网或远程授权 |
| 需要公网地址，没有服务器 | Workers Free + SQLite Durable Object | 免费额度内运行。无需自购域名、持久盘或外部数据库，受平台配额和网络限制 |
| 已有服务器、HTTPS 和运维能力 | [Docker](operations.md#docker) | 可零增量成本，保留出站网关与状态卷。自行维护证书、升级和备份 |

按不新增付费服务筛选。旧 Render 模板需要付费实例和盘。Render Free 的临时文件不能保证休眠后刷新授权，另接外部数据库需要再管理数据库凭据和跨服务请求。Workers 将授权和读取放在同一账号的一个对象中，适合优先验证免费远程接入。经常全库查询或希望限制出站网络时优先考虑本地或已有的 Docker 主机。

## 部署前

- 准备 Cloudflare Workers Free 账号、可创建仓库的 GitHub 或 GitLab 账号、仅含已知合成笔记的 flomo Web 账号。先确认可以访问 workers.dev 和添加自定义连接器。[Claude 官方说明](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp)目前允许免费用户添加一个，已有连接器会占用名额。地区、管理员权限及实际回调仍需核对。模板默认仅启用 Claude。
- Cloudflare 托管 Web 凭据与连接密码，处理发往 flomo 的请求和返回的笔记。读取结果会进入 AI 客户端。只读仍能读取整个账号。每个 Worker 只服务一个账号。SQLite 保存随机服务密钥、用于识别密码变更的校验值和授权状态。笔记缓存只在内存中。此处没有 Docker 网关，应用固定请求 flomo 源并拒绝重定向。
- 确认使用 Free。遇到付费或升级提示就停止。[Workers 限额](https://developers.cloudflare.com/workers/platform/limits/)包括每天 10 万次请求、每次 50 个子请求、每个隔离环境 128 MB 内存。[SQLite Durable Objects 免费额度](https://developers.cloudflare.com/durable-objects/platform/pricing/)另计每天 10 万次请求、13,000 GB-s 及存储读写限制。超限可能请求失败，日额度重置后重试。并发、长正文和频繁同步都会影响实际容量。

## 从浏览器接入

> 公网验收使用包含 Worker 的源码版本。若部署向导的默认分支缺少 `wrangler.jsonc`，请先在自己的仓库副本中选用包含该配置和 `src/remote/worker.mjs`的可信版本，再启动部署。

1. 单独计时[获取 Authorization](../README.md#获取-authorization)。准备密码管理器生成的独立随机连接密码，至少 12 字符。不要把这些值发到聊天、仓库、构建日志或截图中。
2. 凭据就绪后开始计时。[打开 Cloudflare 部署向导](https://deploy.workers.cloudflare.com/?url=https://github.com/godisabug/flomo-web-mcp)，检查源分支包含 `wrangler.jsonc` 和 SQLite 类 Connector。用自己的仓库副本部署，保留 CONNECTOR 绑定和默认迁移。只给必要的仓库授权。检查自动部署设置，只有受信任的代码才能接触凭据。
3. 在 Worker **Secrets** 填入 `FLOMO_AUTHORIZATION`（含 Bearer 前缀的完整值）和 `OAUTH_APPROVAL_PASSWORD`（连接密码）。若向导未提示，在 Settings → Variables and Secrets 中按 Secret 类型添加并部署。缺少配置时服务返回 503。无需手填服务密钥。
4. 打开部署后的 HTTPS 根地址，复制页面显示的完整 `/mcp` 地址。在 Claude 设置中添加自定义连接器，粘贴地址，OAuth 客户端 ID 和密钥留空。在自己的 Worker 域名下输入连接密码，核对回调为 `https://claude.ai/api/mcp/auth_callback`。
5. 确认工具中没有 `create_note`。新对话要求“用 list_notes 读取最近一条笔记”。仅当显示预先选定的合成笔记时停止计时。ping、空列表和授权成功均不算完成。历史读取每次最多同步 10 页，每页最多 200 条。若 `scope.complete=false` 且查询历史，重复 `sync_notes` 直至完整。休眠后缓存清空，游标失效，需从头查询。

### 可选接入 ChatGPT

先完成 Claude 首读。在 Settings → Variables and Secrets 添加文本变量 `OAUTH_CHATGPT`，值为 `true`，重新部署。保留原连接密码和对象绑定。使用 Wrangler 发布时，后续部署也要保留 `--var OAUTH_CHATGPT:true`。等到 `/.well-known/oauth-authorization-server` 返回 `authorization_response_iss_parameter_supported: true` 再创建插件。

打开网页版 [ChatGPT Plugins](https://chatgpt.com/plugins)，选择 **＋ → Add custom MCP server**。名称建议填 **flomo**，地址填同一个 `/mcp` 地址，选择 OAuth 和动态客户端注册（DCR），客户端 ID 和密钥留空。默认请求的权限范围勾选 `flomo`，基础授权范围填 `flomo`。核对风险提示，选择 **Create as a plugin**，安装后在新对话中使用。入口受工作区权限和安全限制影响，见 [OpenAI 接入指南](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt/)。核对授权页显示 ChatGPT，回调精确匹配 `https://chatgpt.com/connector_platform_oauth_redirect`。两端只读同一账号。分别检查工具和已知笔记，再撤销一端，确认另一端仍能读取。

服务在 MCP 初始化时提供名称和图标。已有插件可能保留创建时的设置。如果界面支持编辑，可将名称改为「flomo」，上传 [512 × 512 PNG](https://github.com/godisabug/flomo-web-mcp/blob/main/docs/images/flomo.png)，或使用部署域名下的 `/icon.png` 或 `/icon.svg`。更新服务后刷新工具列表。图标能否显示取决于客户端。

关闭开关会阻止 ChatGPT 注册、访问和刷新。重新启用后，未过期且未撤销的登录可恢复。要永久结束某次登录，请在关闭前通过 `/revoke` 撤销。

## 运维

- 登录仍在有效期内时，对象重建后可继续刷新。授权途中发生重建需重新连接。出现 `AUTH_EXPIRED` 时更新同一账号的 Web Secret 并重新部署。OAuth 刷新无法修复 Web 登录。
- 同时绑定自定义域名和 `workers.dev` 时，请停用 `workers.dev`，或在文本变量中将 `PUBLIC_URL` 设为规范的 `https://` 源地址，避免对象重建后被备用域名抢先锁定。
- 客户端可向 `/revoke` 撤销单次登录。要全部撤销，更换连接密码并部署；配置已启用 Durable Object 即时更新（`code_update_strategy: immediate`），访问根地址让新版本生效后仍需核对旧登录失效。移除客户端配置本身不能保证撤销。切换 flomo 账号请建独立实例。
- 升级前审阅变更，在自己的仓库合入指定版本后重新部署，保留原地址、Secrets、对象绑定、类与迁移历史。卸载时先撤销、断开连接，删除 Worker 并核对对象命名空间及 Secrets 已清除，取消不再使用的仓库授权。

## English

**Experimental. Public SDK read verified on Workers Free. Claude Free setup time remains unverified.** Choose [stdio](../README.en.md#quick-start) for desktop clients that can start commands. It needs no hosting. Choose [Docker](operations.md#docker) for an existing HTTPS host with spare capacity and an outbound gateway. Workers Free provides remote access within quotas without a separate database or paid disk. The legacy Render template requires payment. Its free compute alone loses local state on sleep.

1. Check access to workers.dev, a Workers Free account, GitHub or GitLab repository creation, and a synthetic-only flomo Web account. [Claude Free](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp) currently allows one custom connector. Check availability and admin permissions. Only Claude is enabled by default. Cloudflare holds your secrets and processes requests to flomo and the replies. Results reach your AI client. Read-only covers the whole account. Use one account per Worker. The app fixes the upstream origin and refuses redirects. Docker's network gateway is absent.
2. Check [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Object quotas](https://developers.cloudflare.com/durable-objects/platform/pricing/). Each has a separate 100,000 daily request allowance. Memory, CPU, duration and storage limits also apply. Requests can fail at quota. Stay on Free and stop if asked to upgrade.
3. If the default branch lacks `wrangler.jsonc`, select a trusted revision with both `wrangler.jsonc` and `src/remote/worker.mjs` in your repository copy before deploying. Time [Web credential collection](../README.en.md#getting-authorization) separately. Start the deployment timer when ready. [Open the deployment wizard](https://deploy.workers.cloudflare.com/?url=https://github.com/godisabug/flomo-web-mcp). Keep the SQLite migration and CONNECTOR binding. Restrict repository permissions and review automatic builds. Only deploy trusted code.
4. Set Worker **Secrets** `FLOMO_AUTHORIZATION` (full Bearer value) and `OAUTH_APPROVAL_PASSWORD` (a unique random password of at least 12 characters). If omitted by the wizard, use Settings → Variables and Secrets and deploy again. Missing settings return 503. Keep secrets out of chat, source, screenshots and logs.
5. Visit the HTTPS root and copy the displayed `/mcp` URL into Claude's custom connector settings. Leave client credentials blank. Enter the password only on your Worker domain. Verify the callback above. Check that `create_note` is absent. Ask for the latest note with `list_notes` in a new chat. Stop timing only when the expected fixture appears. History sync is capped at ten pages per call. Repeat `sync_notes` while history coverage is incomplete.
6. SQLite retains a generated signing key, password change marker and grants. Eviction clears notes, cursors and pending approvals. Valid logins can refresh. Replace the same account's Web secret and redeploy on `AUTH_EXPIRED`. Use client revocation at `/revoke` for one login. To revoke all, replace the approval password and deploy; immediate Durable Object updates (`code_update_strategy: immediate`) are enabled, and you should still visit the root and check old access fails. Use a separate Worker for another account. Preserve origin, secrets, binding, class and migrations when deploying reviewed updates. When attaching a custom domain alongside `workers.dev`, disable `workers.dev` or set the text variable `PUBLIC_URL` to the canonical `https://` origin so a secondary hostname cannot lock the object after eviction. To uninstall, revoke access, disconnect, delete the Worker, check namespace and secrets removal and remove unused Git permissions.

### Optional ChatGPT access

After the first Claude read, add the text variable `OAUTH_CHATGPT` with value `true` under Settings → Variables and Secrets. Redeploy with the same password and object binding. Keep `--var OAUTH_CHATGPT:true` on future Wrangler deploys. Wait for `authorization_response_iss_parameter_supported: true` at `/.well-known/oauth-authorization-server` before creating the plugin.

MCP initialization advertises the name and icon. Existing plugins may keep their original settings. Where supported, use the [512 × 512 PNG](https://github.com/godisabug/flomo-web-mcp/blob/main/docs/images/flomo.png) or the deployed `/icon.png` or `/icon.svg` and refresh tools after updating the server. Icon display depends on the client.

Open [ChatGPT Plugins](https://chatgpt.com/plugins) on the web. Select **+ → Add custom MCP server**, enter **flomo** as the display name and the same `/mcp` URL, then choose OAuth with dynamic client registration (DCR). Leave static credentials blank. Select `flomo` as the default scope and enter `flomo` as the base scope. Review the warning, select **Create as a plugin** and install it before use. [Workspace and security policies apply](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt/). Check the ChatGPT label and exact callback `https://chatgpt.com/connector_platform_oauth_redirect`. Both clients read the same account. Verify tools and a known note in each, revoke one login and confirm the other still reads. Disabling the flag blocks ChatGPT registration, access and refresh. Unexpired grants can resume when re-enabled. Use `/revoke` before disabling to end a login permanently.

## 验收记录 / Evidence

2026-12-27 · Ubuntu 24.04 x86-64, Node 24.22.1, Wrangler 4.177.0, Miniflare 5.20261217.1. 用 Node 24 在仓库根目录执行 / Run from the checkout with Node 24 after installing project dependencies.

```sh
npm ci --prefix tests/worker --ignore-scripts
npm run smoke:worker
```

- 本机 workerd 与 SDK 使用模拟上游。近期读取 1 次，历史 0 次，直接创建被拒绝。随后按 200、2,000 至 10,000 条核对进度，51 次请求含最后空页。重建后刷新、冷缓存重读、单次撤销及修改密码使旧授权失效均通过。无跨域请求或写入。
- Local workerd and the SDK verified one recent read without history sync, direct write denial, 10,000 synthetic 1 KiB notes in bounded calls (51 upstream pages including the final empty page), refresh across restarts, cold cache, revocation and password replacement. No writes or redirected requests reached the fixture.
- 本地模拟 Claude 和 ChatGPT 分别完成只读发现、读取、重建后刷新、单端撤销和重连。关闭 ChatGPT 后 Claude 仍可刷新和读取。
- Local simulated Claude and ChatGPT clients verified read-only discovery, reads, refresh after restart, independent revocation and reconnection. Claude could still refresh and read with ChatGPT disabled.

### Workers Free 公网验收 / Public SDK check

2026-12-27 · Ubuntu 24.04 x86-64 · Node 24.22.1 · Wrangler 4.177.0 · MCP SDK 1.32.3 · `4b62baf`

- 账号持有人确认 Workers Free。已有 workers.dev 子域和测试凭据，先执行 `wrangler login --device`。公开 main 的配置文件当时返回 404，使用当前检出版本执行 `wrangler deploy --name <新名称> --secrets-file <临时 JSON 文件>`。仅上传上文两个 Secret，发布后删除临时文件。
- 从首次发布到 SDK 完成首读用时 116 秒，一次成功。Wrangler 报告启动时间 56 ms。HTTPS 根地址、未授权请求返回 401、OAuth 发现、动态注册和 PKCE 授权均通过。发现 8 个工具，无 `create_note`。`list_notes(limit=1)` 的笔记标识与直连 flomo 的结果一致。刷新令牌发生轮换，撤销后访问和刷新均被拒绝。再次授权后将同一版本重新部署到原地址，部署前签发的刷新令牌可换取新令牌，再次读取匹配，随后撤销成功。
- The account owner confirmed Free. With an existing subdomain, credentials and Wrangler login, the first deployment reached a matching public SDK read in 116 seconds on the first attempt. Wrangler reported 56 ms startup. OAuth discovery, dynamic registration, PKCE, eight tools without `create_note`, refresh rotation and revocation passed. The SDK checked the latest note ID against a direct read in memory. A second grant survived redeployment of the same code. Refresh, another matching read and revocation succeeded.
- 待验项目包括取凭据耗时、通过向导在十分钟内完成 Claude Free 首读、云端休眠后刷新、冷启动 CPU、峰值内存与并发负载。116 秒的计时不含账号准备、登录或取凭据。
- Pending checks include credential collection time, the ten-minute browser setup target in Claude Free, refresh after cloud eviction, cold-start CPU, peak memory and concurrent cloud load. The SDK timer excludes account setup and credential collection, including login. Record retries and outcomes without credentials, memo text or raw responses.

### 双客户端公网验收 / Public dual-client check

2026-12-27 · Workers Free · Wrangler 4.177.0 · MCP SDK 1.32.3 · Worker version `60df3fcf-106e-4cef-bf38-46ba5cae09e1`

- 使用 SDK 模拟 ChatGPT 和 Claude 回调。核对资源与授权服务器发现文档、RFC 9207 声明、成功与错误回调的 `iss`、动态注册、PKCE 和只读工具发现。共 8 个工具，无 `create_note`。两端分别读取并与直连的最近一条笔记标识匹配。撤销 ChatGPT 后 Claude 刷新并重读成功，ChatGPT 重连后撤销 Claude，ChatGPT 仍可刷新并读取。所有本轮测试登录均已撤销，撤销后刷新和访问分别返回 400 和 401。
- The public SDK check used both callbacks and verified discovery, RFC 9207 metadata and issuer matching on success and error redirects, DCR, PKCE, eight read-only tools and matching recent note IDs. Each client refreshed and read after revoking the other. ChatGPT reconnected. All test grants were revoked and denied refresh and access. This check used simulated clients.

### ChatGPT 网页版首读 / ChatGPT Web

用户另反馈 ChatGPT iOS App 可读取笔记，本周查询响应较慢。尚无端到端耗时数据。

The user also confirmed reads in ChatGPT for iOS and reported a slow weekly query. End-to-end latency has not been measured.

2026-12-27 · Windows · Microsoft Edge · Workers Free

- ChatGPT 网页版自定义 MCP 插件采用 OAuth 和动态客户端注册。创建时曾出现通用设置验证错误。复测时默认与基础授权范围均填 `flomo`，确认风险提示后通过。缺少首次失败的请求证据，无法确定原因。
- 注册返回 201，授权回调返回 302，令牌交换返回 200。界面显示已连接账户，对话报告已读取最新一条笔记，服务端同期收到成功的 MCP 请求。未核对对话中的笔记标识。保留此连接。套餐、完整耗时、真实客户端刷新、撤销和重连待验。
- ChatGPT Web in Edge completed DCR, OAuth and a first read. The conversation reported a recent note and the Worker received successful MCP requests. The note ID was not independently checked in the conversation. A previous settings validation error remains unexplained. The connection remains active. Plan, total setup time, in-app refresh, revocation and reconnection remain unverified.

### 早期基准 / Earlier Node baseline

2026-12-26 · `node scripts/measure-sync.mjs` after building on Linux Node 24.22.1 measured 303 ms to import and construct clients, then 613 ms CPU and 172,432 KiB peak process RSS for 50 mocked pages of 200 notes with 1 KiB bodies. The measurement includes Node overhead and excludes network latency. It cannot establish Worker isolate memory or CPU. The entry Worker forwards requests to a single SQLite object. See the separate [Durable Object CPU limits](https://developers.cloudflare.com/durable-objects/platform/limits/).
