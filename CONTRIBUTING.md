# Contributing

This project is a third-party MCP stdio server for flomo Web. It is not affiliated with flomo.

## Local Setup

```bash
npm install
npm run build
npm run verify
```

Use Node.js 22.12.0 or newer.

## Development Workflow

- Keep runtime changes in `src/` and tests in `tests/`.
- Run `npm run verify` before opening a pull request.
- Do not commit `.env`, tokens, cookies, memo content, HAR files, or raw flomo responses.
- Keep MCP tool documentation aligned with `src/server.ts` and `scripts/smoke-stdio.mjs`.
- README sections between `<!-- shared: ... -->` and `<!-- /shared -->` are identical in flomo-web-cli and flomo-web-mcp (both `README.md` and `README.en.md`). Change them in both repositories and update the fingerprints in `tests/readmeShared.test.ts`.
- Prefer small pull requests with a clear problem statement and verification notes.

## Shared Core Sync

- Record the source CLI tag and commit in `docs/shared-core-sync.md` for each synchronized release.
- Port equivalent flomo-facing behavior and test cases; do not compare adapter source files byte-for-byte.
- Keep CLI-only persistence and command concerns outside the MCP adapter.
- Use the same package version for Shared Core releases. Adapter-only releases may diverge until the next synchronized release.

## Release

Pushing a `v*` tag starts [publish.yml](.github/workflows/publish.yml). The tagged commit must be on `main`. A read-only job checks the package name and exact version tag, confirms the version is unpublished, runs `npm run verify` and explicitly runs `npm run prepublishOnly` for the production dependency audit. A registry error stops the release.

The publishing job alone has an OIDC token. It downloads the verified tarball by artifact ID and uses npm Trusted Publishing with lifecycle scripts disabled. The same packaging check runs in CI on Node.js 24.

npm Trusted Publishing is configured once on npmjs.com for:

- Package: `flomo-web-mcp`
- Repository: `godisabug/flomo-web-mcp`
- Workflow: `publish.yml`

To publish a new version:

1. Move the `CHANGELOG.md` Unreleased entries under the new version and, for a Shared Core release, update the baseline in `docs/shared-core-sync.md`.
2. Run `npm version <version> --no-git-tag-version` and `npm run verify`.
3. Commit the release, create the matching annotated tag, and push both:

```bash
git tag -a vX.Y.Z -m vX.Y.Z
git push origin main --follow-tags
```

## Pull request checks

Every PR update and push to `main` runs `npm run verify` in UTC on Node.js 22.12.0, 22, 24 and 26. Node.js 24 also checks the package contents and workflow files. It reruns the tests in Asia/Shanghai. Node.js 26 reruns them in America/New_York to cover a host with daylight saving time. New PR updates supersede older CI runs for that PR. Manual reruns and default-branch runs stay independent.

The disposable Compose job keeps its synthetic upstream, blocked-host check and token refresh after recreation. Only CI sets `COMPOSE_FILE` to apply [the upgrade fixture](.github/compose.ci.yaml), which selects local images, injects synthetic Web credentials and shortens health intervals. Production keeps the image defaults.

## Dependency Security

- `npm run verify` checks the code only. Dependency advisories are published continuously, so they are checked separately and never block unrelated changes.
- `.github/workflows/audit.yml` runs `npm run audit:prod` and `npm run audit:all` daily and on changes to package metadata, the lockfile, npm configuration or the audit workflow. Both reports run even if the first one finds an advisory.
- Dependabot opens pull requests for vulnerable dependencies (security updates) and grouped weekly version updates. Review and merge them instead of running `npm audit fix` by hand.
- `prepublishOnly` runs `npm run audit:prod`, so a release cannot be published while a runtime dependency has a moderate or higher advisory.

## Package Boundary

The GitHub repository contains source, tests, and maintenance files. The npm package is intentionally limited by `package.json#files` to runtime files and user-facing docs.
