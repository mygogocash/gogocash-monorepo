---
type: Runbook
title: Retired CI workflows
description: What the GitHub Actions lanes did, kept so a restore does not have to rediscover it.
tags: [audience:internal, delivery, testing]
timestamp: 2026-07-26T00:00:00Z
---

# Retired CI workflows

⚠️ **All deleted 2026-07-25** — see
[GITHUB-ACTIONS-RETIREMENT.md](../../docs/GITHUB-ACTIONS-RETIREMENT.md).
Recoverable at commit `e80ee652`. Recorded because restore is an expected future
action, not a hypothetical.

## What each lane actually did

| Workflow | Role |
| --- | --- |
| `ci.yml` | CI gate only — **never** a staging deploy |
| `build-staging.yml` | CI gate only |
| `codeql.yml` | Static analysis — see [codeql](../testing/codeql.md) |
| `ci-staging.yml` | Ran on pushes to `staging`; published **only** runtime payload changes that did not trip the native-compatibility filter |
| `deploy-app-native-eas.yml` | Reusable lane; verified the exact app CI gate and the remote `preview` environment |
| `app-ota-staging.yml` | Standalone OTA publisher — **intentionally removed**, do not reinstate |
| `release-staging.yml`, `deploy-*-staging.yml` | Legacy GCP Cloud Run rollback, not day-to-day Railway |

Railway auto-deploy on push to `staging` was the actual deploy mechanism, never
Actions. See [deploy-lanes](./deploy-lanes.md).

## The native-compatibility filter

`ci-staging.yml` classified each change: JS-only payloads published over the
air, while native-sensitive changes produced a **build-required handoff**
instead of a broken OTA. Any replacement CI must reproduce that split — see
[ota-vs-native](./ota-vs-native.md).

## Secrets supply

The GitHub **`staging` environment** supplied `EXPO_PUBLIC_FIREBASE_*`. There
was **no separate `dev` GitHub environment** — dev builds reused staging's
values.

## Branch protection

Release gates should target the **`production`** branch. Note this never
actually enforced: the repo is private on the GitHub Free plan, where the
branch-protection API answers *"Upgrade to GitHub Pro"*.
