# GitHub Actions — retired (native Depot CI)

The private monorepo no longer schedules GitHub Actions workflows for normal CI/CD.
**Canonical CI/CD lives in [`.depot/workflows/`](../../.depot/workflows/)** and runs
on the Depot CI engine (project `8jr212srbj`). See [`docs/depot.md`](../../docs/depot.md).

## Sole exception: Native iOS release builds

`native-ios-macos.yml` is the only active workflow permitted here. It exists solely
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

`scripts/ci-workflows.test.mjs` asserts that `native-ios-macos.yml` is the **only**
active `.github/workflows/*.yml` file at the top level of this directory, that it
runs on `depot-macos-26`, and that it never triggers on PR or schedule.
