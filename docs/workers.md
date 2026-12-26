# Workers 评估 / Workers assessment · 2026-12-26

暂缓生产支持。Node 进程内快照和文件授权状态不能直接跨隔离实例使用。先在测试环境验证授权的原子轮换和撤销，再测分批读取、冷启动与内存上限。

Defer production support. After building, run `node scripts/measure-sync.mjs`. On Linux Node 24.22.1, a single cold process took 303 ms to import the library and construct clients. Syncing 50 mocked pages of 200 unique memos with 1 KiB bodies took 613 ms CPU with 172432 KiB peak process RSS. This includes Node overhead and excludes network latency. Worker startup and isolate memory remain unmeasured.

[Limits](https://developers.cloudflare.com/workers/platform/limits/) list one second of startup, 128 MB per isolate, 10 ms CPU and 50 subrequests per free invocation. The default run alone uses all 50 requests before a confirming short page. The maximum of 100 pages exceeds that budget. Paid defaults allow 30 seconds CPU and 10000 subrequests but retain the memory limit.

At [Standard rates](https://developers.cloudflare.com/workers/platform/pricing/), assuming the same CPU usage, 100000 such runs per month would consume 61.3 million CPU ms. Above 30 million included, the CPU increment is about USD 0.63 at USD 0.02 per million. This excludes the subscription, storage, other traffic and retries. Memory and consistency are the first constraints.

The file-based grant store needs durable single-writer transactions for rotation, grace, revocation and expiry across eviction. Evaluate a Durable Object with transactional storage for grants only. Test concurrent refresh and restart before proceeding. A cold isolate must explicitly expire cursors and rebuild a bounded session snapshot. Avoid persisting private memos. Measure actual cold latency, peak memory and upstream traffic with synthetic data before revisiting.
