// npm runs `prepare` on a plain install, on install from a Git URL, and before `npm pack` and
// `npm publish`. It builds dist/ for installs, so the package works when installed from Git.
// It skips when building isn't wanted or possible:
// - npm pack / npm publish: `prepack` builds (Yarn Classic runs only `prepack`).
// - --dry-run and --package-lock-only: nothing is installed.
// - No src/ (the published package, e.g. under `npm link`): dist/ is already built.
// - The build tools (typescript and @types/node) aren't both installed, as in a production-only
//   install: keep dist/ instead of deleting it and failing.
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
const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
if (!existsSync(join(packageDir, "src"))) {
  process.exit(0);
}
const typescriptDir = findInstalled(packageDir, "typescript");
const missing = [
  ...(typescriptDir ? [] : ["typescript"]),
  ...(findInstalled(packageDir, "@types/node") ? [] : ["@types/node"]),
];
if (missing.length > 0) {
  console.error(`prepare: ${missing.join(" and ")} not installed (production-only install), so the build is skipped.`);
  process.exit(0);
}

// Same steps as `npm run build`, but calls the compiler by its path, so the build doesn't need
// node_modules/.bin (missing under --no-bin-links).
for (const args of [
  [join(packageDir, "scripts", "clean-dist.mjs")],
  [join(typescriptDir, "bin", "tsc"), "-p", "tsconfig.json"],
]) {
  const result = spawnSync(process.execPath, args, { cwd: packageDir, stdio: "inherit" });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

// Looks in node_modules of this package and its parent directories, as Node's resolution does
// (so a package hoisted to a workspace root counts), but not in global folders.
function findInstalled(packageDir, name) {
  for (let dir = packageDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) {
      return candidate;
    }
    if (dirname(dir) === dir) {
      return undefined;
    }
  }
}
