# GitHub Actions — retired (native Depot CI)

The private monorepo no longer schedules GitHub Actions workflows. **Canonical
CI/CD lives in [`.depot/workflows/`](../../.depot/workflows/)** and runs on the
Depot CI engine (project `8jr212srbj`). See [`docs/depot.md`](../../docs/depot.md).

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

`scripts/ci-workflows.test.mjs` asserts there are **zero** active
`.github/workflows/*.yml` files at the top level of this directory.
