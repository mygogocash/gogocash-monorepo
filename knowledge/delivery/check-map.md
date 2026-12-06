---
type: Runbook
title: Check map
description: Every push-gate check, when it runs locally, and the CI job that runs it before merge. A root-file change runs typecheck (and lint where a workspace has it) locally and leaves the app and admin tests to CI.
tags: [audience:internal, delivery, testing]
timestamp: 2026-11-15T00:00:00Z
---

# Check map

The local push gate (`.githooks/pre-push`) is an early warning. The merge gate
is `CI / CI gate` in `.depot/workflows/ci.yml`, which runs on every pull request
to `main`. Which local steps run is chosen from the changed paths by
`scripts/ci/touched-areas.mjs`, with the areas in `scripts/ci/areas.json` (the
same path lists as the CI filters).

## A root-file change (#6456)

A change to a root file (`package.json`, `package-lock.json`, `turbo.json`,
`knip.json`, `tsconfig*.json`, `depot.json`, `docker-bake.hcl`, `cloudbuild/**`)
used to run every workspace's full suite locally, coverage runs included. It
took up to 17 minutes and locked the checkout. Now:

- It runs the typecheck and lint of `api`, `app` and `admin` locally, and the
  knowledge checks in full.
- It leaves the `app` and `admin` test runs to CI. CI runs them for every root
  change: the `app` and `admin-test` jobs list `root` in their `if`, and both are
  needs of `CI / CI gate`. The parity test in
  `scripts/ci/touched-areas.test.mjs` reads `ci.yml` and fails if that stops
  being true.
- A direct change under `apps/app/**` or `apps/admin/**`, or a `packages/**`
  change, still runs that workspace's tests locally.
- `PRE_PUSH_FULL=1 git push` runs every test locally, as before.

A step is a test step when its entry in `areas.json` says `"kind": "test"`;
only those are left to CI, and only when the area is reached through the
root's `fanOutLocalChecksOnly` list.

## Where each check runs

| Check (local label)                                          | Runs locally when                                                        | CI job (needs of `CI / CI gate` unless noted)                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| repo · hidden code                                           | every push                                                               | the scan runs in CI's `changes` job and in DevSecOps `hidden-code`; `repo-wide` runs the scanner's tests (`npm run test:hidden-code`)                                                                                                                                                                        |
| repo · agent doctor                                          | every push                                                               | none: local only (it checks this machine's `node_modules` against the lockfile)                                                                                                                                                                                                                              |
| api · typecheck                                              | `apps/api/**`, `packages/**`, a root file                                | `api-typecheck`                                                                                                                                                                                                                                                                                              |
| api · lint                                                   | same                                                                     | `api-lint`                                                                                                                                                                                                                                                                                                   |
| (api tests)                                                  | never locally                                                            | `api-test-shard-1` to `-3`, joined by `api-test`                                                                                                                                                                                                                                                             |
| app · typecheck                                              | `apps/app/**`, `packages/**`, a root file                                | `app`                                                                                                                                                                                                                                                                                                        |
| app · lint                                                   | same                                                                     | `app`                                                                                                                                                                                                                                                                                                        |
| app · tests                                                  | `apps/app/**`, `packages/**`; not a root file alone                      | `app` (3 shards and the coverage merge)                                                                                                                                                                                                                                                                      |
| admin · typecheck                                            | `apps/admin/**`, `packages/**`, a root file                              | `admin-typecheck`                                                                                                                                                                                                                                                                                            |
| admin · lint                                                 | same                                                                     | `admin-lint`                                                                                                                                                                                                                                                                                                 |
| admin · tests                                                | `apps/admin/**`, `packages/**`; not a root file alone                    | `admin-test`; CI also runs it when only an `admin-reads` file changes (API source, the app files admin tests pin, the redesign tokens and docs, and the few other files admin tests read or import, #7345), and the push gate leaves that run to CI                                                                                       |
| mcp · gototrack, mcp · admin                                 | the two MCP packages                                                     | `mcp`                                                                                                                                                                                                                                                                                                        |
| pkg · analytics-schema, pkg · brand-shell (typecheck, tests) | `packages/**`                                                            | `packages`                                                                                                                                                                                                                                                                                                   |
| pkg · lint                                                   | `packages/**`                                                            | `packages`, one `lint:ci` call for every package with a lint script                                                                                                                                                                                                                                          |
| repo · delivery guards, repo · hidden-code tests             | `scripts/**` and the delivery list                                       | `delivery`; `repo-wide` also runs `test:hidden-code`                                                                                                                                                                                                                                                         |
| repo · api test shards                                       | `scripts/**` and the delivery list                                       | `delivery-api-shards`, alone: its tests run jest for real, which starved the delivery suite's timing tests (#6994)                                                                                                                                                                                           |
| know · tests, validate, drift                                | `knowledge/**`, a root file                                              | `knowledge`                                                                                                                                                                                                                                                                                                  |
| mig · Squawk, mig · linter tests                             | a migration, `tools/squawk/**`, the lint script, its tests or fixtures   | `migration-lint`; it installs only `tools/squawk`, so it needs no monorepo install                                                                                                                                                                                                                           |
| ci · workflow contract                                       | `.depot/**`, `.githooks/pre-push`, `package.json` and the workflows list | `workflows` runs `scripts/ci-workflows.test.mjs` only                                                                                                                                                                                                                                                        |
| sec · rotation contract                                      | the security paths                                                       | DevSecOps on every pull request to `main`, all six files: `gitleaks-baseline` and `security-issue-1058` (secret scan job), `image-asset-magic-bytes`, `image-size-reachability` and `dependabot-dos-sep2026` (`trivy · filesystem`), `check-commit-provenance` (provenance job). Not needs of `CI / CI gate` |
| repo · dependency hygiene                                    | every push                                                               | `repo-wide`                                                                                                                                                                                                                                                                                                  |
| repo · DoS acceptance                                        | every push                                                               | DevSecOps `trivy · filesystem` runs `dependabot-dos-sep2026.test.mjs`, which is `test:dos-acceptance` (not a need of `CI / CI gate`)                                                                                                                                                                         |
| repo · dead code (knip)                                      | every push                                                               | `repo-wide`                                                                                                                                                                                                                                                                                                  |
| repo · md links                                              | every push                                                               | `repo-wide`                                                                                                                                                                                                                                                                                                  |
| (gototrack suites)                                           | never locally                                                            | `gototrack`                                                                                                                                                                                                                                                                                                  |
| (mutation report)                                            | never in the push gate; `npm run mutation:changed` by hand               | `mutation`, advisory and not a need of `CI / CI gate`: pull requests that change `apps/api/src/audit/**`, `withdraw/**` or `point/**` ([mutation](../testing/mutation.md#in-ci-the-advisory-report))                                                                                                        |
| (secret scan, risk tier)                                     | pre-commit runs gitleaks on staged files                                 | `secrets`; `risk-tier` is advisory                                                                                                                                                                                                                                                                           |

## Checks that run only locally today

These were local only before #6456 and still are. Adding them to CI is a
`.depot/` change, which is Fronk's merge:

- `scripts/ci/touched-areas.test.mjs` (in `npm run test:ci-workflows`; CI's
  `workflows` job runs only `scripts/ci-workflows.test.mjs`).
- The agent doctor.
