# 连接与运维 / Connector operations

先确认有 flomo Web 登录、支持自定义 MCP 的 App 账号与管理员许可，核对套餐限制。主机、域名、云盘和 App 可能收费。凭据留在主机，查询发往 flomo，返回内容会进入 App。用仅含合成笔记的测试账号验收。只读仍可查看整个账号。

Check Web access, custom MCP availability, plan and admin permissions first. Hosting, domain, disk and App fees may apply. The host holds Web credentials, contacts flomo and sends results to the App. Use a synthetic-only account for testing. Read-only access covers the whole account.

## Cloudflare Workers Free

没有服务器且需要远程连接时，先看[免费额度、账号条件和浏览器接入步骤](workers.md)。仅启用 Claude，只读。已在本地 workerd 验证重建后刷新。真实公网和十分钟接入待验。

For remote access without a server, see [free quotas, prerequisites and browser setup](workers.md#english). Read-only, Claude only. Refresh after eviction has passed locally. Public access and the ten-minute target remain unverified.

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

使用含 render.yaml 的分支，在 Render 新建 Blueprint。先看[实时价格](https://render.com/pricing)，Starter 实例和 1 GB 持久盘均付费。此路径没有 Docker 网关的出站域名限制。只输入 FLOMO_AUTHORIZATION 和至少 12 字符的 OAUTH_APPROVAL_PASSWORD。部署后从启动日志复制以 /mcp 结尾的地址，按上文读取测试笔记。Environment 页面可换凭据或轮换密钥，Manual Deploy 升级。卸载时删除服务和盘并确认停费。

Select New Blueprint with the revision containing render.yaml. Check the [current price](https://render.com/pricing) for paid Starter compute plus 1 GB of storage. Render lacks the Docker egress allowlist. Enter only FLOMO_AUTHORIZATION and OAUTH_APPROVAL_PASSWORD (12+ characters). Copy the /mcp URL from startup logs and perform the fixture read above. Rotate credentials or secrets in Environment. Upgrade via Manual Deploy. Delete the service and disk and check billing to uninstall.

2026-12-26 · 待验证 / Pending live validation. Record time to acquire credentials separately. Start the ten-minute target at Blueprint creation with credentials ready and stop when the App shows the expected memo. No cloud account, device, plan or elapsed time verified.

## Claude

授权时核对回调 https://claude.ai/api/mcp/auth_callback 。客户端可将 token 和客户端认证提交到 POST /revoke 撤销对应登录。重建需保留状态卷、地址和密钥。OAuth 刷新不能修复 flomo Web 登录，遇到 AUTH_EXPIRED 需更新 Web 凭据。

Check the exact callback above. A client can post its token and client authentication to /revoke to end that sign-in. Preserve state, origin and secret across rebuilds. OAuth refresh cannot renew an expired Web session. Replace the Web credentials on AUTH_EXPIRED.

2026-12-26 · Loopback SDK with synthetic data only. 公网 HTTPS、Claude 真机、套餐和耗时待验证 / Public HTTPS, device, plan and timing pending. Verify discovery, fixture read, refresh across restart, revocation and reconnection separately.

## ChatGPT (experimental)

仅在 App 允许自定义 MCP 并使用下列精确回调时，设置 OAUTH_CHATGPT=true 和连接密码，重启后在同一地址分别授权。动态注册将每个客户端绑定到一个回调。撤销单次登录不会撤销其他登录。两个 App 仍共享笔记范围。停用时先撤销，再关闭开关。

Enable OAUTH_CHATGPT=true with OAUTH_APPROVAL_PASSWORD only for an account offering custom MCP with the exact callback https://chatgpt.com/connector_platform_oauth_redirect . Restart and authorize each App separately on the same endpoint. Revoking one grant leaves other logins active. Both see the same notes. Revoke before disabling.

2026-12-26 · 仅验证模拟客户端，真实 App 的注册方式、回调、套餐、设备、耗时和重连待验证。SDK clients only. Live registration, callback, plan, device, timing and reconnection remain unverified. Check account fees and data flow above before connecting.

## 容器验收 / Container evidence

CI 的 `compose-smoke` 使用独立临时项目，从固定的只读源码版本 `edeed4e` 构建旧镜像。验证非 root 状态卷、网关限制和首次读取后，保留状态卷升级到当前镜像。模拟 Web 登录过期时，OAuth 刷新仍可成功，读取返回 `AUTH_EXPIRED`。更新 Web 凭据并重建后，检查冷缓存重读、只读零写入和撤销。回滚到原镜像后确认被撤销的授权仍失效，新登录可读取。卸载后检查临时容器和卷已清除。真实公网 HTTPS 和 App 体验需另行验收。

The disposable CI project starts with the read-only source revision `edeed4e`. It checks non-root volume access, gateway restrictions and a known read, then upgrades with the same volume. OAuth refresh can succeed while expired Web credentials cause `AUTH_EXPIRED`. After replacing those credentials and recreating the service, the test checks a cold read, zero writes and revocation. After rollback, a revoked login must still fail and a new login must read the fixture. Cleanup checks for leftover containers and volumes. Live HTTPS and App validation remain separate.
