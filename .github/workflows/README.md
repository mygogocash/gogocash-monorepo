# GitHub Actions — retired (native Depot CI)

The private monorepo no longer schedules GitHub Actions workflows for normal CI/CD.
**Canonical CI/CD lives in [`.depot/workflows/`](../../.depot/workflows/)** and runs
on the Depot CI engine (project `8jr212srbj`). See [`docs/depot.md`](../../docs/depot.md).

## Exception: CodeQL on main

`codeql.yml` scans pushes to `main`, plus a weekly run, for JS/TS, Python and
GitHub Actions. It never runs on pull requests, so it adds no wait to a PR. It
keeps the repository's code scanning alerts current; Semgrep on Depot CI still
covers PRs. GitHub-hosted runners are free while the repository is public.
See [`knowledge/testing/codeql.md`](../../knowledge/testing/codeql.md).

## Exception: Native iOS release builds

`native-ios-macos.yml` is the only other active workflow permitted here. It exists solely
because Depot CI is Linux-only and cannot provide macOS compute, whereas Depot's
`depot-macos-26` runner is provided via GitHub Actions.

This exception is strictly bound:
- It is `workflow_dispatch` only (manual releases, never PR or schedule triggers).
- It runs exclusively on `depot-macos-26` (external runners, billed at $0 by GitHub).
- It performs `eas build --local` so compute is entirely on Depot.

## Why

- Private GitHub repos bill Actions minutes; we already pay for Depot.
- Dual-running `.github/` + `.depot/` double-fired side-effect jobs
  (backup break-glass, docker bake, pre-deploy verify).
- Depot Code Access app is installed on `mygogocash/gogocash-monorepo`.

## Recovery

Prior workflow YAML is under [`_retired/`](./_retired/) for break-glass restore
only. Do **not** move them back to this directory without also disabling the
Depot copies — side effects would fire twice.

Dependabot (`.github/dependabot.yml`) still opens PRs; those PRs are gated by
Depot CI + `.githooks/pre-push`.

## Contract

`scripts/ci-workflows.test.mjs` asserts that `codeql.yml` and `native-ios-macos.yml`
are the **only** active `.github/workflows/*.yml` files at the top level of this
directory; that the iOS lane runs on `depot-macos-26` and never triggers on PR or
schedule; and that CodeQL never triggers on PR, scans `main` and weekly only, and
pins every action to a commit SHA.
