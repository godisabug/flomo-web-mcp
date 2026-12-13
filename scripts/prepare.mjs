// npm runs `prepare` on a plain install, on install from a Git URL, and before `npm pack` and
// `npm publish`. Build in all of those, except a production-only install (`--omit=dev`), where
// TypeScript is missing: skip there instead of deleting dist/ and failing.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

// Look in this package's own node_modules only: a TypeScript further up the tree is not ours.
if (!existsSync(new URL("../node_modules/typescript/package.json", import.meta.url))) {
  console.error("prepare: TypeScript is not installed (production-only install), so the build is skipped.");
  process.exit(0);
}

const npmCli = process.env.npm_execpath;
const result = npmCli
  ? spawnSync(process.execPath, [npmCli, "run", "build"], { stdio: "inherit" })
  : spawnSync("npm", ["run", "build"], { stdio: "inherit", shell: true });
process.exit(result.status ?? 1);
