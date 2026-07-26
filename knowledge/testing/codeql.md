---
type: Runbook
title: CodeQL
description: Dormant since the Actions retirement. Config traps recorded for whoever restores it.
tags: [audience:internal, testing, security]
timestamp: 2026-07-26T00:00:00Z
---

# CodeQL

## ⚠️ Currently dormant

`.github/workflows/` and `.github/codeql/` were deleted in the
[Actions retirement](../../docs/GITHUB-ACTIONS-RETIREMENT.md) on 2026-07-25.
CodeQL does not run.

This concept exists so the hard-won configuration knowledge survives the
deletion. Files are recoverable at commit `e80ee652`.

## Traps, if restored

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

Secret scanning still runs via gitleaks in `.githooks/pre-commit`. Static
analysis of application code has **no replacement**.
