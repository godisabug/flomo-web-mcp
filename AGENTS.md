# Pull request checks

- Follow [CONTRIBUTING.md](CONTRIBUTING.md). Run `npm run verify` before opening a PR.
- CI verifies every PR update. Codex reviews a non-draft PR when opened, reopened or marked ready. Each review covers the commit identified in its footer. For substantial follow-up changes, use draft mode and mark ready when another review is warranted.
- Check findings against the current code. Batch confirmed defects and regression tests into one update where practical. Resolve blocking defects and required checks before merging.
- Treat automated comments as feedback. Summarize remaining non-blocking suggestions instead of pushing repeatedly to obtain a silent review. Do not toggle draft status or reopen a PR just to retry an advisory review.
