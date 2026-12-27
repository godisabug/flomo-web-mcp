# 提案 0002：从部署到在 AI App 中读到第一条 flomo 笔记

2026-12-26 · 方案调研，尚未部署验证。现有可用路径见[自部署指南](../remote.md)。

## 用户体验与取舍

目标是让个人用户只部署一次，在不同 AI App 里分别授权，同一个 HTTPS `/mcp` 地址可重复使用。每个实例只服务一个 flomo 账号。首次使用无需安装本地 MCP 客户端，也无需先同步全库。

1. 先选 AI App，确认账号、套餐、地区、管理员权限及当前设备具备自定义连接器入口。无法接入时，在用户付费或配置凭据前说明。
2. 选部署方式。无服务器用户点击模板，在自己的云账号中确认费用和数据处理范围。有服务器用户运行引导命令。目标只要求填写 flomo Web 登录凭据和自设连接密码，域名等自托管前提单列。
3. 部署完成页提供可复制的 MCP 地址、对应 App 的操作步骤和故障提示。用户在 App 中添加地址，在自己的连接器域名下授权。flomo 凭据只填入部署环境的秘密配置，不发给模型、聊天窗口或项目维护者。用户需知道所选云平台会处理凭据，调用返回的笔记会交给所用 AI 服务。
4. 在新对话中请求“列出最近一条笔记”。授权后用真实工具读取验证，区别无笔记、授权失败和 flomo 登录过期。提供更新凭据、单独撤销某个 App、升级及删除实例的步骤。

**衡量方式**：从已有云账号和 flomo 登录态开始，记录到首次读成功的耗时、必填项、手动命令数和重试次数，另记获取 flomo 凭据耗时。无服务器路径目标为零命令、两项手填、十分钟内完成。用新账号实测后再发布按钮。当前获取 Web 登录态仍依赖浏览器，需单独验证纯手机用户能否完成，不能承诺全程手机操作。

## 部署方案选择

| 路径 | 优点 | 代价与决策 |
| --- | --- | --- |
| 无服务器，接受付费 | [Render 部署按钮](https://render.com/docs/deploy-to-render)和 [Blueprint](https://render.com/docs/blueprint-spec) 可复用 Dockerfile、提示输入秘密、自动生成密钥 | 首个验证对象。使用单实例和[付费持久盘](https://render.com/docs/disks)。[免费实例](https://render.com/docs/free)会休眠且文件系统临时，不作为长期方案 |
| 无服务器，优先低成本 | [Deploy to Cloudflare](https://developers.cloudflare.com/workers/platform/deploy-buttons/) 支持资源配置和 Secrets，目标使用 workers.dev 地址 | 同期验证 Workers。需适配请求处理、授权状态和缓存生命周期。通过下述测试后，再按实际费用和操作数决定是否首推 |
| 已有服务器或 NAS | 复用 [Docker Compose](../../deploy/docker/compose.yaml) 的隔离网络、出站网关和状态卷 | 先发布固定版本镜像，引导生成配置与密钥，自动检查卷权限和 HTTPS。已有反代直接复用，无反代可选自动证书代理。内网机器评估固定域名隧道，[临时隧道](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)仅供测试 |
| 项目方集中托管 | 用户无需部署 | 暂缓。会集中保管个人登录态，现有单账号共享缓存不能直接服务多个用户 |

### 最小验证范围

- **Render**：从平台提供的 [RENDER_EXTERNAL_URL](https://render.com/docs/environment-variables) 确定外部地址，显式 PUBLIC_URL 优先。使用平台端口，固定客户端标识，自动生成并保留服务密钥。验证非 root 写入状态盘、更新后刷新令牌继续有效、代理 IP 和限流正确。单容器没有 Compose 出站隔离，需限制 flomo 请求目标和重定向，并明确剩余差异。
- **Workers**：参考 [Cloudflare 远程 MCP 示例](https://github.com/cloudflare/ai/tree/main/demos/remote-mcp-github-oauth) 的 createMcpHandler 和 [OAuth Provider](https://github.com/cloudflare/workers-oauth-provider) 的职责划分。保留个人实例授权审批，避免任意第三方登录即可访问笔记。用单实例对应的 [SQLite Durable Object](https://developers.cloudflare.com/durable-objects/platform/pricing/) 验证授权码一次性消费、令牌轮换、撤销与同步串行化。授权记录持久化，笔记仅留内存，对象回收时明确报告未同步。
- **性能门槛**：按 [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) 单独测 Worker 与对象的 CPU、子请求、内存和耗时。免费 Worker 每次 HTTP 请求的 CPU 预算为 10 ms。用合成数据验证 200、2,000、10,000 条笔记的读取、分批同步、续读、并发和冷启动。验证云端到 flomo 的真实连通性。若只能完成小规模读取，明确标注能力范围，优先推荐完整路径。
- **共同边界**：复用工具注册和 flomo 客户端。将当前 [Express 入口](../../src/remote/app.ts) 和[文件登录记录](../../src/remote/grants.ts) 与业务逻辑分离。各运行时执行相同的授权、读写、失败和重启测试。避免为每家 AI 服务复制工具实现。

## AI App 兼容性与验收

| App | 当前依据 | 下一步 |
| --- | --- | --- |
| Claude | [现有部署指南](../remote.md)覆盖预配置和动态注册，代码固定 Claude 回调 | 作为回归基线，分别记录网页、桌面、手机端的添加和调用能力 |
| ChatGPT | [官方连接说明](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt/)和[认证要求](https://developers.openai.com/apps-sdk/build/auth/)提供自定义 MCP 接入路径 | 第二个实测目标。核对实际客户端注册方式、回调、工具发现和写入确认。记录可用套餐与工作区限制 |
| Gemini | [Gemini Apps 帮助](https://support.google.com/gemini/answer/13695044)未能确认个人 App 可添加任意远程 MCP URL | 持续核实官方入口。Gemini CLI、API、企业产品的测试结果单独记录，不能作为个人 App 支持证据 |

1. 将 [OAuth 实现](../../src/remote/oauth.ts) 中的固定客户端、动态注册、回调、授权页面和安全策略统一按已启用的平台配置。精确匹配官方回调，禁止通配。隔离服务签名密钥和各客户端凭据，验证跨客户端授权码、令牌不能混用，撤销一个连接不影响另一个。
2. 借鉴 [GitHub MCP Server](https://github.com/github/github-mcp-server) 的安装入口和只读配置。新模板显式启用[只读模式](0001-reliable-flomo-tool-layer.md)，保留已有配置的行为。每个 App 先验证只读检索与回顾，再单独测试用户主动开启写入后的保存流程。记录客户端是否支持预览和确认，验证只提交一次，超时不自动重试。
3. 为每个 App 记录测试日期、版本、套餐、地区、部署路径、能否添加及能否调用。分别验收首次授权、工具发现、读取、跨会话同步、刷新、撤销和重新连接。另测两个 App 同时连接同一实例。未实测的组合保持待验证。
