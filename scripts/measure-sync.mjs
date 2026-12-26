// Run after npm run build. All requests stay in this process.
const start = performance.now();
const { createFlomoClients, loadEnv } = await import("../dist/lib.js");
const { readClient } = createFlomoClients(loadEnv({ FLOMO_AUTHORIZATION: "Bearer synthetic" }));
const initMs = performance.now() - start;
let pages = 0;
globalThis.fetch = async () => {
  const offset = pages++ * 200;
  return Response.json({
    data: Array.from({ length: 200 }, (_, i) => ({
      slug: "fixture" + (offset + i),
      updated_at: 1700000000 + offset + i,
      content: "<p>" + "x".repeat(1024) + "</p>",
    })),
  });
};
const before = process.cpuUsage();
const result = await readClient.syncAll();
const cpu = process.cpuUsage(before);
console.log({
  initMs,
  pages,
  count: result.totalCached,
  cpuMs: (cpu.user + cpu.system) / 1000,
  peakKiB: process.resourceUsage().maxRSS,
});
