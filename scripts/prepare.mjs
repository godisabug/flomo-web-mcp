// npm runs `prepare` on a plain install, on install from a Git URL, and before `npm pack` and
// `npm publish`. It builds dist/ for the installs, so the package works when installed from Git.
// - npm pack / npm publish: `prepack` builds (Yarn Classic runs only `prepack`), so skip here.
// - Production-only installs (`--omit=dev`, NODE_ENV=production): TypeScript isn't installed, so
//   skip instead of deleting dist/ and failing.
import { spawnSync } from "node:child_process";

const env = process.env;
if (env.npm_command === "pack" || env.npm_command === "publish") {
  process.exit(0);
}

const omitsDev =
  (env.npm_config_omit ?? "").split(/[\s,]+/).includes("dev") ||
  env.NODE_ENV === "production" ||
  env.npm_config_production === "true";
if (omitsDev && !(env.npm_config_include ?? "").split(/[\s,]+/).includes("dev")) {
  console.error("prepare: production-only install, so the build is skipped.");
  process.exit(0);
}

const npmCli = env.npm_execpath;
const result = npmCli
  ? spawnSync(process.execPath, [npmCli, "run", "build"], { stdio: "inherit" })
  : spawnSync("npm", ["run", "build"], { stdio: "inherit", shell: true });
process.exit(result.status ?? 1);
