# 远程连接器（自部署）

可在自有 HTTPS 端点添加 Claude 自定义连接器。接入前先确认账号权限，查看[部署、费用与实测范围](operations.md)。ChatGPT 回调需要单独启用，真实 App 兼容性待验证。

本地用[只读 stdio 构建](../README.md#快速开始)就够的话，不需要这个。

## 它做什么

```
Claude ──HTTPS──> 反向代理(443) ──> gateway(127.0.0.1:8787) ──> server ──(经 gateway)──> flomoapp.com:443
                                                               ├─ /mcp        MCP（Streamable HTTP，无状态）
                                                               ├─ /authorize  OAuth 授权
                                                               ├─ /token      OAuth 换取/刷新 token
                                                               ├─ /register   动态注册（设了连接密码才开放）
                                                               └─ /.well-known/...  OAuth 发现信息
```

- 新模板默认只读，工具与 stdio 一致。可用 `get_sync_status` 本地查看同步状态。仅在启用写入时提供 `create_note`。
- **认证**：OAuth 2.1 + PKCE，两种连接方式：
  - 「添加自定义连接器」对话框能填客户端时，填预先配置的 `OAUTH_CLIENT_ID` + `OAUTH_CLIENT_SECRET`，授权直接放行：拿不到密钥的人换不到 token。
  - 对话框不能填时（例如手机 App），Claude 用动态注册（RFC 7591）自己注册一个公开客户端，回调地址只能是 `https://claude.ai/api/mcp/auth_callback`。任何人都能注册，所以授权时会打开一个页面，要输入连接密码 `OAUTH_APPROVAL_PASSWORD`；没设这个密码就不开放注册。同一个来访 IP 15 分钟内输错 10 次会被暂时锁住，别人输错不会锁住你。
- **token**：HMAC 自签名，绑定 `PUBLIC_URL/mcp`，别的服务器即使用同一个密钥也不认。access token 1 小时，refresh token 180 天。改 `OAUTH_CLIENT_SECRET` 即作废全部 token 和已注册的客户端。
- **refresh token 只能用一次**：每次刷新都换一个新的。旧的被再次使用（说明有人拿到了副本）时，这次登录发出的所有 token 一起作废，要重新授权。刚换掉的旧 token 在 30 秒内还能用，免得网络重试被当成盗用。每次登录的记录存在 `STATE_FILE`（compose 里是数据卷 `state` 里的 `/data/state.json`），重启不丢。
- **出站白名单**：`server` 所在的 Docker 网络没有出口，只能经 `gateway` 的 HTTPS 代理访问 `GATEWAY_ALLOW_HOSTS` 里的域名（默认只有 `flomoapp.com`）的 443 端口，连不到宿主机、局域网、tailnet 和其他外网地址。网关还会核对 TLS 握手里请求的域名（SNI），和 CONNECT 的域名不一致就断开，所以同一个 IP 上的其他网站也连不上。网关看不到 TLS 里面的内容，唯一剩下的口子是：与 flomo 共用 IP、又不核对 Host 的站点（domain fronting）。
- **同步缓存**：`sync_notes` 的结果在进程内共享，跨请求可用；重启后需要重新同步。

## 准备

- 一台能跑 Docker（含 compose 插件）的机器，有一个指向它的域名。
- 一个反向代理负责 HTTPS，把流量转给 `127.0.0.1:8787`。下文以 nginx + certbot 为例，Caddy 或隧道也可以。
- flomo Web 登录态 `FLOMO_AUTHORIZATION`，获取方法见 [README](../README.md#获取-authorization)。

## 1. 配置

部署文件都在 [`deploy/docker/`](../deploy/docker/)：

```bash
git clone https://github.com/godisabug/flomo-web-mcp.git
cd flomo-web-mcp
git switch --detach edeed4e8e8f3834acd388c0a248f858020195bcc
cd deploy/docker
cp .env.example .env
chmod 600 .env
openssl rand -hex 32   # 填到 OAUTH_CLIENT_SECRET
```

| 变量 | 说明 |
| - | - |
| `FLOMO_READ_ONLY` | 新模板为 true。显式 false 或旧配置未设置时允许创建 |
| `OAUTH_CHATGPT` | 实验性选项。默认关闭，启用时还需要设置连接密码 |
| `PUBLIC_URL` | 公网 HTTPS 地址，只写域名，例如 `https://flomo.example.com`。Claude 里填 `PUBLIC_URL/mcp` |
| `OAUTH_CLIENT_ID` | 任意字符串，例如 `my-claude-client` |
| `OAUTH_CLIENT_SECRET` | 至少 32 位，用 `openssl rand -hex 32` 生成 |
| `OAUTH_APPROVAL_PASSWORD` | 连接密码，至少 12 位。设了才开放动态注册，每次授权都要输入 |
| `FLOMO_AUTHORIZATION` | flomo Web 登录态 |
| `FLOMO_TIMEZONE` | 默认 `Asia/Shanghai` |
| `PORT` / `HOST` | 监听地址，默认 `8787` / `127.0.0.1`（只让本机的反向代理连）。只在不用 Docker 运行时有效，compose 里固定为 8787 / `0.0.0.0`，要换宿主机端口请用 `HOST_PORT` |
| `STATE_FILE` | 保存登录记录（refresh token 轮换用）的文件。compose 里固定为 `/data/state.json`。不用 Docker 时不设就只存在内存里，每次重启后 Claude 都要重新授权 |
| `HOST_PORT` | 宿主机上绑定的端口（只绑 127.0.0.1），默认 `8787`，只给 compose 用 |
| `TRUST_PROXY` | 前面有几层反向代理，默认 `1`。只认本机或内网代理传来的 `X-Forwarded-For`，用来按 IP 计算连接密码输错次数 |

密钥和密码只放在服务器的 `.env`、你的密码管理器和 Claude 的连接器设置里。`.env` 不进仓库。

## 2. 启动并检查白名单

```bash
docker compose up -d --build
docker compose ps                         # server 和 gateway 都是 Up
curl -s http://127.0.0.1:8787/healthz     # {"ok":true}
```

两个容器都是只读根文件系统，`server` 内存上限 256 MB，`gateway` 64 MB，只有 `gateway` 在 `127.0.0.1` 上开端口。

检查出站（应该只有第一行通）：

```bash
P='const f=u=>fetch(u,{signal:AbortSignal.timeout(8000)}).then(r=>console.log(u,"通",r.status),e=>console.log(u,"不通",e.cause?.code??e.message));'
docker compose exec server node -e "$P f('https://flomoapp.com/')"
docker compose exec server node -e "$P f('https://example.com/')"     # 不在白名单
docker compose exec -e NODE_USE_ENV_PROXY=0 -e HTTPS_PROXY= server node -e "$P f('https://flomoapp.com/')"   # 不走网关：应 ENETUNREACH 或 EAI_AGAIN
docker compose logs gateway | tail -5     # 被拒的请求有 "event":"denied"
```

Node 22 的 `fetch` 要设 `NODE_USE_ENV_PROXY=1` 才走 `HTTPS_PROXY`（compose 已设好，日志里会有一行实验性功能的提示）。万一它不生效，请求会直接失败，而不会绕过网关。

flomo 以后换了 API 域名时，日志里会有 `"event":"denied"`，把新域名加到 `compose.yaml` 里的 `GATEWAY_ALLOW_HOSTS`（逗号分隔）再 `docker compose up -d`。

## 3. 反向代理和证书（nginx 示例）

```bash
sudo cp nginx.example.conf /etc/nginx/sites-available/flomo.example.com
sudo sed -i 's/flomo.example.com/你的域名/' /etc/nginx/sites-available/flomo.example.com
sudo ln -s /etc/nginx/sites-available/flomo.example.com /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d 你的域名
```

示例配置关了代理缓冲、读写超时 300 秒，适合 Streamable HTTP 的流式响应。`HOST_PORT` 不是 8787 时，把配置里的端口改成同一个。

检查：

```bash
curl -s https://你的域名/healthz
curl -s https://你的域名/.well-known/oauth-protected-resource/mcp
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://你的域名/mcp   # 401
```

## 4. 在 Claude 里添加

在 Claude 的设置里找到「添加自定义连接器」：

- 名称：`flomo`
- URL：`https://你的域名/mcp`
- 对话框里有填 OAuth 客户端的地方时，填 `OAUTH_CLIENT_ID` 和 `OAUTH_CLIENT_SECRET`，授权时不用输密码
- 没有时什么都不用填，Claude 会自己注册；连接时会打开「授权 Claude 访问 flomo」页面，输入连接密码后跳回 Claude

## 日常维护

- **flomo 登录态过期**（工具返回 `AUTH_EXPIRED`）：改 `.env` 里的 `FLOMO_AUTHORIZATION`，`docker compose up -d`。Claude 那边不用动。
- **作废所有 token**：换 `OAUTH_CLIENT_SECRET` 并 `docker compose up -d --force-recreate server`。Claude 自己注册的客户端也会失效，需要删掉连接器重新添加。只想让所有设备重新授权、保留已注册的客户端时，`docker compose down` 后删掉数据卷 `state`（`docker volume rm docker_state`，名字以 `docker volume ls` 为准）再 `docker compose up -d`。
- **换连接密码**：改 `OAUTH_APPROVAL_PASSWORD` 并 `docker compose up -d --force-recreate server`。已经连上的不受影响。
- **更新源码部署**。上面的安装步骤固定了主线提交。先备份配置并记录当前提交。在 `deploy/docker` 目录执行 `git fetch origin main`，用 `git switch --detach <已核验的提交哈希>` 切换版本，再执行 `docker compose up -d --build --remove-orphans`。保留状态卷，复查只读工具列表和登录刷新。
- **看日志**：`docker compose logs -f`。日志不包含 token 和笔记内容。

## 卸载

```bash
docker compose down --rmi local --volumes
sudo rm /etc/nginx/sites-enabled/flomo.example.com /etc/nginx/sites-available/flomo.example.com
sudo nginx -t && sudo systemctl reload nginx
sudo certbot delete --cert-name 你的域名
```

再在 Claude 里删掉这个连接器。

## 不用 Docker 运行

```bash
npm ci && npm run build
FLOMO_READ_ONLY=true PUBLIC_URL=https://你的域名 OAUTH_CLIENT_ID=... OAUTH_CLIENT_SECRET=... FLOMO_AUTHORIZATION=... node dist/remote/index.js
```

也会读取当前目录的 `.env`。这样运行没有出站白名单，服务能访问的地方就是这台机器能访问的地方。默认只监听 `127.0.0.1`，由本机的反向代理转发；建议设 `STATE_FILE`（例如 `./data/state.json`），否则每次重启后 Claude 都要重新授权。
