# 按连接读取隔离 / Per-connection read isolation (#57)

**暂缓发布。** 目前每个有效登录都能访问实例所连账号的全部笔记。只读只防写，元数据和标签都是请求选项。需要不同信任范围时，切勿共享这个端点。仅创建两个 OAuth 客户端不会区分可见内容。

**Defer release.** Every authorized grant can read the connected account. The loopback integration test uses two independent grants and one snapshot containing public and restricted fixtures. The second grant requests only public results then exercises the paths below. “Limited” is the intended policy in this experiment. No such server policy exists today.

| Surface | Observed today | Required before release |
| --- | --- | --- |
| List and search | Omitting caller filters restores all matches | Apply server policy before search, sorting, projection or paging |
| Status and sync | Cache count includes both records | Return authorized counts and coverage only, or suppress global statistics |
| Tags and random | Restricted tags and random memo visible even on failed refresh fallback | Count and sample only allowed candidates, including after failed refresh |
| Known slug | Direct read returns restricted content | Same response as absent, including HTML, files and URLs |
| Cursor | A second grant can resume the first grant’s current query. A new snapshot expires the old cursor | Bind to verified subject and policy revision alongside snapshot and query |
| Revocation, narrowing and unknown identity | Unknown tokens and revoked grants are rejected. No separate policy revision exists | Deny missing identity, invalidate outstanding cursors and recheck policy before returning cached or in-flight results |

The HTTP adapter verifies a grant but passes the same read client to every tool. To proceed, map authenticated grants to durable principals, define explicit local identities for stdio and library hosts, and enforce a single authorized view on every path. Keep raw snapshots internal. Repeat the two-grant cases during refresh, after a policy change and after restart, changing the characterization test to require denial before claiming isolation.

后续必须把已验证身份和权限版本带到所有读取入口。身份不明时拒绝，权限收窄后重新检查在途响应、缓存和游标。受限 slug 与不存在的响应保持一致。计数、标签统计和随机候选也要先过滤。未通过上述用例前不宣称支持隔离。
