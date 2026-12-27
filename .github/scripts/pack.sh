#!/usr/bin/env bash
# Exercise the same package lifecycle in CI and in the read-only release job.
set -euo pipefail
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
npm pack --pack-destination "$stage" --silent
mv "$stage"/*.tgz "${RUNNER_TEMP:?}/release.tgz"
tar -tzf "$RUNNER_TEMP/release.tgz" > "$stage/files"
for file in dist/index.js package.json README.md LICENSE dist/lib.js dist/lib.d.ts scripts/prepare.mjs docs/read-first.md; do
  grep -Fxq "package/$file" "$stage/files" || { echo "Missing $file" >&2; exit 1; }
done
if grep -Ev '^package/\.env\.example$' "$stage/files" | grep -E '/(\.env([./]|$)|\.npmrc$|\.git/|node_modules/)|^package/(src|tests)/' >/dev/null; then
  echo "Unexpected private or development files in package." >&2
  exit 1
fi

# Resolve both the SDK and the library outside the checkout.
cp .github/scripts/installed.mjs "$stage/"
(
  cd "$stage"
  echo '{"private":true}' > package.json
  npm install --ignore-scripts --no-audit --no-fund --prefer-online "$RUNNER_TEMP/release.tgz"
  node installed.mjs
)
sha256sum "$RUNNER_TEMP/release.tgz"
