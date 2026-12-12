---
type: Runbook
title: CodeQL
description: Runs on pushes to main and weekly (JS/TS, Python, Actions), never on PRs. Semgrep covers PR SAST on Depot CI.
tags: [audience:internal, testing, security]
timestamp: 2026-12-12T00:00:00Z
---

# CodeQL

## Current setup

[`.github/workflows/codeql.yml`](../../.github/workflows/codeql.yml) scans every
push to `main`, plus a weekly run, for JavaScript/TypeScript, Python and GitHub
Actions. It never runs on pull requests, so it adds no wait to a PR. It runs on
GitHub-hosted runners, which are free while the repository is public.

GitHub Code Scanning Default Setup was turned off on 2026-12-07 because it
scanned every PR for 15 to 20 minutes and could not skip
`apps/api/src/test-support/recorded/**`. Its last scan, on 2026-12-07, left 186
alerts open, and its Kotlin and Swift jobs failed ("No build command found",
"No Xcode project or workspace found"). Once this workflow has scanned `main`,
delete the old default-setup configuration on the code scanning tool status
page so its stale alerts close.

[`.github/codeql/codeql-config.yml`](../../.github/codeql/codeql-config.yml)
skips tests, recorded fixtures, evidence files and the native module folders.
The JS/TS job loads the local Mongo sanitizer model pack in
`.github/codeql/gogocash-mongo-sanitizers`, so the helpers in
`apps/api/src/common/mongo-query.ts` count as NoSQL-injection barriers.

## Not scanned: Expo Kotlin and Swift

The Expo native modules have no Gradle or Xcode project until `expo prebuild`
runs, so CodeQL cannot build them. Scanning them again needs a job that runs
the prebuild first (the retired workflow at commit `e80ee652` shows how).

## Traps

- **Do not list in-repo packs under `packs:`** in `.github/codeql/codeql-config.yml`.
  Init tries GHCR and fails on unpublished packs.
- Repo-root `codeql-workspace.yml` `provide` is **not applied** during Actions init;
  it serves local CodeQL CLI runs.
- Wire the local Mongo sanitizer model pack on the **JS/TS analyze job** via
  `CODEQL_ACTION_EXTRA_OPTIONS` with `--additional-packs=…/.github/codeql` and
  `--extension-packs=mygogocash/gogocash-mongo-sanitizers`.
- Legacy repo-root `qlconfig.yml` (`source: local`) **breaks CodeQL 2.25+**.

## Current coverage

| Gate | Where |
| --- | --- |
| Staged secrets | `.githooks/pre-commit` gitleaks |
| Clean-tree secrets | `.depot/workflows/ci.yml` secrets job |
| Full-history secrets | `.depot/workflows/devsecops.yml` |
| PR SAST | Semgrep in `devsecops.yml` |
| Main SAST and alerts | CodeQL in `.github/workflows/codeql.yml` |
| Image CVE | Trivy in `images.yml` + fs in `devsecops.yml` |
