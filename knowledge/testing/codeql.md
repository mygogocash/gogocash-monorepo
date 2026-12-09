---
type: Runbook
title: CodeQL
description: Dormant since the Actions retirement. Semgrep covers SAST on Depot CI.
tags: [audience:internal, testing, security]
timestamp: 2026-12-07T00:00:00Z
---

# CodeQL

## ⚠️ Currently dormant

GitHub Code Scanning Default Setup was turned off on 2026-12-07 (`state: not-configured`) because it cannot exclude `apps/api/src/test-support/recorded/**` (15k+ fixture files) or test suites and burned 15–20 minutes per PR while Depot `.depot/workflows/devsecops.yml` Semgrep already covers PR + weekly JS/TS SAST.

`.github/workflows/` and `.github/codeql/` were deleted in the
[Actions retirement](../../docs/GITHUB-ACTIONS-RETIREMENT.md) on 2026-07-25.
CodeQL does not run (also needed GitHub Advanced Security on a private repo).

Files are recoverable at commit `e80ee652`.

## Current SAST replacement

[`.depot/workflows/devsecops.yml`](../../.depot/workflows/devsecops.yml) runs
**Semgrep** (`p/typescript`, `p/javascript`, `p/nodejs`, `p/owasp-top-ten`) on
PRs and weekly, plus Trivy filesystem and full-history gitleaks.

## Traps, if CodeQL is restored

- **Do not list in-repo packs under `packs:`** in `.github/codeql/codeql-config.yml`.
  Init tries GHCR and fails on unpublished packs.
- Repo-root `codeql-workspace.yml` `provide` is **not applied** during Actions init.
- Wire the local Mongo sanitizer model pack on the **JS/TS analyze job** via
  `CODEQL_ACTION_EXTRA_OPTIONS` with `--additional-packs=…/.github/codeql` and
  `--extension-packs=mygogocash/gogocash-mongo-sanitizers`.
- Legacy repo-root `qlconfig.yml` (`source: local`) **breaks CodeQL 2.25+**.
- Expo Kotlin/Swift modules scan with `build-mode: none` — there is no repo-root
  Gradle or Xcode project.

## Current coverage

| Gate | Where |
| --- | --- |
| Staged secrets | `.githooks/pre-commit` gitleaks |
| Clean-tree secrets | `.depot/workflows/ci.yml` secrets job |
| Full-history secrets | `.depot/workflows/devsecops.yml` |
| SAST | Semgrep in `devsecops.yml` |
| Image CVE | Trivy in `images.yml` + fs in `devsecops.yml` |
