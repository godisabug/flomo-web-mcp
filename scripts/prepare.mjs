// npm runs `prepare` on a plain install, on install from a Git URL, and before `npm pack` and
// `npm publish`. It builds dist/ for installs, so the package works when installed from Git.
// It skips when building isn't wanted or possible:
// - npm pack / npm publish: `prepack` builds (Yarn Classic runs only `prepack`).
// - --dry-run and --package-lock-only: nothing is installed.
// - TypeScript isn't installed (a production-only install): keep dist/ instead of failing.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;
if (env.npm_command === "pack" || env.npm_command === "publish") {
  process.exit(0);
}
if (env.npm_config_dry_run === "true" || env.npm_config_package_lock_only === "true") {
  process.exit(0);
}
if (!hasTypeScript(dirname(dirname(fileURLToPath(import.meta.url))))) {
  console.error("prepare: TypeScript is not installed (production-only install), so the build is skipped.");
  process.exit(0);
}

const npmCli = env.npm_execpath;
const result = npmCli
  ? spawnSync(process.execPath, [npmCli, "run", "build"], { stdio: "inherit" })
  : spawnSync("npm", ["run", "build"], { stdio: "inherit", shell: true });
process.exit(result.status ?? 1);

// Looks in node_modules of this package and its parent directories, as Node's resolution does
// (so a TypeScript hoisted to a workspace root counts), but not in global folders.
function hasTypeScript(packageDir) {
  for (let dir = packageDir; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "node_modules", "typescript", "package.json"))) {
      return true;
    }
    if (dirname(dir) === dir) {
      return false;
    }
  }
}
