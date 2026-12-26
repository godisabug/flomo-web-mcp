# 连接与运维 / Connector operations

先确认有 flomo Web 登录、支持自定义 MCP 的 App 账号与管理员许可，核对套餐限制。主机、域名、云盘和 App 可能收费。凭据留在主机，查询发往 flomo，返回内容会进入 App。用仅含合成笔记的测试账号验收。只读仍可查看整个账号。

Check Web access, custom MCP availability, plan and admin permissions first. Hosting, domain, disk and App fees may apply. The host holds Web credentials, contacts flomo and sends results to the App. Use a synthetic-only account for testing. Read-only access covers the whole account.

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
