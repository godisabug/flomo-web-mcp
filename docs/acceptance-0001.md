# 第一阶段验收记录与 0.3.0 发布缺口

最新进展见[0.3.0 发布与 App 验收记录](acceptance-0002.md)。下文保留第一阶段核对时的状态。

2026-12-27 核对 [#41](https://github.com/godisabug/flomo-web-mcp/issues/41) 下 #42–#57 的公开验收条件。主线为 `edeed4e`，本地整理分支为 `b1302ee`。下表是关闭建议，GitHub 上的 16 项均仍开放。后续任务见[规格 0002](specs/0002-release-and-app-validation.md)及 [#60](https://github.com/godisabug/flomo-web-mcp/issues/60)。

## 验收建议

“通过”表示既有证据支持原议题的交付范围。“待补证”表示已有部分实现和测试，仍缺指定场景。“未实测”表示缺少真实环境记录。评估项以风险和结论为交付物。

| 议题 | 状态 | 依据和剩余工作 |
| --- | --- | --- |
| #42 同步与 CLI 对齐 | 待补证 | [缓存测试](../tests/sessionSyncCache.test.ts)覆盖队列、失败保留旧快照、续读和创建回填。[双客户端测试](../tests/workflow.test.ts#L40)使用内存传输。按[规格 0001](specs/0001-read-first-mcp.md)还要在两个 OAuth 登录下交叠同步、读取与创建，验证失败恢复。CLI [c469b71](https://github.com/godisabug/flomo-web-cli/blob/c469b71/tests/readClient.test.ts#L184) 有等价分页用例，发布后再更新[共同基线](shared-core-sync.md)。 |
| #43 只读 | 通过 | [配置与写入测试](../tests/workflow.test.ts#L65)覆盖非法值、隐藏创建和两条写入口。下方独立安装复核了权限、工具数及全部读取工具。 |
| #44 创建结果 | 通过 | [响应丢失测试](../tests/workflow.test.ts#L80)记录一次 PUT，返回 unknown、不可重试。空内容为 not_applied。[调用方指引](read-first.md)说明意图确认和回查。 |
| #45 自托管 | 待补证 | [配置测试](../tests/deploy.test.ts)和 [Compose CI](https://github.com/godisabug/flomo-web-mcp/actions/runs/52024371940/job/160855817959) 已通过。仍缺更新 Web 凭据、撤销、升级、卸载的连贯演练及脱敏结果。 |
| #46 Render | 未实测 | [模板](../render.yaml)与[运维指南](operations.md)已列费用和配置。缺少实际部署至首条合成笔记的耗时、账号和设备记录。 |
| #47 Claude | 未实测 | [SDK 测试](../tests/remote/app.test.ts#L705)覆盖重启后刷新、空缓存和撤销。待用真实 App 完成授权、阅读、刷新、撤销和重连。 |
| #48 ChatGPT | 网页版首读通过 | 2026-12-27 · Windows Edge 创建个人插件、OAuth 授权和真实对话首读通过。[Workers Free 验收](workers.md#chatgpt-网页版首读--chatgpt-web)区分网页实测和 SDK 结果。真实 App 刷新、重建恢复、单端撤销和重连待验。 |
| #49 Workers | 评估通过 | [评估记录](workers.md)区分 Node 基准、本机 workerd 验证和未测的云端配额。暂缓生产支持。 |
| #50 覆盖范围 | 通过 | [状态和分页测试](../tests/workflow.test.ts#L101)验证本地状态零请求，以及“部分覆盖但匹配已尽”和“完整覆盖仍有余页”。 |
| #51 按需历史同步 | 通过 | [SDK 用例](../tests/workflow.test.ts#L131)验证近期路径、首次历史查询、过期回退及无快照失败。并发合并和部分续读另有缓存测试。双传输的冷启动回归列入下一阶段。 |
| #52 游标 | 通过 | [分页测试](../tests/workflow.test.ts#L162)覆盖条件及工具变化、跨实例、快照替换、创建回填和续页不刷新。 |
| #53 标签 | 通过 | [筛选测试](../tests/workflow.test.ts#L200)覆盖层级、相似前缀、排除优先、任一与全部、跨页和条件变更。 |
| #54 时间 | 通过 | [时间测试](../tests/workflow.test.ts#L226)与跨年样本覆盖带时区的半开区间、非法时间、并列排序和翻页。 |
| #55 字段投影 | 通过 | [元数据测试](../tests/workflow.test.ts#L256)逐字段核对列表、搜索及选定原文。[读取说明](read-first.md)明确投影不限制权限。 |
| #56 跨年回顾 | 通过 | [双传输测试](../tests/remote/app.test.ts#L806)先显式同步再续读。列表和搜索分别按每页 37 条核对 126 个有序标识、字段、链接、抽取原文和零写入。自然语言选用工具仍待实测。 |
| #57 按连接隔离 | 评估通过 | [双授权风险评估](read-isolation.md)记录共享快照、计数、已知标识和游标的暴露范围。现有身份体系没有权限版本，暂缓开放。所有有效登录均可读整个账号。 |

## 可复核的验证范围

- [主线 CI](https://github.com/godisabug/flomo-web-mcp/actions/runs/52024371940) 的 Node 20.19、22、24、26 及 Compose 作业均成功。容器重建前读取了合成笔记，重建后仅刷新令牌并请求工具列表。另有进程重启后缓存为空的测试。仍需在容器重建后再次读取已知笔记。
- 本地 Node 24.22.1、npm 11.19.1。UTC 完整验证通过，上海和纽约时区回归通过，每轮 214 项通过，跳过需 Docker 的一项。类型检查、构建、stdio、库入口与打包检查通过。
- 用 [pack.sh](../.github/scripts/pack.sh) 从 `b1302ee` 生成本地包，SHA-256 为 `c1aca2ae1af5dc418fae7d98bab39e54183dca73f8812382167b75cbab3739ba`。包内版本仍为 0.2.3，与 npm 同号发布物行为不同。**npm 0.2.3 会忽略只读开关。** 需要只读时参照[固定源码安装步骤](../README.md#快速开始)。
- 在源码目录外安装该文件。优先缓存安装曾报 SDK 版本无法解析，使用 npm 官方注册表和 `--prefer-online` 成功。通过安装后的命令行入口连接临时回环上游。只读发现 8 个工具，显式读写及未设置各 9 个。只读状态查询零请求，直接历史搜索从空缓存发起一次读取，再调用列表、原文、标签、显式同步和随机回顾均成功。旧客户端直接创建和库写客户端调用均被拒绝，合计 2 次读、0 次写。这是一次性实测，后续应在候选包 CI 中重跑。

## 发布前的工作顺序

1. 先将独立安装检查纳入 CI，确保发布前检查与待发布文件使用同一份 tarball。补双授权并发、双传输首次历史查询、唯一命中在未同步页以及 Compose 重建后冷缓存重读。保留原显式续读用例。
2. 按 [#14](https://github.com/godisabug/flomo-web-mcp/issues/14) 落实已公告的 Node.js 22.12 下限。当前 engines 仍为 20.19，启动只告警。同步调整最低版本 CI、依赖升级限制、双仓共享 README 和指纹、破坏性变更及迁移说明，协调 CLI 版本。
3. 固定候选提交、版本、运行时和包摘要，重跑安装、旧配置迁移、权限及依赖审计。现有实测不能代替最终候选包验收。
4. 真实 App 验收独立推进。先 Claude，再同端点 ChatGPT。仅使用隔离的合成数据账号，每个核心问题独立三次。后续免费远程验证见 [Workers 记录](workers.md)。14 天与 30 天观察从可用实例开始。尚无实测的平台保持待验证，不据此阻塞已独立通过验收的本地能力。
