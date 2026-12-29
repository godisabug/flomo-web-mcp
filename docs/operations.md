# 连接与运维 / Connector operations

先确认有 flomo Web 登录、支持自定义 MCP 的 App 账号与管理员许可，核对套餐限制。主机、域名、云盘和 App 可能收费。凭据留在主机，查询发往 flomo，返回内容会进入 App。用仅含合成笔记的测试账号验收。只读仍可查看整个账号。

Check Web access, custom MCP availability, plan and admin permissions first. Hosting, domain, disk and App fees may apply. The host holds Web credentials, contacts flomo and sends results to the App. Use a synthetic-only account for testing. Read-only access covers the whole account.

## Cloudflare Workers Free

没有服务器且需要远程连接时，先看[免费额度、账号条件和浏览器接入步骤](workers.md)。只读，默认仅启用 Claude，可选启用 ChatGPT。公网 SDK 首读、重新部署后刷新与重读、撤销均通过。休眠后刷新和 Claude Free 十分钟接入待验。

For remote access without a server, see [free quotas, prerequisites and browser setup](workers.md#english). The read-only Worker enables Claude by default and optionally accepts ChatGPT. Public SDK reads, refresh and reread after redeployment, and revocation passed. Refresh after cloud eviction and the ten-minute Claude Free setup target remain unverified.

## Docker

在 deploy/docker 下用 Bash 安全输入凭据。已有 .env 不会被覆盖。按 [代理示例](remote.md) 配置 HTTPS，保留网关域名限制。用私密编辑器从 .env 取连接密码。

Run in deploy/docker with Bash. Existing .env is never overwritten. Configure [HTTPS](remote.md) first and keep the outbound gateway allowlist. Read the approval password privately from .env.

```bash
read -rs -p 'Web Authorization: ' FLOMO_AUTHORIZATION
FLOMO_AUTHORIZATION="$FLOMO_AUTHORIZATION" node ../../scripts/setup-remote.mjs https://flomo.example.com
unset FLOMO_AUTHORIZATION
docker compose up -d --build
node ../../scripts/setup-remote.mjs --check
```

复制输出地址，在 App 授权并用 list_notes 读取一条已知合成笔记，检查没有 create_note。检查命令只验证非 root 卷权限、健康与 HTTPS 认证入口。更换 Web 凭据后用 docker compose up -d --force-recreate，轮换 OAUTH_CLIENT_SECRET 可撤销全部登录。升级时切换到已核验版本并重新构建，保留卷。卸载用 docker compose down，确认放弃登录后才删除卷和 .env。

Paste the printed endpoint in the App, authorize and read one known fixture with list_notes. Check create_note is absent. The check covers non-root volume permissions, health and HTTPS authentication only. Recreate after editing credentials. Rotate OAUTH_CLIENT_SECRET to revoke all logins. Rebuild from a reviewed revision with the same volume to upgrade. Use docker compose down to uninstall. Remove state and .env only when discarding logins.

## Render Blueprint（既有付费部署 / Existing paid deployments）

旧模板使用收费实例和 1 GB 持久盘，不列入免费方案。已有实例可在 Environment 更新凭据或轮换密钥，用 Manual Deploy 升级。卸载时删除服务和盘并确认停费。公网接入未验证。

The legacy template requires paid compute and a 1 GB disk. For existing deployments, update credentials or rotate secrets in Environment and upgrade via Manual Deploy. Delete the service and disk and check billing to uninstall. Public access remains unverified.

## Claude

授权时核对回调 https://claude.ai/api/mcp/auth_callback 。客户端可将 token 和客户端认证提交到 POST /revoke 撤销对应登录。重建需保留状态卷、地址和密钥。OAuth 刷新不能修复 flomo Web 登录，遇到 AUTH_EXPIRED 需更新 Web 凭据。

Check the exact callback above. A client can post its token and client authentication to /revoke to end that sign-in. Preserve state, origin and secret across rebuilds. OAuth refresh cannot renew an expired Web session. Replace the Web credentials on AUTH_EXPIRED.

2026-12-27 · 公网测试使用 SDK 模拟 Claude 回调。仍需在 Claude 内完成授权、工具发现、首读、刷新、撤销和重连，并记录设备、套餐与耗时。

The public SDK test used the Claude callback. Verify authorization, tool discovery, first read, refresh, revocation and reconnection in Claude. Record device, plan and elapsed time.

## ChatGPT (experimental)

启用后，授权服务器按 [RFC 9207](https://developers.openai.com/apps-sdk/build/auth/) 在成功和错误回调中返回与发现文档一致的 `iss`。旧的 Docker/Node.js 实例需先更新并重建至支持 RFC 9207 的版本，再启用 `OAUTH_CHATGPT=true` 并确认 `/.well-known/oauth-authorization-server` 返回 `authorization_response_iss_parameter_supported: true`。新建插件使用固定回调。若显示带有独立 ID 的回调，先核对线上发现文档，再重新创建插件。不要放宽回调白名单。

With ChatGPT enabled, successful and error redirects include the exact advertised issuer as `iss`. Update and rebuild existing Docker/Node.js instances to a revision with RFC 9207 support before enabling `OAUTH_CHATGPT=true` and verifying `authorization_response_iss_parameter_supported: true` at `/.well-known/oauth-authorization-server`. If a new plugin shows a callback-specific ID, verify live issuer metadata before recreating the plugin. Keep the exact callback allowlist.

以下设置适用于 Node.js、Docker 和 [Workers](workers.md#可选接入-chatgpt) 部署。仅在 App 允许自定义 MCP 并使用下列精确回调时，设置 OAUTH_CHATGPT=true 和连接密码，重启后在同一地址分别授权。动态注册将每个客户端绑定到一个回调。撤销单次登录不会撤销其他登录。两个 App 仍共享笔记范围。停用时先撤销，再关闭开关。

For Node.js, Docker and [Workers](workers.md#optional-chatgpt-access) deployments, enable OAUTH_CHATGPT=true with OAUTH_APPROVAL_PASSWORD only for an account offering custom MCP with the exact callback https://chatgpt.com/connector_platform_oauth_redirect . Restart and authorize each App separately on the same endpoint. Revoking one grant leaves other logins active. Both see the same notes. Revoke before disabling.

2026-12-27 · Node.js、本地 workerd 和 [Workers Free 公网](workers.md) 已通过双端 SDK 验收。ChatGPT 网页版已通过注册、授权和首读，真实客户端刷新、撤销和重连待验。Dual-client SDK checks passed locally and on Workers Free. ChatGPT Web registration, authorization and first read passed. In-app refresh, revocation and reconnection remain unverified. Check account fees and data flow above before connecting.

## 容器验收 / Container evidence

CI 的 `compose-smoke` 使用独立临时项目，从固定的只读源码版本 `edeed4e` 构建旧镜像。验证非 root 状态卷、网关限制和首次读取后，保留状态卷升级到当前镜像。模拟 Web 登录过期时，OAuth 刷新仍可成功，读取返回 `AUTH_EXPIRED`。更新 Web 凭据并重建后，检查冷缓存重读、只读零写入和撤销。回滚到原镜像后确认被撤销的授权仍失效，新登录可读取。卸载后检查临时容器和卷已清除。真实公网 HTTPS 和 App 体验需另行验收。

The disposable CI project starts with the read-only source revision `edeed4e`. It checks non-root volume access, gateway restrictions and a known read, then upgrades with the same volume. OAuth refresh can succeed while expired Web credentials cause `AUTH_EXPIRED`. After replacing those credentials and recreating the service, the test checks a cold read, zero writes and revocation. After rollback, a revoked login must still fail and a new login must read the fixture. Cleanup checks for leftover containers and volumes. Live HTTPS and App validation remain separate.
