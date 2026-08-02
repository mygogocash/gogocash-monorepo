# Inert — GitHub Actions live at repo root

> ⚠️ **Historical as of 2026-07-25.** Every workflow below was deleted when GitHub
> Actions was retired for cost. Recover any of them with
> `git show e80ee652:.github/workflows/<name>`. Current gates: `.githooks/`.
> See [`GITHUB-ACTIONS-RETIREMENT.md`](../../../docs/GITHUB-ACTIONS-RETIREMENT.md).

GitHub **only** runs workflows under `.github/workflows/` at the monorepo root.

The YAML files in this directory are **legacy copies** and are **not executed**. Use:

| Purpose | Workflow |
|---------|----------|
| CI (lint, test, build) | `ci.yml` |
| Staging push CI gate | `ci-staging.yml` |
| GCP image build (rollback) | `build-staging.yml` |
| GCP Cloud Run release | `release-staging.yml` |
| Railway staging deploy | **Railway GitHub integration** on branch `staging` (not GHA) |

See `.github/workflows/README.md` for the full map.
